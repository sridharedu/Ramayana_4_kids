#!/usr/bin/env python3
"""Reusable Static Dist Server & Memory-Aware Chromium Worker Pool for v3.1.

Serves `engine/dist/` plus `/assets/`, `/scenes/`, `/generated/`, `/out/` from a single
ephemeral in-process HTTP server and accepts binary frame uploads (`POST /__frame`)
directly to disk so rendering avoids Vite HMR overhead and base64 CDP JSON bloat.
"""
from __future__ import annotations

import ctypes
import http.server
import mimetypes
import os
import shutil
import subprocess
import threading
import time
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENGINE_DIR = ROOT / "engine"
DIST_DIR = ENGINE_DIR / "dist"

EXTRA_MIME = {
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".glb": "model/gltf-binary",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".mp4": "video/mp4",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
}


def available_ram_gb() -> float:
    """Best-effort available physical RAM (GB) without extra dependencies."""
    if os.name == "nt":
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]
        stat = MEMORYSTATUSEX()
        stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
            return stat.ullAvailPhys / (1024 ** 3)
    meminfo = Path("/proc/meminfo")
    if meminfo.is_file():
        for line in meminfo.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("MemAvailable:"):
                kb = int(line.split()[1])
                return kb / (1024 ** 2)
    return 4.0


def resolve_worker_count(requested: int | str = "auto") -> int:
    """Cap concurrent headless Chromium workers safely based on free RAM."""
    if isinstance(requested, int) and requested >= 1:
        return requested
    if isinstance(requested, str) and requested.isdigit() and int(requested) >= 1:
        return int(requested)
    free_gb = available_ram_gb()
    if free_gb >= 6.0:
        return max(1, min(4, (os.cpu_count() or 2) // 2))
    if free_gb >= 3.2:
        return 2
    return 1


def gl_launch_args(gl_mode: str = "swiftshader") -> list[str]:
    mode = gl_mode.lower()
    if mode == "d3d11":
        return ["--use-gl=angle", "--use-angle=d3d11", "--enable-webgl", "--ignore-gpu-blocklist"]
    if mode == "egl":
        return ["--use-gl=angle", "--use-angle=gl-egl", "--enable-webgl", "--ignore-gpu-blocklist"]
    return [
        "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
        "--enable-webgl", "--ignore-gpu-blocklist",
    ]


def ensure_dist_build(force: bool = False) -> Path:
    """Build `engine/dist/` once if missing or older than `engine/src/v31`."""
    index_html = DIST_DIR / "index.html"
    stale = force or not index_html.is_file()
    if not stale:
        dist_mtime = index_html.stat().st_mtime
        for check_dir in (ENGINE_DIR / "src" / "v31",):
            if check_dir.is_dir():
                for src in check_dir.rglob("*"):
                    if src.is_file() and not src.name.endswith(".test.ts") and src.stat().st_mtime > dist_mtime:
                        stale = True
                        break
        for single in (ENGINE_DIR / "src" / "main.ts", ENGINE_DIR / "index.html"):
            if single.is_file() and single.stat().st_mtime > dist_mtime:
                stale = True
    if stale:
        npm_bin = shutil.which("npm.cmd" if os.name == "nt" else "npm") or "npm"
        subprocess.run([npm_bin, "run", "build"], cwd=str(ROOT), check=True)
    return DIST_DIR


class StaticFrameServer:
    """In-process static asset server + binary frame upload sink."""

    def __init__(self, dist_dir: Path = DIST_DIR):
        self.dist_dir = dist_dir.resolve()
        self.mounts = [
            ("/assets/", (ROOT / "assets").resolve()),
            ("/scenes/", (ROOT / "scenes").resolve()),
            ("/generated/", (ROOT / "generated").resolve()),
            ("/out/", (ROOT / "out").resolve()),
        ]
        self._lock = threading.Lock()
        self._upload_dirs: dict[str, Path] = {}
        self._httpd: http.server.ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.port = 0

    def register_upload_token(self, token: str, target_dir: Path) -> None:
        target_dir.mkdir(parents=True, exist_ok=True)
        with self._lock:
            self._upload_dirs[token] = target_dir.resolve()

    def unregister_upload_token(self, token: str) -> None:
        with self._lock:
            self._upload_dirs.pop(token, None)

    def start(self) -> str:
        parent = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args) -> None:  # noqa: A002
                return

            def _resolve_static(self, raw_path: str) -> Path | None:
                clean_path = urllib.parse.unquote(raw_path).split("?", 1)[0]
                rel_all = clean_path.lstrip("/")
                # Check dist/ first so Vite's bundled /assets/index-*.js is never shadowed by studio /assets/.
                dist_cand = (parent.dist_dir / (rel_all or "index.html")).resolve()
                if str(dist_cand).startswith(str(parent.dist_dir)) and dist_cand.is_file():
                    return dist_cand
                for prefix, base in parent.mounts:
                    if clean_path.startswith(prefix):
                        rel = clean_path[len(prefix):].lstrip("/")
                        cand = (base / rel).resolve()
                        if str(cand).startswith(str(base)) and cand.is_file():
                            return cand
                if rel_all == "":
                    return parent.dist_dir / "index.html"
                return None

            def _send_file(self, path: Path, head_only: bool = False) -> None:
                ext = path.suffix.lower()
                mime = EXTRA_MIME.get(ext) or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
                size = path.stat().st_size
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(size))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                if not head_only:
                    with path.open("rb") as fh:
                        shutil.copyfileobj(fh, self.wfile)

            def do_HEAD(self) -> None:
                target = self._resolve_static(self.path)
                if target is None:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self._send_file(target, head_only=True)

            def do_GET(self) -> None:
                target = self._resolve_static(self.path)
                if target is None:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self._send_file(target)

            def do_POST(self) -> None:
                parsed = urllib.parse.urlparse(self.path)
                if parsed.path != "/__frame":
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                params = urllib.parse.parse_qs(parsed.query)
                token = (params.get("token") or [""])[0]
                name = Path((params.get("name") or [""])[0]).name
                if not token or not name or ".." in name:
                    self.send_response(400)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                with parent._lock:
                    dest_dir = parent._upload_dirs.get(token)
                if dest_dir is None:
                    self.send_response(403)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length > 0 else b""
                dest = dest_dir / name
                dest.write_bytes(body)
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

        self._httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()
        return f"http://127.0.0.1:{self.port}/?export=1"

    def close(self) -> None:
        if self._httpd is not None:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None
        if self._thread is not None:
            self._thread.join(timeout=3)
            self._thread = None


