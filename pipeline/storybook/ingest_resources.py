#!/usr/bin/env python3
"""Reusable PDF tranche artwork & narration ingester for StoryPulse Storybook.

Extracts lossless embedded RGB images from `resources/*_beats_<start>_<end>*.pdf`
in strict `/Pages -> /Kids` order using Python stdlib (`base64.a85decode` + `zlib` +
`PIL`) — zero external PDF dependencies required.

Defaults:
  - Crops bottom 48px to clear the `Gemini Notebook` watermark.
  - Center-crops 48px left/right to save exact lossless 1280x720 (16:9) PNGs.
  - Names files `ep1_b{NN}_{MMmSSs}-{MMmSSs}.png` and updates `timeline.csv`.
  - Converts newest narration WAV/MP3 in `resources/` to 48 kHz stereo `narration.wav`.
"""
from __future__ import annotations

import argparse
import base64
import csv
import io
import json
import math
import os
import re
import subprocess
import zlib
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_EP = ROOT / "RAMAYANA FOR KIDS/ep1"
TRANCHE_RE = re.compile(r"beats_(\d+)_(\d+)(?:_v(\d+))?\.pdf$", re.IGNORECASE)


def _fmt_mmss(sec: float) -> str:
    total = max(0, int(round(sec)))
    m, s = divmod(total, 60)
    return f"{m:02d}m{s:02d}s"


def select_latest_tranches(resources_dir: Path) -> list[tuple[int, int, Path]]:
    """Pick the highest `_vN` version per `(start_beat, end_beat)` range."""
    best: dict[tuple[int, int], tuple[int, Path]] = {}
    for p in sorted(resources_dir.glob("*.pdf")):
        m = TRANCHE_RE.search(p.name)
        if not m:
            continue
        b0, b1 = int(m.group(1)), int(m.group(2))
        ver = int(m.group(3)) if m.group(3) else 0
        key = (b0, b1)
        if key not in best or ver >= best[key][0]:
            best[key] = (ver, p)
    return [(k[0], k[1], v[1]) for k, v in sorted(best.items())]


def _parse_pdf_objects(data: bytes) -> dict[int, tuple[int, int]]:
    """Index byte spans `(start, end)` for every `N 0 obj ... endobj` without backtracking."""
    objs: dict[int, tuple[int, int]] = {}
    for m in re.finditer(rb"(?:^|[\r\n])(\d+)\s+0\s+obj\b", data):
        oid = int(m.group(1))
        start = m.end()
        end = data.find(b"endobj", start)
        if end != -1:
            objs[oid] = (start, end)
    return objs


def _decode_image_object(data: bytes, span: tuple[int, int]) -> Image.Image:
    s0, s1 = span
    st_idx = data.find(b"stream", s0, s1)
    if st_idx == -1:
        raise ValueError("Image object missing stream marker")
    hdr = data[s0:st_idx].decode("latin1", "replace")
    ds = st_idx + 6
    if data[ds : ds + 2] == b"\r\n":
        ds += 2
    elif data[ds : ds + 1] in (b"\n", b"\r"):
        ds += 1
    de = data.rfind(b"endstream", ds, s1)
    if de == -1:
        raise ValueError("Image object missing endstream marker")
    payload = data[ds:de].strip()

    if "/ASCII85Decode" in hdr:
        payload = base64.a85decode(payload, adobe=True)
    if "/DCTDecode" in hdr:
        return Image.open(io.BytesIO(payload)).convert("RGB")
    if "/FlateDecode" in hdr:
        payload = zlib.decompress(payload)

    wm = re.search(r"/Width\s+(\d+)", hdr)
    hm = re.search(r"/Height\s+(\d+)", hdr)
    if not wm or not hm:
        raise ValueError(f"Missing Width/Height in PDF image dict: {hdr[:200]}")
    w, h = int(wm.group(1)), int(hm.group(1))
    mode = "L" if "/DeviceGray" in hdr else "RGB"
    channels = 1 if mode == "L" else 3
    if len(payload) != w * h * channels:
        raise ValueError(f"Unexpected raw buffer size {len(payload)} for {w}x{h} {mode}")
    return Image.frombytes(mode, (w, h), payload).convert("RGB")


