#!/usr/bin/env python3
"""Reusable Storybook Streaming Renderer & Per-Beat Orchestrator.

Zero loose temp PNGs on disk: HTML5 Canvas 2D frames stream as binary JPEG blobs
via localhost `POST /__pipe` straight into per-beat FFmpeg `image2pipe` encoders,
producing content-addressed MP4 segments joined by instant stream-copy concat.

Subcommands:
  validate <episode_dir>
  audio    <episode_dir> [--mode auto|user|silent]
  plan     <episode_dir> [--fps 60] [--aspect 16:9|9:16] [--encoder libx264|h264_amf]
  preview  <episode_dir> [--beats BEAT_01,BEAT_44] [--include-outro]
  render   <episode_dir> [--fps 60] [--aspect 16:9|9:16] [--encoder libx264|h264_amf] [--out ...]
  gen-prompts <episode_dir> [--out ...]
"""
from __future__ import annotations

import argparse
import hashlib
import http.server
import json
import mimetypes
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline"))
sys.path.insert(0, str(ROOT / "pipeline/storybook"))

from audio_builder import build_episode_audio, load_csv_rows  # noqa: E402
from worker_pool import available_ram_gb, gl_launch_args  # noqa: E402

STAGE_DIR = Path(__file__).resolve().parent / "stage"
GRAIN_PATH = ROOT / "assets/textures/film_grain_pack/grain_00.png"
SHARED_ASSETS = ROOT / "storybook/shared_assets"
DEFAULT_EP = ROOT / "RAMAYANA FOR KIDS/ep1"


def _episode_out_dir(ep_dir: Path) -> Path:
    return ep_dir.resolve() / "output"

VALID_MOVES = {"PUSH_IN", "PULL_OUT", "PAN_RIGHT", "PAN_LEFT", "BREATHE"}
VALID_PARTICLES = {"EMBERS_UP", "PETALS_DRIFT", "DUST_MOTES", "RAIN_STREAKS", "STAR_TWINKLE", "NONE"}
VALID_TRANSITIONS = {"FADE_IN", "HARD_CUT", "DISSOLVE_350MS"}


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: Path) -> str:
    if not path.is_file():
        return "MISSING"
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _load_episode_and_rows(ep_dir: Path, synced_csv: Path | None = None) -> tuple[dict, list[dict]]:
    ep = json.loads((ep_dir / "episode.json").read_text(encoding="utf-8"))
    csv_path = synced_csv if (synced_csv and synced_csv.is_file()) else (ep_dir / "timeline.csv")
    rows = load_csv_rows(csv_path)
    meta_by_id = {b["beat_id"]: b for b in ep.get("beats", [])}
    merged = []
    for r in rows:
        extra = meta_by_id.get(r["beat_id"], {})
        merged.append({
            **r,
            "beat_pulse": str(r.get("beat_pulse", "false")).lower() == "true",
            "spoken_cue": extra.get("spoken_cue", ""),
            "prompt": extra.get("prompt", ""),
        })
    return ep, merged


def validate_episode(ep_dir: Path) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    ep, rows = _load_episode_and_rows(ep_dir)
    if not rows:
        return ["timeline.csv has 0 rows"], warnings
    prev_end = 0.0
    seen = set()
    beats_dir = ep_dir / "assets/beats"
    missing_images = 0
    for idx, r in enumerate(rows):
        bid = r["beat_id"]
        if bid in seen:
            errors.append(f"Duplicate beat_id {bid}")
        seen.add(bid)
        st, en, dur = float(r["start_sec"]), float(r["end_sec"]), float(r["duration_sec"])
        if idx > 0 and abs(st - prev_end) > 0.02:
            errors.append(f"{bid} gap/overlap: start={st} != prev_end={prev_end}")
        if abs((en - st) - dur) > 0.02 or dur <= 0:
            errors.append(f"{bid} invalid duration {dur} for [{st}, {en}]")
        prev_end = en
        if r["camera_move"] not in VALID_MOVES:
            errors.append(f"{bid} invalid camera_move {r['camera_move']}")
        if r["particle_overlay"] not in VALID_PARTICLES:
            errors.append(f"{bid} invalid particle_overlay {r['particle_overlay']}")
        if r["transition"] not in VALID_TRANSITIONS:
            errors.append(f"{bid} invalid transition {r['transition']}")
        if not (beats_dir / r["image_file"]).is_file():
            missing_images += 1
    if missing_images:
        warnings.append(f"{missing_images}/{len(rows)} beat PNG(s) not yet supplied (Style 08 placeholders active)")
    wav_path = ep_dir / ep.get("narration", {}).get("source_wav", "assets/audio/narration.wav")
    if not wav_path.is_file():
        resolved_wav = wav_path.resolve()
        rel_wav = resolved_wav.relative_to(ROOT) if resolved_wav.is_relative_to(ROOT) else resolved_wav
        warnings.append(f"Narration WAV not yet supplied at {rel_wav} (silent dry-run fallback ready)")
    for card in ep.get("mid_cards", []):
        if not card.get("enabled", True):
            continue
        cid = card.get("card_id", "MID_CARD")
        if card.get("after_beat") not in seen:
            errors.append(f"mid_card {cid} references unknown after_beat '{card.get('after_beat')}'")
        if float(card.get("duration_sec", 0.0)) <= 0:
            errors.append(f"mid_card {cid} must have positive duration_sec")
        logo_f = card.get("logo_file", "")
        if logo_f and not (SHARED_ASSETS / logo_f).is_file():
            warnings.append(f"mid_card {cid} logo_file not found in shared_assets: {logo_f}")
    return errors, warnings


