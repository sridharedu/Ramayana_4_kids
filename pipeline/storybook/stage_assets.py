#!/usr/bin/env python3
"""Idempotent asset stager pulling safe, kid-friendly audio & brand assets from MY WORLD.

Converts MP3/WAV stems cleanly into 48 kHz 16-bit stereo WAV under `storybook/shared_audio/`
and applies two-pass loudnorm (-16.0 LUFS, TP=-1.5 dBTP) to every music bed so beat-to-beat
mood transitions have zero volume jumps or MP3 clipping peaks.
Dark/horror tracks are explicitly excluded.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline"))
from audio_compiler import run_two_pass_loudnorm  # noqa: E402

WORLD_ROOT = Path(os.environ.get("STORYPULSE_MY_WORLD", str(ROOT.parent)))
SHARED_ASSETS = ROOT / "storybook/shared_assets"
SHARED_MUSIC = ROOT / "storybook/shared_audio/music"
SHARED_POOL = ROOT / "storybook/shared_audio/pool"
SHARED_SFX = ROOT / "storybook/shared_audio/sfx"

BRAND_ASSETS = [
    ("brand_eezstories_logo.webp", SHARED_ASSETS / "brand_eezstories_logo.webp"),
]

# Active kid-safe music beds (all normalized to -16.0 LUFS, TP=-1.5 dBTP).
MUSIC_MAP: list[tuple[str, str]] = [
    ("RAW-Sounds/Yung Logos - Epic Journey.mp3", "grand_regal.wav"),
    ("Diorama-3D-Engine/library/audio/suspense_music/bgm_mystery_musicbox_intro_loop.wav", "mysterious_flute.wav"),
    ("Diorama-3D-Engine/library/audio/suspense_music/bgm_underwater_dreamy_calm_loop.wav", "peaceful_garden.wav"),
    ("Diorama-3D-Engine/library/audio/suspense_music/bgm_melancholy_night_drama_loop.wav", "tender_emotion.wav"),
    ("Diorama-3D-Engine/library/audio/suspense_music/bgm_epic_climax_strings_cue.wav", "celestial_suspense.wav"),
    ("mytho-sounds/Aditya Verma, Subir Dev - Manj Khammaj - Teental.mp3", "noble_santoor.wav"),
    ("mytho-sounds/Kevin MacLeod - Bumba Crossing.mp3", "joyful_adventure.wav"),
    ("mytho-sounds/Kevin MacLeod - If I Had a Chicken.mp3", "playful_energy.wav"),
]

# Extra tracks parked in shared pool for future series (not assigned to Ramayanam EP01).
POOL_MAP: list[tuple[str, str]] = [
    ("mytho-sounds/JVNA - Stars.mp3", "jvna_stars.wav"),
    ("mytho-sounds/Kevin MacLeod - Dance of the Sugar Plum Fairy.mp3", "sugar_plum_fairy.wav"),
    ("mytho-sounds/Kevin MacLeod - Fluffing a Duck.mp3", "fluffing_a_duck.wav"),
    ("mytho-sounds/Kevin MacLeod - Hall of the Mountain King.mp3", "hall_mountain_king.wav"),
    ("mytho-sounds/Kevin MacLeod - Local Elevator.mp3", "local_elevator.wav"),
]

SFX_MAP: list[tuple[str, str]] = [
    ("Diorama-3D-Engine/library/audio/ambience_night/amb_dawn_village_morning_loop.wav", "forest_birds.wav"),
    ("Diorama-3D-Engine/library/audio/ambience_night/amb_night_water_stream_loop.wav", "water_ripple.wav"),
    ("Diorama-3D-Engine/library/audio/story_foley_sfx/sfx_night_wind_gust_pass.wav", "wind_rush.wav"),
    ("Diorama-3D-Engine/library/audio/story_foley_sfx/sfx_suspense_riser_build.wav", "tense_timpani.wav"),
]

ATTRIBUTION_LINES: list[tuple[str, str]] = [
    ("joyful_adventure.wav", "Bumba Crossing by Kevin MacLeod is licensed under a Creative Commons Attribution 4.0 license. https://creativecommons.org/licenses/by/4.0/"),
    ("playful_energy.wav", "If I Had a Chicken by Kevin MacLeod is licensed under a Creative Commons Attribution 4.0 license. https://creativecommons.org/licenses/by/4.0/"),
    ("pool/sugar_plum_fairy.wav", "Dance of the Sugar Plum Fairy by Kevin MacLeod is licensed under a Creative Commons Attribution 4.0 license. https://creativecommons.org/licenses/by/4.0/"),
    ("pool/fluffing_a_duck.wav", "Fluffing a Duck by Kevin MacLeod is licensed under a Creative Commons Attribution 4.0 license. https://creativecommons.org/licenses/by/4.0/"),
    ("pool/hall_mountain_king.wav", "Hall of the Mountain King by Kevin MacLeod is licensed under a Creative Commons Attribution 4.0 license. https://creativecommons.org/licenses/by/4.0/"),
    ("pool/local_elevator.wav", "Local Elevator by Kevin MacLeod is licensed under a Creative Commons Attribution 4.0 license. https://creativecommons.org/licenses/by/4.0/"),
]

FALLBACK_MUSIC: list[str] = []
FALLBACK_SFX = [
    "temple_bell.wav", "fire_crackle.wav", "veena_pluck.wav", "veena_strum.wav",
    "royal_horn_soft.wav", "gentle_rain.wav", "horse_gallop.wav", "elephant_soft.wav",
    "harp_shimmer.wav", "bow_twang_soft.wav",
    "soft_whoosh.wav", "page_turn.wav", "mystery_chime.wav", "soft_chime.wav",
    "chime_sparkle.wav", "cliffhanger_chime.wav", "upbeat_strum.wav",
    "playful_boing.wav", "coin_clink.wav",
]


def _find_source(rel: str) -> Path | None:
    for base in (ROOT, WORLD_ROOT):
        cand = base / rel
        if cand.is_file():
            return cand
    return None


def _convert_to_wav_48k(src: Path, dst: Path, *, normalize_lufs: float | None = None, target_tp: float = -1.5) -> dict:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.is_file() and dst.stat().st_size > 1024:
        return {"bytes": dst.stat().st_size, "skipped": True}
    if normalize_lufs is None:
        tmp = dst.with_suffix(".tmp.wav")
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", str(src), "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(tmp)],
            check=True,
        )
        os.replace(tmp, dst)
        return {"bytes": dst.stat().st_size, "normalized": False}
    with tempfile.TemporaryDirectory() as td:
        raw_wav = Path(td) / "raw.wav"
        norm_wav = dst.with_suffix(".tmp.wav")
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", str(src), "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", str(raw_wav)],
            check=True,
        )
        _, stats = run_two_pass_loudnorm(raw_wav, norm_wav, target_i=normalize_lufs, target_tp=target_tp, target_lra=11.0)
        os.replace(norm_wav, dst)
        return {
            "bytes": dst.stat().st_size,
            "normalized": True,
            "lufs": float(stats.get("input_i", normalize_lufs)),
            "tp": float(stats.get("input_tp", target_tp)),
        }


def _write_attribution_md() -> Path:
    out_md = ROOT / "storybook/shared_audio/ATTRIBUTION.md"
    lines = [
        "# Audio Attribution (Storybook Shared Library)",
        "",
        "Paste the lines below for any tracks used in your episode description (required both on YouTube and outside platforms such as Reels/Shorts):",
        "",
    ]
    for stem, text in ATTRIBUTION_LINES:
        lines.append(f"- **`{stem}`**: {text}")
    lines.append("")
    lines.append("> `noble_santoor.wav` (*Manj Khammaj - Teental* by Aditya Verma, Subir Dev) and `pool/jvna_stars.wav` (*Stars* by JVNA) are standard YouTube Audio Library tracks (no attribution required).")
    out_md.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return out_md


def stage_all(*, overwrite: bool = False, include_pool: bool = True) -> dict:
    SHARED_ASSETS.mkdir(parents=True, exist_ok=True)
    SHARED_MUSIC.mkdir(parents=True, exist_ok=True)
    SHARED_SFX.mkdir(parents=True, exist_ok=True)
    if include_pool:
        SHARED_POOL.mkdir(parents=True, exist_ok=True)

    staged_brand, missing_brand = [], []
    for rel, dst in BRAND_ASSETS:
        src = _find_source(rel)
        if src is None:
            missing_brand.append(rel)
            continue
        if overwrite or not dst.is_file():
            shutil.copy2(src, dst)
        staged_brand.append(str(dst.relative_to(ROOT)))

    staged_music, missing_music = [], []
    for rel, target_name in MUSIC_MAP:
        dst = SHARED_MUSIC / target_name
        src = _find_source(rel)
        if src is None:
            missing_music.append({"source": rel, "target": target_name})
            continue
        if overwrite and dst.is_file():
            dst.unlink()
        info = _convert_to_wav_48k(src, dst, normalize_lufs=-16.0, target_tp=-1.5)
        staged_music.append({"target": target_name, "source": rel, **info})

    staged_pool = []
    if include_pool:
        for rel, target_name in POOL_MAP:
            dst = SHARED_POOL / target_name
            src = _find_source(rel)
            if src is None:
                continue
            if overwrite and dst.is_file():
                dst.unlink()
            info = _convert_to_wav_48k(src, dst, normalize_lufs=-16.0, target_tp=-1.5)
            staged_pool.append({"target": target_name, "source": rel, **info})

    staged_sfx, missing_sfx = [], []
    for rel, target_name in SFX_MAP:
        dst = SHARED_SFX / target_name
        src = _find_source(rel)
        if src is None:
            missing_sfx.append({"source": rel, "target": target_name})
            continue
        if overwrite and dst.is_file():
            dst.unlink()
        info = _convert_to_wav_48k(src, dst, normalize_lufs=None)
        staged_sfx.append({"target": target_name, "source": rel, **info})

    attr_md = _write_attribution_md()
    return {
        "world_root": str(WORLD_ROOT),
        "staged_brand": staged_brand,
        "missing_brand": missing_brand,
        "staged_music": staged_music,
        "missing_music": missing_music,
        "staged_pool": staged_pool,
        "staged_sfx": staged_sfx,
        "missing_sfx": missing_sfx,
        "attribution_md": str(attr_md.relative_to(ROOT)),
        "procedural_fallback_music": [n for n in FALLBACK_MUSIC if not (SHARED_MUSIC / n).is_file()],
        "procedural_fallback_sfx": [n for n in FALLBACK_SFX if not (SHARED_SFX / n).is_file()],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--overwrite", action="store_true", help="Re-convert and re-normalize existing staged WAVs")
    parser.add_argument("--no-pool", action="store_true", help="Skip staging unused mytho-sounds pool tracks")
    args = parser.parse_args()
    report = stage_all(overwrite=args.overwrite, include_pool=not args.no_pool)
    print(json.dumps(report, indent=2))
    print(
        f"[stage_assets] Brand={len(report['staged_brand'])}, "
        f"Music={len(report['staged_music'])}, Pool={len(report['staged_pool'])}, "
        f"SFX={len(report['staged_sfx'])}, ProceduralFallback(music={len(report['procedural_fallback_music'])}, "
        f"sfx={len(report['procedural_fallback_sfx'])})"
    )


if __name__ == "__main__":
    main()