class ChromiumShotWorker:
    """Reused headless Chromium worker capturing frames via binary HTTP upload."""

    def __init__(self, base_url: str, width: int, height: int, gl_mode: str = "swiftshader", recycle_every: int = 8):
        self.base_url = base_url
        self.width = width
        self.height = height
        self.gl_mode = gl_mode
        self.recycle_every = max(1, recycle_every)
        self._pw = None
        self._browser = None
        self._page = None
        self._shots_rendered = 0
        self.env_fingerprint: dict[str, str] = {"gl_mode": gl_mode, "gl_renderer": "unknown", "chromium_version": "unknown"}

    def start(self) -> None:
        from playwright.sync_api import sync_playwright

        self._pw = sync_playwright().start()
        self._browser = self._pw.chromium.launch(
            headless=True,
            executable_path=os.environ.get("STORYPULSE_CHROME"),
            args=gl_launch_args(self.gl_mode),
        )
        self._open_page()

    def _open_page(self) -> None:
        if self._page is not None:
            try:
                self._page.close()
            except Exception:
                pass
        self._page = self._browser.new_page(
            viewport={"width": self.width, "height": self.height},
            device_scale_factor=1,
        )
        errors: list[str] = []
        self._page.on("pageerror", lambda err: errors.append(f"PAGEERROR: {err}"))
        self._page.on("console", lambda msg: errors.append(f"CONSOLE_ERROR: {msg.text}") if msg.type == "error" else None)
        self._page.on("requestfailed", lambda req: errors.append(f"REQUEST_FAILED: {req.url}"))
        self._page.goto(self.base_url, wait_until="domcontentloaded", timeout=60000)
        try:
            self._page.wait_for_function("window.__STORYPULSE_READY__ === true", timeout=60000)
        except Exception as exc:
            detail = "\n".join(errors) if errors else "no browser console/network errors captured"
            raise RuntimeError(f"Timed out waiting for renderer readiness:\n{detail}") from exc
        info = self._page.evaluate("""() => {
            const c = document.getElementById('studioCanvas');
            const gl = c ? (c.getContext('webgl2') || c.getContext('webgl')) : null;
            let renderer = 'unknown';
            if (gl) {
                const ext = gl.getExtension('WEBGL_debug_renderer_info');
                renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
            }
            return { gl_renderer: renderer };
        }""")
        self.env_fingerprint = {
            "gl_mode": self.gl_mode,
            "gl_renderer": str(info.get("gl_renderer", "unknown")),
            "chromium_version": str(self._browser.version),
        }
        self._shots_rendered = 0

    def render_range(
        self, scene: dict, envelope: dict | None, start_frame: int, frame_count: int,
        mode: str, upload_token: str, upload_origin: str,
    ) -> float:
        if self._page is None or self._shots_rendered >= self.recycle_every:
            self._open_page()
        t0 = time.monotonic()
        self._page.evaluate(
            "args => window.__STORYPULSE_RUNTIME__.loadScene(args.scene, args.envelope)",
            {"scene": scene, "envelope": envelope},
        )
        mime = "image/png" if mode == "master" else "image/jpeg"
        ext = ".png" if mode == "master" else ".jpg"
        self._page.evaluate(
            """async ({startFrame, frameCount, mime, ext, token, origin}) => {
                const canvas = document.getElementById('studioCanvas');
                for (let i = 0; i < frameCount; i++) {
                    window.renderAtFrame(startFrame + i);
                    const blob = await new Promise((resolve, reject) =>
                        canvas.toBlob(b => b ? resolve(b) : reject(new Error('toBlob returned null')), mime, 0.94)
                    );
                    const name = `frame_${String(i).padStart(6, '0')}${ext}`;
                    const resp = await fetch(`${origin}/__frame?token=${encodeURIComponent(token)}&name=${name}`, {
                        method: 'POST',
                        body: blob,
                    });
                    if (!resp.ok) throw new Error(`Frame upload failed (${resp.status}) for ${name}`);
                }
            }""",
            {
                "startFrame": start_frame,
                "frameCount": frame_count,
                "mime": mime,
                "ext": ext,
                "token": upload_token,
                "origin": upload_origin,
            },
        )
        self._shots_rendered += 1
        return time.monotonic() - t0

    def close(self) -> None:
        if self._browser is not None:
            try:
                self._browser.close()
            except Exception:
                pass
            self._browser = None
        if self._pw is not None:
            try:
                self._pw.stop()
            except Exception:
                pass
            self._pw = None