def extract_pdf_images_in_order(pdf_path: Path) -> list[Image.Image]:
    """Extract one embedded `/Subtype /Image` XObject per page in `/Pages -> /Kids` order."""
    data = pdf_path.read_bytes()
    objs = _parse_pdf_objects(data)

    page_ids: list[int] = []
    for _oid, (s0, s1) in objs.items():
        chunk = data[s0:s1]
        if re.search(rb"/Type\s*/Pages\b", chunk) and b"/Kids" in chunk:
            km = re.search(rb"/Kids\s*\[([^\]]+)\]", chunk)
            if km:
                page_ids = [int(x) for x in re.findall(rb"(\d+)\s+0\s+R", km.group(1))]
                break
    if not page_ids:
        raise ValueError(f"No /Pages /Kids tree found in {pdf_path.name}")

    images: list[Image.Image] = []
    for pid in page_ids:
        p0, p1 = objs[pid]
        pchunk = data[p0:p1]
        xobj_m = re.search(rb"/XObject\s*<<([\s\S]*?)>>", pchunk)
        if not xobj_m:
            raise ValueError(f"Page obj {pid} missing /XObject dict in {pdf_path.name}")
        refs = [int(x) for x in re.findall(rb"(\d+)\s+0\s+R", xobj_m.group(1))]
        if not refs:
            raise ValueError(f"Page obj {pid} has no XObject image ref in {pdf_path.name}")
        images.append(_decode_image_object(data, objs[refs[0]]))
    return images


def crop_watermark(img: Image.Image, *, crop_bottom: int = 48, exact_16_9: bool = True) -> Image.Image:
    """Remove bottom watermark strip and optionally center-crop to exact 16:9 (no resampling)."""
    w, h = img.size
    new_h = max(1, h - max(0, crop_bottom))
    if not exact_16_9:
        return img.crop((0, 0, w, new_h))
    target_w = int(round(new_h * 16.0 / 9.0))
    if target_w <= w:
        dx = (w - target_w) // 2
        return img.crop((dx, 0, dx + target_w, new_h))
    target_h = int(round(w * 9.0 / 16.0))
    return img.crop((0, 0, w, min(new_h, target_h)))


def _load_csv_rows(csv_path: Path) -> list[dict]:
    with csv_path.open("r", encoding="utf-8", newline="") as fh:
        return list(csv.DictReader(fh))


def _save_csv_rows(csv_path: Path, rows: list[dict]) -> None:
    tmp = csv_path.with_suffix(".tmp.csv")
    with tmp.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)
    os.replace(tmp, csv_path)


def _ingest_narration(resources_dir: Path, ep_dir: Path, *, overwrite: bool) -> dict | None:
    cands = sorted(
        [p for p in resources_dir.iterdir() if p.is_file() and p.suffix.lower() in (".wav", ".mp3", ".m4a")],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not cands:
        return None
    src = cands[0]
    dst = ep_dir / "assets/audio/narration.wav"
    dst.parent.mkdir(parents=True, exist_ok=True)
    if overwrite or not dst.is_file():
        tmp = dst.with_suffix(".tmp.wav")
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", str(src), "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(tmp)],
            check=True,
        )
        os.replace(tmp, dst)
    dur_str = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(dst)],
        text=True,
    ).strip()
    return {"source": src.name, "target": str(dst), "duration_sec": round(float(dur_str), 3)}


def build_contact_sheet(beats_dir: Path, rows: list[dict], out_png: Path, cols: int = 5) -> Path | None:
    present = [(r, beats_dir / r["image_file"]) for r in rows if (beats_dir / r["image_file"]).is_file()]
    if not present:
        return None
    tw, th, label_h, pad = 384, 216, 28, 12
    nrows = math.ceil(len(present) / cols)
    canvas = Image.new("RGB", (cols * tw + (cols + 1) * pad, nrows * (th + label_h) + (nrows + 1) * pad), (18, 20, 24))
    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype(r"C:\Windows\Fonts\segoeui.ttf", 14)
    except Exception:
        font = ImageFont.load_default()
    for idx, (r, img_p) in enumerate(present):
        rr, cc = divmod(idx, cols)
        x = pad + cc * (tw + pad)
        y = pad + rr * (th + label_h + pad)
        with Image.open(img_p) as im:
            thumb = im.resize((tw, th), Image.Resampling.LANCZOS)
        canvas.paste(thumb, (x, y))
        draw.text((x + 6, y + th + 6), f"{r['beat_id']} · {r['image_file']}", fill=(247, 208, 122), font=font)
    out_png.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_png)
    return out_png