def _enabled_mid_cards(ep: dict) -> list[dict]:
    return [c for c in ep.get("mid_cards", []) if c.get("enabled", True) and float(c.get("duration_sec", 0.0)) > 0]


def _card_cache_key(card_kind: str, cfg: dict, *, fps: int, size: tuple[int, int], encoder: str) -> str:
    stage_hash = _sha256_file(STAGE_DIR / "stage.js")
    logo_name = cfg.get("logo_file", "")
    logo_hash = _sha256_file(SHARED_ASSETS / logo_name) if logo_name else "NONE"
    payload = {"kind": card_kind, "stage": stage_hash, "logo": logo_hash, "cfg": cfg, "fps": fps, "size": list(size), "encoder": encoder}
    return _sha256_bytes(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode())


def _slim_chromium_args(gl_mode: str = "auto") -> list[str]:
    mode = ("d3d11" if os.name == "nt" else "swiftshader") if gl_mode == "auto" else gl_mode
    return [
        *gl_launch_args(mode),
        "--disable-dev-shm-usage",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-component-update",
        "--no-first-run",
        "--mute-audio",
    ]


def resolve_storybook_workers(requested: int | str = "auto", *, encoder: str = "libx264") -> int:
    """Choose 1, 2, or 3 parallel pipelines based on live RAM headroom."""
    if isinstance(requested, int) and requested >= 1:
        return min(requested, 3)
    if isinstance(requested, str) and requested.isdigit() and int(requested) >= 1:
        return min(int(requested), 3)
    free_gb = available_ram_gb()
    if free_gb >= 3.5:
        return 3
    if free_gb >= 0.75 and encoder == "h264_amf":
        return 2
    if free_gb >= 1.8:
        return 2
    return 1


def _resolution_for_aspect(aspect: str) -> tuple[int, int]:
    return (1080, 1920) if aspect == "9:16" else (1920, 1080)


def beat_cache_key(
    beat: dict, prev_beat: dict | None, ep_dir: Path, *, fps: int, size: tuple[int, int], encoder: str, burn_captions: bool,
) -> str:
    stage_hash = _sha256_file(STAGE_DIR / "stage.js")
    img_hash = _sha256_file(ep_dir / "assets/beats" / beat["image_file"])
    prev_hash = (
        _sha256_file(ep_dir / "assets/beats" / prev_beat["image_file"])
        if beat["transition"] == "DISSOLVE_350MS" and prev_beat is not None
        else "NONE"
    )
    payload = {
        "stage": stage_hash,
        "beat": beat,
        "img": img_hash,
        "prev_img": prev_hash,
        "prev_beat_id": prev_beat["beat_id"] if (beat["transition"] == "DISSOLVE_350MS" and prev_beat) else None,
        "fps": fps,
        "size": list(size),
        "encoder": encoder,
        "captions": burn_captions,
    }
    return _sha256_bytes(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode())


def build_segment_ffmpeg_cmd(out_mp4: Path, fps: int, encoder: str) -> list[str]:
    cmd = ["ffmpeg", "-y", "-f", "image2pipe", "-vcodec", "mjpeg", "-r", str(fps), "-i", "-"]
    if encoder == "h264_amf":
        cmd.extend(["-c:v", "h264_amf", "-quality", "balanced", "-rc", "cqp", "-qp_i", "18", "-qp_p", "18", "-pix_fmt", "yuv420p"])
    else:
        cmd.extend(["-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p"])
    cmd.extend(["-movflags", "+faststart", str(out_mp4)])
    return cmd


class _StorybookServer:
    """In-process static server + binary FFmpeg pipe endpoint."""

    def __init__(self, ep_dir: Path):
        self.ep_dir = ep_dir.resolve()
        self._lock = threading.Lock()
        self._pipes: dict[str, subprocess.Popen] = {}
        self._httpd: http.server.ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.port = 0

    def attach_pipe(self, token: str, proc: subprocess.Popen) -> None:
        with self._lock:
            self._pipes[token] = proc

    def detach_pipe(self, token: str) -> None:
        with self._lock:
            self._pipes.pop(token, None)

    def start(self) -> str:
        srv = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args) -> None:  # noqa: A002
                return

            def _resolve(self, raw_path: str) -> Path | None:
                clean = urllib.parse.unquote(raw_path).split("?", 1)[0]
                if clean == "/grain/grain_00.png" and GRAIN_PATH.is_file():
                    return GRAIN_PATH
                for prefix, base in (
                    ("/beats/", srv.ep_dir / "assets/beats"),
                    ("/shared/", SHARED_ASSETS),
                    ("/", STAGE_DIR),
                ):
                    if clean.startswith(prefix):
                        rel = clean[len(prefix):].lstrip("/") or "index.html"
                        cand = (base / rel).resolve()
                        if str(cand).startswith(str(base.resolve())) and cand.is_file():
                            return cand
                return None

            def do_GET(self) -> None:
                target = self._resolve(self.path)
                if target is None:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                mime = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
                data_len = target.stat().st_size
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(data_len))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                with target.open("rb") as fh:
                    shutil.copyfileobj(fh, self.wfile)

            def do_POST(self) -> None:
                parsed = urllib.parse.urlparse(self.path)
                if parsed.path != "/__pipe":
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                token = (urllib.parse.parse_qs(parsed.query).get("token") or [""])[0]
                with srv._lock:
                    proc = srv._pipes.get(token)
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length > 0 else b""
                if proc is None or proc.stdin is None:
                    self.send_response(403)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                proc.stdin.write(body)
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

        self._httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()
        return f"http://127.0.0.1:{self.port}"

    def close(self) -> None:
        if self._httpd is not None:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None
        if self._thread is not None:
            self._thread.join(timeout=3)
            self._thread = None


def _build_asset_config(ep: dict, rows: list[dict], ep_dir: Path, origin: str, size: tuple[int, int], burn_captions: bool) -> dict:
    image_urls = {}
    for r in rows:
        if (ep_dir / "assets/beats" / r["image_file"]).is_file():
            image_urls[r["beat_id"]] = f"{origin}/beats/{urllib.parse.quote(r['image_file'])}"
    logo_name = ep.get("outro_card", {}).get("logo_file", "")
    if not logo_name:
        for c in _enabled_mid_cards(ep):
            if c.get("logo_file"):
                logo_name = c["logo_file"]
                break
    logo_url = f"{origin}/shared/{urllib.parse.quote(logo_name)}" if (logo_name and (SHARED_ASSETS / logo_name).is_file()) else None
    grain_url = f"{origin}/grain/grain_00.png" if GRAIN_PATH.is_file() else None
    return {
        "width": size[0],
        "height": size[1],
        "grainOpacity": ep.get("video", {}).get("paper_grain_opacity", 0.06),
        "burnCaptions": burn_captions,
        "grainUrl": grain_url,
        "logoUrl": logo_url,
        "imageUrls": image_urls,
    }