def ingest_episode_resources(
    ep_dir: Path,
    resources_dir: Path | None = None,
    *,
    crop_bottom: int = 48,
    exact_16_9: bool = True,
    overwrite: bool = False,
    contact_sheet: bool = False,
) -> dict:
    ep_dir = ep_dir.resolve()
    if resources_dir is not None:
        pdf_dir = resources_dir.resolve()
        audio_in_dir = pdf_dir
    else:
        audio_in_dir = ep_dir / "input"
        pdf_dir = (audio_in_dir / "pdfs") if (audio_in_dir / "pdfs").is_dir() else audio_in_dir
    beats_dir = ep_dir / "assets/beats"
    beats_dir.mkdir(parents=True, exist_ok=True)

    ep_out = ep_dir / "output"
    synced_csv = ep_out / "audio/timeline_synced.csv"
    base_csv = ep_dir / "timeline.csv"
    rows = _load_csv_rows(base_csv)
    timing_rows = _load_csv_rows(synced_csv) if synced_csv.is_file() else rows
    timing_by_id = {r["beat_id"]: r for r in timing_rows}

    tranches = select_latest_tranches(pdf_dir)
    extracted: list[str] = []
    tranches_used: list[str] = []
    for b0, b1, pdf_p in tranches:
        imgs = extract_pdf_images_in_order(pdf_p)
        expected = b1 - b0 + 1
        if len(imgs) != expected:
            raise ValueError(f"{pdf_p.name}: expected {expected} pages for beats {b0}..{b1}, got {len(imgs)}")
        tranches_used.append(pdf_p.name)
        for offset, img in enumerate(imgs):
            beat_num = b0 + offset
            bid = f"BEAT_{beat_num:02d}"
            tr = timing_by_id.get(bid)
            ep_tag = ep_dir.name
            if tr is not None:
                fname = f"{ep_tag}_b{beat_num:02d}_{_fmt_mmss(float(tr['start_sec']))}-{_fmt_mmss(float(tr['end_sec']))}.png"
            else:
                fname = f"{ep_tag}_b{beat_num:02d}.png"
            dst = beats_dir / fname
            # Remove older untimestamped / differently-timestamped file for this same beat number.
            for old in beats_dir.glob(f"{ep_tag}_b{beat_num:02d}*.png"):
                if old.name != fname:
                    old.unlink()
            if overwrite or not dst.is_file():
                cropped = crop_watermark(img, crop_bottom=crop_bottom, exact_16_9=exact_16_9)
                tmp = dst.with_suffix(".tmp.png")
                cropped.save(tmp, format="PNG", compress_level=6)
                os.replace(tmp, dst)
            # Update row's image_file reference in timeline.csv
            for row in rows:
                if row["beat_id"] == bid:
                    row["image_file"] = fname
                    break
            extracted.append(fname)

    _save_csv_rows(base_csv, rows)
    if synced_csv.is_file():
        img_by_id = {r["beat_id"]: r["image_file"] for r in rows}
        srows = _load_csv_rows(synced_csv)
        for sr in srows:
            if sr["beat_id"] in img_by_id:
                sr["image_file"] = img_by_id[sr["beat_id"]]
        _save_csv_rows(synced_csv, srows)
    narration = _ingest_narration(audio_in_dir, ep_dir, overwrite=overwrite)
    sheet_path = (
        build_contact_sheet(beats_dir, rows, ep_out / "validation" / f"ramayanam_{ep_dir.name}_ingested_beats.png")
        if contact_sheet
        else None
    )
    present = sum(1 for r in rows if (beats_dir / r["image_file"]).is_file())
    return {
        "tranches_used": tranches_used,
        "extracted_count": len(extracted),
        "beats_present": present,
        "beats_missing": len(rows) - present,
        "sample_files": extracted[:3] + (["..."] + extracted[-2:] if len(extracted) > 5 else []),
        "crop_bottom_px": crop_bottom,
        "exact_16_9": exact_16_9,
        "narration": narration,
        "contact_sheet": str(sheet_path) if sheet_path else None,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("episode", nargs="?", type=Path, default=DEFAULT_EP)
    parser.add_argument("--resources", type=Path, default=None, help="Optional override dir (defaults to <ep>/input/pdfs & <ep>/input)")
    parser.add_argument("--crop-bottom", type=int, default=48)
    parser.add_argument("--no-16-9", action="store_true")
    parser.add_argument("--overwrite", action="store_true")
    parser.add_argument("--contact-sheet", action="store_true")
    args = parser.parse_args()
    report = ingest_episode_resources(
        args.episode,
        args.resources,
        crop_bottom=args.crop_bottom,
        exact_16_9=not args.no_16_9,
        overwrite=args.overwrite,
        contact_sheet=args.contact_sheet,
    )
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