def preview_beats(
    ep_dir: Path, beat_ids: list[str], *, aspect: str = "16:9",
    include_outro: bool = False, include_cards: bool = False, burn_captions: bool = False,
) -> list[Path]:
    from playwright.sync_api import sync_playwright

    ep_out = _episode_out_dir(ep_dir)
    synced_csv = ep_out / "audio/timeline_synced.csv"
    ep, rows = _load_episode_and_rows(ep_dir, synced_csv=synced_csv if synced_csv.is_file() else None)
    row_idx = {r["beat_id"]: i for i, r in enumerate(rows)}
    size = _resolution_for_aspect(aspect)
    out_dir = ep_out / "validation"
    out_dir.mkdir(parents=True, exist_ok=True)
    server = _StorybookServer(ep_dir)
    origin = server.start()
    saved: list[Path] = []
    ep_tag = ep["episode_id"].split("_")[-1]
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                headless=True,
                executable_path=os.environ.get("STORYPULSE_CHROME"),
                args=_slim_chromium_args(),
            )
            try:
                page = browser.new_page(viewport={"width": size[0], "height": size[1]}, device_scale_factor=1)
                errors: list[str] = []
                page.on("pageerror", lambda e: errors.append(f"PAGEERROR: {e}"))
                page.on("console", lambda m: errors.append(f"CONSOLE_ERROR: {m.text}") if m.type == "error" else None)
                page.on("requestfailed", lambda r: errors.append(f"REQUEST_FAILED: {r.url}"))
                page.goto(f"{origin}/index.html", wait_until="domcontentloaded", timeout=60000)
                page.evaluate("cfg => window.prepareStorybook(cfg)", _build_asset_config(ep, rows, ep_dir, origin, size, burn_captions))

                for bid in beat_ids:
                    i = row_idx[bid]
                    beat = rows[i]
                    prev_beat = rows[i - 1] if i > 0 else None
                    total_f = max(1, round(float(beat["duration_sec"]) * 60))
                    prev_f = max(1, round(float(prev_beat["duration_sec"]) * 60)) if prev_beat else 1
                    mid = total_f // 2
                    first = page.evaluate(
                        "args => { window.renderBeatFrame(args.b, args.p, args.f, args.tf, 60, args.pf); "
                        "return document.getElementById('stageCanvas').toDataURL('image/png'); }",
                        {"b": beat, "p": prev_beat, "f": mid, "tf": total_f, "pf": prev_f},
                    )
                    # Verify stateless backward seek invariance on the exact same beat.
                    page.evaluate(
                        "args => window.renderBeatFrame(args.b, args.p, args.f, args.tf, 60, args.pf)",
                        {"b": beat, "p": prev_beat, "f": 0, "tf": total_f, "pf": prev_f},
                    )
                    second = page.evaluate(
                        "args => { window.renderBeatFrame(args.b, args.p, args.f, args.tf, 60, args.pf); "
                        "return document.getElementById('stageCanvas').toDataURL('image/png'); }",
                        {"b": beat, "p": prev_beat, "f": mid, "tf": total_f, "pf": prev_f},
                    )
                    assert first == second, f"Backward-seek mismatch on {bid}"
                    out_png = out_dir / f"ramayanam_{ep_tag}_{bid}.png"
                    page.screenshot(path=str(out_png))
                    saved.append(out_png)

                if include_cards:
                    for card in _enabled_mid_cards(ep):
                        tf = max(1, round(float(card["duration_sec"]) * 60))
                        for label, frac in (("early", 0.24), ("burst", 0.54), ("late", 0.80)):
                            f_idx = max(0, min(tf - 1, int(tf * frac)))
                            first = page.evaluate(
                                "args => { window.renderBrandingCardFrame(args.cfg, args.f, args.tf, 60); "
                                "return document.getElementById('stageCanvas').toDataURL('image/png'); }",
                                {"cfg": card, "f": f_idx, "tf": tf},
                            )
                            page.evaluate("args => window.renderBrandingCardFrame(args.cfg, 0, args.tf, 60)", {"cfg": card, "tf": tf})
                            second = page.evaluate(
                                "args => { window.renderBrandingCardFrame(args.cfg, args.f, args.tf, 60); "
                                "return document.getElementById('stageCanvas').toDataURL('image/png'); }",
                                {"cfg": card, "f": f_idx, "tf": tf},
                            )
                            assert first == second, f"Backward-seek mismatch on card {card['card_id']}"
                            out_png = out_dir / f"ramayanam_{ep_tag}_{card['card_id']}_{label}.png"
                            page.screenshot(path=str(out_png))
                            saved.append(out_png)

                if include_outro and ep.get("outro_card", {}).get("enabled"):
                    cfg = ep["outro_card"]
                    tf = max(1, round(float(cfg.get("duration_sec", 3.5)) * 60))
                    page.evaluate(
                        "args => window.renderOutroFrame(args.cfg, args.f, args.tf, 60)",
                        {"cfg": cfg, "f": tf // 2, "tf": tf},
                    )
                    out_png = out_dir / f"ramayanam_{ep_tag}_OUTRO.png"
                    page.screenshot(path=str(out_png))
                    saved.append(out_png)

                assert not errors, errors
            finally:
                browser.close()
    finally:
        server.close()
    return saved


def _build_segment_jobs(
    ep: dict, rows: list[dict], ep_dir: Path, *, fps: int, size: tuple[int, int], encoder: str, burn_captions: bool,
) -> list[dict]:
    """Build ordered list of beat, mid-card, and outro segment jobs with content-addressed hashes."""
    ep_out = _episode_out_dir(ep_dir)
    seg_dir = ep_out / "segments"
    cards_by_after: dict[str, list[dict]] = {}
    for c in _enabled_mid_cards(ep):
        cards_by_after.setdefault(c["after_beat"], []).append(c)

    jobs: list[dict] = []
    just_after_card = False
    for i, r in enumerate(rows):
        beat = dict(r)
        prev = None if just_after_card else (rows[i - 1] if i > 0 else None)
        if just_after_card and beat["transition"] == "DISSOLVE_350MS":
            # Smooth fade-in after a branding card rather than dissolving across a gap
            beat["transition"] = "FADE_IN"
        just_after_card = False
        key = beat_cache_key(beat, prev, ep_dir, fps=fps, size=size, encoder=encoder, burn_captions=burn_captions)
        seg_mp4 = seg_dir / f"{beat['beat_id']}_{key[:16]}.mp4"
        jobs.append({
            "kind": "beat",
            "id": beat["beat_id"],
            "hash": key[:16],
            "seg_mp4": seg_mp4,
            "cached": seg_mp4.is_file(),
            "frames": max(1, round(float(beat["duration_sec"]) * fps)),
            "beat": beat,
            "prev": prev,
            "prev_frames": max(1, round(float(prev["duration_sec"]) * fps)) if prev else 1,
        })
        if beat["beat_id"] in cards_by_after:
            for c in cards_by_after[beat["beat_id"]]:
                ckey = _card_cache_key("mid_card", c, fps=fps, size=size, encoder=encoder)
                cmp4 = seg_dir / f"{c['card_id']}_{ckey[:16]}.mp4"
                jobs.append({
                    "kind": "branding_card",
                    "id": c["card_id"],
                    "hash": ckey[:16],
                    "seg_mp4": cmp4,
                    "cached": cmp4.is_file(),
                    "frames": max(1, round(float(c["duration_sec"]) * fps)),
                    "cfg": c,
                })
            just_after_card = True

    if ep.get("outro_card", {}).get("enabled"):
        cfg = ep["outro_card"]
        okey = _card_cache_key("outro_card", cfg, fps=fps, size=size, encoder=encoder)
        omp4 = seg_dir / f"OUTRO_{okey[:16]}.mp4"
        jobs.append({
            "kind": "outro_card",
            "id": "OUTRO",
            "hash": okey[:16],
            "seg_mp4": omp4,
            "cached": omp4.is_file(),
            "frames": max(1, round(float(cfg.get("duration_sec", 3.5)) * fps)),
            "cfg": cfg,
        })
    return jobs


def plan_episode(
    ep_dir: Path, *, fps: int = 60, aspect: str = "16:9", encoder: str = "libx264",
    burn_captions: bool = False, workers: int | str = "auto",
) -> dict:
    ep_out = _episode_out_dir(ep_dir)
    synced_csv = ep_out / "audio/timeline_synced.csv"
    ep, rows = _load_episode_and_rows(ep_dir, synced_csv=synced_csv if synced_csv.is_file() else None)
    size = _resolution_for_aspect(aspect)
    jobs = _build_segment_jobs(ep, rows, ep_dir, fps=fps, size=size, encoder=encoder, burn_captions=burn_captions)
    beat_jobs = [j for j in jobs if j["kind"] == "beat"]
    card_jobs = [j for j in jobs if j["kind"] != "beat"]
    return {
        "episode_id": ep["episode_id"],
        "fps": fps,
        "resolution": list(size),
        "encoder": encoder,
        "free_ram_gb": round(available_ram_gb(), 2),
        "recommended_workers": resolve_storybook_workers(workers, encoder=encoder),
        "cache_hits": sum(1 for j in jobs if j["cached"]),
        "total_beats": len(beat_jobs),
        "total_cards": len(card_jobs),
        "total_segments": len(jobs),
        "total_frames": sum(j["frames"] for j in jobs),
        "total_duration_sec": round(sum(j["frames"] for j in jobs) / fps, 2),
        "cards": [{"id": j["id"], "kind": j["kind"], "hash": j["hash"], "cached": j["cached"], "frames": j["frames"], "duration_sec": round(j["frames"] / fps, 2)} for j in card_jobs],
        "beats": [{"beat_id": j["id"], "hash": j["hash"], "cached": j["cached"], "frames": j["frames"]} for j in beat_jobs],
    }


def render_episode(
    ep_dir: Path, out_mp4: Path, *, fps: int = 60, aspect: str = "16:9",
    encoder: str = "libx264", audio_wav: Path | None = None, burn_captions: bool = False,
    workers: int | str = "auto",
) -> dict:
    from playwright.sync_api import sync_playwright

    ep_out = _episode_out_dir(ep_dir)
    synced_csv = ep_out / "audio/timeline_synced.csv"
    ep, rows = _load_episode_and_rows(ep_dir, synced_csv=synced_csv if synced_csv.is_file() else None)
    size = _resolution_for_aspect(aspect)
    seg_dir = ep_out / "segments"
    seg_dir.mkdir(parents=True, exist_ok=True)
    log_dir = ep_out / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)

    jobs = _build_segment_jobs(ep, rows, ep_dir, fps=fps, size=size, encoder=encoder, burn_captions=burn_captions)
    pending = [j for j in jobs if not j["cached"]]
    worker_count = min(max(1, len(pending)), resolve_storybook_workers(workers, encoder=encoder)) if pending else 1
    free_ram_start = round(available_ram_gb(), 2)
    t_start = time.monotonic()

    server = _StorybookServer(ep_dir)
    origin = server.start()
    rendered_count = 0
    render_lock = threading.Lock()
    stop_event = threading.Event()
    work_q: queue.Queue[dict] = queue.Queue()
    for j in pending:
        work_q.put(j)

    def _worker_loop(wid: int) -> list[str]:
        nonlocal rendered_count
        done_ids: list[str] = []
        with sync_playwright() as pw:
            browser = pw.chromium.launch(
                headless=True,
                executable_path=os.environ.get("STORYPULSE_CHROME"),
                args=_slim_chromium_args(),
            )
            try:
                page = browser.new_page(viewport={"width": size[0], "height": size[1]}, device_scale_factor=1)
                page.goto(f"{origin}/index.html", wait_until="domcontentloaded", timeout=60000)
                page.evaluate("cfg => window.prepareStorybook(cfg)", _build_asset_config(ep, rows, ep_dir, origin, size, burn_captions))

                while not stop_event.is_set():
                    try:
                        job = work_q.get_nowait()
                    except queue.Empty:
                        break
                    seg_mp4: Path = job["seg_mp4"]
                    tmp_mp4 = seg_mp4.with_suffix(".tmp.mp4")
                    ff_log = log_dir / f"{job['id']}.log"
                    token = f"w{wid}_{job['id']}_{job['hash'][:8]}"
                    jt0 = time.monotonic()
                    with ff_log.open("wb") as logf:
                        proc = subprocess.Popen(
                            build_segment_ffmpeg_cmd(tmp_mp4, fps, encoder),
                            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=logf,
                        )
                        server.attach_pipe(token, proc)
                        try:
                            if job["kind"] == "beat":
                                page.evaluate(
                                    """async ({beat, prev, tf, pf, fps, origin, token}) => {
                                        const canvas = document.getElementById('stageCanvas');
                                        for (let f = 0; f < tf; f++) {
                                            window.renderBeatFrame(beat, prev, f, tf, fps, pf);
                                            const blob = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('toBlob failed')), 'image/jpeg', 0.94));
                                            const resp = await fetch(`${origin}/__pipe?token=${encodeURIComponent(token)}`, { method: 'POST', body: blob });
                                            if (!resp.ok) throw new Error(`pipe failed: ${resp.status}`);
                                        }
                                    }""",
                                    {"beat": job["beat"], "prev": job["prev"], "tf": job["frames"], "pf": job["prev_frames"], "fps": fps, "origin": origin, "token": token},
                                )
                            elif job["kind"] == "branding_card":
                                page.evaluate(
                                    """async ({cfg, tf, fps, origin, token}) => {
                                        const canvas = document.getElementById('stageCanvas');
                                        for (let f = 0; f < tf; f++) {
                                            window.renderBrandingCardFrame(cfg, f, tf, fps);
                                            const blob = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('toBlob failed')), 'image/jpeg', 0.94));
                                            const resp = await fetch(`${origin}/__pipe?token=${encodeURIComponent(token)}`, { method: 'POST', body: blob });
                                            if (!resp.ok) throw new Error(`pipe failed: ${resp.status}`);
                                        }
                                    }""",
                                    {"cfg": job["cfg"], "tf": job["frames"], "fps": fps, "origin": origin, "token": token},
                                )
                            else:
                                page.evaluate(
                                    """async ({cfg, tf, fps, origin, token}) => {
                                        const canvas = document.getElementById('stageCanvas');
                                        for (let f = 0; f < tf; f++) {
                                            window.renderOutroFrame(cfg, f, tf, fps);
                                            const blob = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('toBlob failed')), 'image/jpeg', 0.94));
                                            const resp = await fetch(`${origin}/__pipe?token=${encodeURIComponent(token)}`, { method: 'POST', body: blob });
                                            if (!resp.ok) throw new Error(`pipe failed: ${resp.status}`);
                                        }
                                    }""",
                                    {"cfg": job["cfg"], "tf": job["frames"], "fps": fps, "origin": origin, "token": token},
                                )
                        finally:
                            server.detach_pipe(token)
                            if proc.stdin:
                                proc.stdin.close()
                            rc = proc.wait()
                    if rc != 0:
                        stop_event.set()
                        raise RuntimeError(f"FFmpeg failed on {job['id']} (see {ff_log})")
                    os.replace(tmp_mp4, seg_mp4)
                    with render_lock:
                        rendered_count += 1
                        cur_n = rendered_count
                    dt = time.monotonic() - jt0
                    print(f"[w{wid}] {job['id']} ({job['frames']}f) done in {dt:.1f}s [{cur_n}/{len(pending)}] freeRAM={available_ram_gb():.2f}GB", flush=True)
                    done_ids.append(job["id"])
            finally:
                browser.close()
        return done_ids

    try:
        if pending:
            if worker_count == 1:
                _worker_loop(0)
            else:
                print(f"[render_storybook] Launching {worker_count} parallel Chromium+FFmpeg pipelines ({encoder}, {fps}fps, freeRAM={free_ram_start}GB) for {len(pending)} pending segment(s)", flush=True)
                with ThreadPoolExecutor(max_workers=worker_count) as ex:
                    futs = [ex.submit(_worker_loop, wid) for wid in range(worker_count)]
                    for fut in as_completed(futs):
                        fut.result()
    finally:
        server.close()

    seg_paths = [j["seg_mp4"] for j in jobs]
    # Instant stream-copy concat + audio mux
    out_mp4.parent.mkdir(parents=True, exist_ok=True)
    concat_txt = ep_out / "concat_list.txt"
    concat_txt.write_text("\n".join(f"file '{p.resolve().as_posix()}'" for p in seg_paths), encoding="utf-8")
    tmp_final = out_mp4.with_suffix(".tmp.mp4")
    cmd = ["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(concat_txt)]
    use_audio = audio_wav if (audio_wav and audio_wav.is_file()) else (ep_out / "audio/master_audio.wav")
    if use_audio.is_file():
        cmd.extend(["-i", str(use_audio), "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-shortest"])
    else:
        cmd.extend(["-c:v", "copy"])
    cmd.extend(["-movflags", "+faststart", str(tmp_final)])
    with (log_dir / "concat.log").open("wb") as logf:
        rc = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=logf, check=False).returncode
    if rc != 0:
        raise RuntimeError("Stream-copy concat failed; see logs/concat.log")
    os.replace(tmp_final, out_mp4)
    return {
        "out": str(out_mp4),
        "bytes": out_mp4.stat().st_size,
        "segments": len(seg_paths),
        "rendered_new": rendered_count,
        "workers_used": worker_count,
        "encoder": encoder,
        "free_ram_start_gb": free_ram_start,
        "elapsed_sec": round(time.monotonic() - t_start, 2),
    }


def export_prompt_sheet(ep_dir: Path, out_md: Path) -> Path:
    ep, rows = _load_episode_and_rows(ep_dir)
    lines = [f"# {ep['title']} — Style 08 Prompt Sheet ({len(rows)} Beats)", ""]
    for r in rows:
        ref = "CHAR_REF: YES" if r.get("use_char_ref") == "YES" else "CHAR_REF: NO"
        lines.append(f"## {r['beat_id']} (`{r['image_file']}` | {ref})")
        lines.append(f"- **Cue:** {r['spoken_cue']}")
        lines.append(f"- **Prompt:** {r['prompt']}")
        lines.append("")
    out_md.parent.mkdir(parents=True, exist_ok=True)
    out_md.write_text("\n".join(lines), encoding="utf-8")
    return out_md


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_val = sub.add_parser("validate")
    p_val.add_argument("episode", nargs="?", type=Path, default=DEFAULT_EP)

    p_aud = sub.add_parser("audio")
    p_aud.add_argument("episode", nargs="?", type=Path, default=DEFAULT_EP)
    p_aud.add_argument("--mode", default="auto", choices=("auto", "user", "silent"))
    p_aud.add_argument("--out-dir", type=Path)

    p_plan = sub.add_parser("plan")
    p_plan.add_argument("episode", nargs="?", type=Path, default=DEFAULT_EP)
    p_plan.add_argument("--fps", type=int, default=60)
    p_plan.add_argument("--aspect", default="16:9", choices=("16:9", "9:16"))
    p_plan.add_argument("--encoder", default="libx264", choices=("libx264", "h264_amf"))
    p_plan.add_argument("--burn-captions", action="store_true")
    p_plan.add_argument("--workers", default="auto")

    p_prev = sub.add_parser("preview")
    p_prev.add_argument("episode", nargs="?", type=Path, default=DEFAULT_EP)
    p_prev.add_argument("--beats", default="BEAT_01,BEAT_44")
    p_prev.add_argument("--aspect", default="16:9", choices=("16:9", "9:16"))
    p_prev.add_argument("--include-outro", action="store_true")
    p_prev.add_argument("--include-cards", action="store_true")
    p_prev.add_argument("--burn-captions", action="store_true")

    p_ren = sub.add_parser("render")
    p_ren.add_argument("episode", nargs="?", type=Path, default=DEFAULT_EP)
    p_ren.add_argument("--fps", type=int, default=60)
    p_ren.add_argument("--aspect", default="16:9", choices=("16:9", "9:16"))
    p_ren.add_argument("--encoder", default="libx264", choices=("libx264", "h264_amf"))
    p_ren.add_argument("--audio-wav", type=Path)
    p_ren.add_argument("--burn-captions", action="store_true")
    p_ren.add_argument("--workers", default="auto")
    p_ren.add_argument("--out", type=Path, required=True)

    p_pr = sub.add_parser("gen-prompts")
    p_pr.add_argument("episode", nargs="?", type=Path, default=DEFAULT_EP)
    p_pr.add_argument("--out", type=Path)

    args = parser.parse_args()
    if args.cmd == "validate":
        errs, warns = validate_episode(args.episode)
        print(f"[storybook validate] {args.episode.name}: {len(errs)} error(s), {len(warns)} warning(s)")
        for w in warns:
            print(f"  WARN: {w}")
        for e in errs:
            print(f"  ERROR: {e}")
        sys.exit(1 if errs else 0)
    if args.cmd == "audio":
        out_dir = args.out_dir or (_episode_out_dir(args.episode) / "audio")
        print(json.dumps(build_episode_audio(args.episode, out_dir, mode=args.mode), indent=2))
        return
    if args.cmd == "plan":
        print(json.dumps(plan_episode(args.episode, fps=args.fps, aspect=args.aspect, encoder=args.encoder, burn_captions=args.burn_captions, workers=args.workers), indent=2))
        return
    if args.cmd == "preview":
        saved = preview_beats(args.episode, [b.strip() for b in args.beats.split(",") if b.strip()], aspect=args.aspect, include_outro=args.include_outro, include_cards=args.include_cards, burn_captions=args.burn_captions)
        print("Saved validation screenshots:", [str(p) for p in saved])
        return
    if args.cmd == "render":
        print(json.dumps(render_episode(args.episode, args.out, fps=args.fps, aspect=args.aspect, encoder=args.encoder, audio_wav=args.audio_wav, burn_captions=args.burn_captions, workers=args.workers), indent=2))
        return
    if args.cmd == "gen-prompts":
        out_md = args.out or (args.episode.resolve() / "input/prompts.md")
        print(export_prompt_sheet(args.episode, out_md))


if __name__ == "__main__":
    main()
