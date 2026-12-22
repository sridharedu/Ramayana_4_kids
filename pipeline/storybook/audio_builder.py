#!/usr/bin/env python3
"""Storybook 3-Tier Audio Aligner & Mixer (`audio_builder.py`).

Supports:
  - User-supplied `narration.wav` (+ optional Polly JSON / SRT / beat_timings.json
    or automatic NumPy silence-valley beat alignment)
  - Optional `--mode silent` dry-run for offline testing before narration arrives
  - Optional `--mode edge` scratch narration (`te-IN-MohanNeural`)
  - Tier 2 music beds (-24 dB) with 7-core -> 14-mood fallback + NumPy raga synth
  - Tier 3 micro-SFX (-16 dB) with staged WAV lookup + 26-cue NumPy fallback
  - FFmpeg sidechaincompress ducking + two-pass loudnorm (-14.0 LUFS, TP=-2.0 dBTP)
"""
from __future__ import annotations

import csv
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline"))
from audio_compiler import run_two_pass_loudnorm  # noqa: E402

SHARED_MUSIC = ROOT / "storybook/shared_audio/music"
SHARED_SFX = ROOT / "storybook/shared_audio/sfx"
SR = 48000

# Map all 14 CSV music_moods cleanly onto staged core tracks (exact filename overrides win).
MOOD_ALIASES: dict[str, list[str]] = {
    "mysterious_flute": ["mysterious_flute"],
    "serene_ashram": ["serene_ashram", "mysterious_flute", "peaceful_garden"],
    "flashback_story": ["flashback_story", "mysterious_flute"],
    "joyful_adventure": ["joyful_adventure"],
    "playful_energy": ["playful_energy", "joyful_adventure"],
    "warm_market": ["warm_market", "noble_santoor", "joyful_adventure"],
    "noble_santoor": ["noble_santoor"],
    "peaceful_garden": ["peaceful_garden", "noble_santoor"],
    "grand_regal": ["grand_regal"],
    "uplifting_hope": ["uplifting_hope", "grand_regal"],
    "sacred_yaga": ["sacred_yaga", "peaceful_garden", "grand_regal"],
    "tender_emotion": ["tender_emotion"],
    "celestial_suspense": ["celestial_suspense"],
    "cliffhanger_outro": ["cliffhanger_outro", "celestial_suspense"],
    # EP02 mood aliases (all resolve to staged -16.0 LUFS kid-safe WAV beds)
    "celestial_mystery": ["celestial_mystery", "mysterious_flute", "celestial_suspense"],
    "divine_vaikuntha": ["divine_vaikuntha", "peaceful_garden", "noble_santoor"],
    "dark_tension": ["dark_tension", "celestial_suspense"],
    "tender_joy": ["tender_joy", "tender_emotion", "peaceful_garden"],
    "grand_celebration": ["grand_celebration", "grand_regal", "joyful_adventure"],
    "childhood_play": ["childhood_play", "playful_energy", "joyful_adventure"],
    "cliffhanger_suspense": ["cliffhanger_suspense", "celestial_suspense"],
}

SFX_ALIASES: dict[str, list[str]] = {
    "breeze_leaves": ["breeze_leaves", "forest_birds"],
    "dry_wind": ["dry_wind", "wind_rush"],
    "soft_sigh_wind": ["soft_sigh_wind", "wind_rush"],
    # EP02 SFX aliases
    "ocean_waves_soft": ["ocean_waves_soft", "water_ripple"],
    "tense_strings": ["tense_strings", "tense_timpani"],
    "deep_drum_boom": ["deep_drum_boom", "tense_timpani"],
    "divine_chime": ["divine_chime", "soft_chime"],
    "celestial_chimes": ["celestial_chimes", "chime_sparkle"],
    "fire_whoosh_chime": ["fire_whoosh_chime", "fire_crackle"],
    "dramatic_horn_soft": ["dramatic_horn_soft", "royal_horn_soft"],
    "divine_flute_swell": ["divine_flute_swell", "harp_shimmer"],
    "child_giggle_soft": ["child_giggle_soft", "soft_chime"],
}

RAGA_SCALES: dict[str, list[float]] = {
    "mysterious_flute": [261.63, 293.66, 329.63, 392.00, 440.00],
    "joyful_adventure": [293.66, 329.63, 369.99, 440.00, 493.88, 587.33],
    "noble_santoor": [261.63, 293.66, 329.63, 392.00, 440.00, 523.25],
    "serene_ashram": [220.00, 261.63, 293.66, 329.63, 392.00],
    "grand_regal": [293.66, 329.63, 392.00, 440.00, 523.25, 587.33],
    "peaceful_garden": [261.63, 329.63, 392.00, 440.00, 523.25],
    "playful_energy": [329.63, 392.00, 440.00, 493.88, 587.33, 659.25],
    "warm_market": [261.63, 293.66, 329.63, 392.00, 440.00],
    "tender_emotion": [220.00, 246.94, 261.63, 329.63, 392.00],
    "flashback_story": [196.00, 220.00, 261.63, 293.66, 329.63],
    "uplifting_hope": [261.63, 329.63, 392.00, 493.88, 523.25, 587.33],
    "sacred_yaga": [196.00, 261.63, 293.66, 392.00, 440.00],
    "celestial_suspense": [146.83, 220.00, 233.08, 293.66, 329.63],
    "cliffhanger_outro": [146.83, 220.00, 261.63, 293.66, 349.23],
    "celestial_mystery": [196.00, 261.63, 293.66, 329.63, 392.00],
    "divine_vaikuntha": [220.00, 261.63, 329.63, 392.00, 440.00, 523.25],
    "dark_tension": [146.83, 196.00, 220.00, 233.08, 293.66],
    "tender_joy": [261.63, 293.66, 329.63, 392.00, 493.88],
    "grand_celebration": [293.66, 329.63, 369.99, 440.00, 523.25, 587.33],
    "childhood_play": [329.63, 392.00, 440.00, 523.25, 587.33, 659.25],
    "cliffhanger_suspense": [146.83, 220.00, 233.08, 293.66, 349.23],
}


def load_csv_rows(csv_path: Path) -> list[dict]:
    with csv_path.open("r", encoding="utf-8", newline="") as fh:
        rows = list(csv.DictReader(fh))
    return rows


def load_audio_stereo(path: Path) -> np.ndarray:
    raw = subprocess.check_output(
        ["ffmpeg", "-v", "error", "-i", str(path), "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"],
        stderr=subprocess.DEVNULL,
    )
    return np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)


def save_wav_i16(path: Path, stereo: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(stereo * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def _tile_crossfade(sig: np.ndarray, target_len: int, xfade_s: float = 1.2) -> np.ndarray:
    if len(sig) == 0:
        return np.zeros((target_len, 2), dtype=np.float64)
    out = np.zeros((target_len, 2), dtype=np.float64)
    xf = min(len(sig) // 3, int(xfade_s * SR))
    step = max(1, len(sig) - xf)
    pos = 0
    while pos < target_len:
        chunk = sig[: min(len(sig), target_len - pos)].copy()
        if pos > 0 and xf > 1 and len(chunk) > xf:
            chunk[:xf] *= np.linspace(0.0, 1.0, xf)[:, None]
        if pos + len(chunk) < target_len and xf > 1 and len(chunk) > xf:
            chunk[-xf:] *= np.linspace(1.0, 0.0, xf)[:, None]
        out[pos : pos + len(chunk)] += chunk
        pos += step
    return out


def synth_music_bed(mood: str, dur_s: float, seed: int = 108) -> np.ndarray:
    """Procedural tanpura drone + bansuri/santoor-inspired raga underscore."""
    n = max(1, int(math.ceil(dur_s * SR)))
    t = np.arange(n, dtype=np.float64) / SR
    scale = RAGA_SCALES.get(mood, RAGA_SCALES["noble_santoor"])
    root = scale[0] * 0.5
    drone = (
        0.16 * np.sin(2.0 * math.pi * root * t)
        + 0.11 * np.sin(2.0 * math.pi * (root * 1.5) * t + 0.3)
        + 0.06 * np.sin(2.0 * math.pi * (root * 2.0) * t + 0.8)
    ) * (0.78 + 0.22 * np.sin(t * 0.35))
    left = drone.copy()
    right = drone * 0.96
    rng = np.random.default_rng(seed + sum(ord(c) for c in mood))
    # Plucked santoor / breathy bansuri motif
    note_step = 1.65 if mood in ("playful_energy", "joyful_adventure", "warm_market") else 2.4
    pos = 0.2
    idx = 0
    while pos < dur_s - 0.5:
        freq = scale[(idx + int(rng.integers(0, 2))) % len(scale)]
        i0 = int(pos * SR)
        m = min(n - i0, int(1.9 * SR))
        if m > 16:
            lt = np.arange(m, dtype=np.float64) / SR
            env = np.sin(np.minimum(1.0, lt / 0.06) * math.pi * 0.5) * np.exp(-lt * 1.8)
            vib = 1.0 + 0.004 * np.sin(2.0 * math.pi * 4.5 * lt)
            note = (np.sin(2.0 * math.pi * freq * vib * lt) + 0.24 * np.sin(4.0 * math.pi * freq * lt) * np.exp(-lt * 3.0)) * env * 0.16
            pan = -0.35 if idx % 2 == 0 else 0.35
            left[i0 : i0 + m] += note * math.sqrt(0.5 * (1.0 - pan))
            right[i0 : i0 + m] += note * math.sqrt(0.5 * (1.0 + pan))
        pos += note_step
        idx += 1
    return np.clip(np.stack([left, right], axis=1) * 0.72, -0.95, 0.95)


def synth_sfx(cue: str, dur_cap: float = 4.0, seed: int = 77) -> np.ndarray:
    """Deterministic NumPy fallback covering all 26 EP01 micro-SFX cues."""
    rng = np.random.default_rng(seed + sum(ord(c) for c in cue))
    if cue in ("fire_crackle", "gentle_rain", "forest_birds", "breeze_leaves", "water_ripple", "dry_wind"):
        dur = min(max(dur_cap, 2.0), 14.0)
    else:
        dur = min(max(dur_cap, 0.6), 3.6)
    n = max(1, int(dur * SR))
    t = np.arange(n, dtype=np.float64) / SR

    def tone_stereo(freq: float, decay: float, amp: float = 0.55, harm: float = 0.25) -> np.ndarray:
        env = np.sin(np.minimum(1.0, t / 0.01) * math.pi * 0.5) * np.exp(-t * decay)
        s = (np.sin(2 * math.pi * freq * t) + harm * np.sin(4 * math.pi * freq * t) * np.exp(-t * decay * 1.4)) * env * amp
        return np.stack([s, s * 0.96], axis=1)

    if cue == "temple_bell":
        env = np.exp(-t * 1.35)
        s = (0.55 * np.sin(2 * math.pi * 523.25 * t) + 0.30 * np.sin(2 * math.pi * 1046.5 * t) + 0.22 * np.sin(2 * math.pi * 1388.0 * t)) * env * 0.55
        return np.stack([s, s * 0.94], axis=1)
    if cue == "fire_crackle":
        raw = rng.standard_normal(n)
        rumble = np.convolve(raw, np.ones(120) / 120.0, mode="same") * 0.45
        pops = (rng.random(n) > 0.9985).astype(np.float64) * rng.uniform(0.3, 0.9, size=n)
        pops = np.convolve(pops, np.exp(-np.arange(200) / 28.0), mode="same")
        s = np.clip((rumble + pops * 0.45) * 0.45, -0.9, 0.9)
        return np.stack([s, s * 0.9], axis=1)
    if cue == "gentle_rain":
        wl = rng.standard_normal(n)
        wr = rng.standard_normal(n)
        k = np.ones(14) / 14.0
        sl = np.convolve(wl, k, mode="same") * 0.45
        sr = np.convolve(wr, k, mode="same") * 0.45
        fade = np.minimum(1.0, t / 0.6) * np.minimum(1.0, (dur - t) / 0.8)
        return np.stack([sl * fade, sr * fade], axis=1)
    if cue in ("veena_pluck", "bow_twang_soft"):
        f0 = 146.83 if cue == "bow_twang_soft" else 293.66
        bend = f0 * (1.0 + 0.08 * np.exp(-t * 14.0))
        ph = np.cumsum(2 * math.pi * bend / SR)
        env = np.exp(-t * (2.6 if cue == "bow_twang_soft" else 2.0))
        s = (np.sin(ph) + 0.35 * np.sin(2 * ph) * np.exp(-t * 3.0) + 0.18 * np.sin(3 * ph) * np.exp(-t * 5.0)) * env * 0.55
        return np.stack([s, s * 0.92], axis=1)
    if cue in ("veena_strum", "harp_shimmer", "upbeat_strum"):
        out = np.zeros((n, 2), dtype=np.float64)
        notes = [293.66, 369.99, 440.0, 523.25, 587.33, 739.99] if cue != "harp_shimmer" else [523.25, 659.25, 783.99, 1046.5, 1318.5]
        for idx, f in enumerate(notes):
            i0 = int(idx * 0.09 * SR)
            if i0 >= n:
                break
            lt = np.arange(n - i0, dtype=np.float64) / SR
            env = np.exp(-lt * 2.4) * np.minimum(1.0, lt / 0.008)
            s = (np.sin(2 * math.pi * f * lt) + 0.25 * np.sin(4 * math.pi * f * lt)) * env * 0.25
            pan = -0.45 + 0.9 * (idx / max(1, len(notes) - 1))
            out[i0:, 0] += s * math.sqrt(0.5 * (1.0 - pan))
            out[i0:, 1] += s * math.sqrt(0.5 * (1.0 + pan))
        return out
    if cue == "royal_horn_soft":
        env = np.sin(np.minimum(1.0, t / 0.35) * math.pi * 0.5) * np.exp(-np.maximum(0.0, t - 0.8) * 1.4)
        s = (0.5 * np.sin(2 * math.pi * 196.0 * t) + 0.28 * np.sin(2 * math.pi * 392.0 * t) + 0.14 * np.sin(2 * math.pi * 588.0 * t)) * env * 0.45
        return np.stack([s, s * 0.95], axis=1)
    if cue == "horse_gallop":
        out = np.zeros((n, 2), dtype=np.float64)
        pos = 0.0
        step = 0
        while pos < dur - 0.12:
            i0 = int(pos * SR)
            m = min(n - i0, int(0.08 * SR))
            lt = np.arange(m, dtype=np.float64) / SR
            thump = (np.sin(2 * math.pi * (140 + (step % 3) * 28) * lt) * 0.65 + rng.standard_normal(m) * 0.25) * np.exp(-lt * 46.0)
            out[i0 : i0 + m, 0] += thump * 0.48
            out[i0 : i0 + m, 1] += thump * 0.42
            pos += 0.14 if step % 3 != 2 else 0.26
            step += 1
        return out
    if cue == "elephant_soft":
        env = np.sin(np.minimum(1.0, t / 0.18) * math.pi) * np.exp(-t * 1.1)
        f = 220.0 + 180.0 * np.sin(np.minimum(1.0, t / 1.4) * math.pi)
        ph = np.cumsum(2 * math.pi * f / SR)
        s = (np.sin(ph) + 0.35 * np.sin(2 * ph)) * env * 0.38
        return np.stack([s, s * 0.95], axis=1)
    if cue == "playful_boing":
        f = 240.0 + 180.0 * np.sin(2 * math.pi * 6.0 * t) * np.exp(-t * 3.0)
        s = np.sin(np.cumsum(2 * math.pi * f / SR)) * np.exp(-t * 3.2) * 0.45
        return np.stack([s, s], axis=1)
    if cue == "coin_clink":
        return tone_stereo(2640.0, 9.5, 0.35, 0.45)
    if cue in ("mystery_chime", "soft_chime", "chime_sparkle", "cliffhanger_chime"):
        freq = {"mystery_chime": 659.25, "soft_chime": 880.0, "chime_sparkle": 1318.51, "cliffhanger_chime": 392.0}[cue]
        return tone_stereo(freq, 2.2, 0.4, 0.3)
    if cue in ("soft_whoosh", "page_turn", "wind_rush", "dry_wind", "soft_sigh_wind", "breeze_leaves"):
        raw = rng.standard_normal(n)
        smooth = np.convolve(raw, np.ones(28) / 28.0, mode="same")
        env = np.sin(np.linspace(0, 1, n) * math.pi) ** 1.4
        s = smooth * env * 0.55
        return np.stack([s, s * 0.9], axis=1)
    if cue == "forest_birds":
        out = np.zeros((n, 2), dtype=np.float64)
        for bt in np.linspace(0.2, max(0.3, dur - 0.3), max(2, int(dur / 1.4))):
            i0 = int(bt * SR)
            m = min(n - i0, int(0.16 * SR))
            if m <= 8:
                continue
            u = np.linspace(0, 1, m)
            f = 1650.0 + 750.0 * np.sin(u * math.pi)
            s = np.sin(np.cumsum(2 * math.pi * f / SR)) * (np.sin(u * math.pi) ** 1.4) * 0.25
            out[i0 : i0 + m, 0] += s * 0.7
            out[i0 : i0 + m, 1] += s * 0.9
        return out
    if cue == "water_ripple":
        raw = rng.standard_normal(n)
        smooth = np.convolve(raw, np.ones(20) / 20.0, mode="same") * 0.28
        fade = np.sin(np.linspace(0, 1, n) * math.pi) ** 0.8
        return np.stack([smooth * fade, smooth * fade * 0.92], axis=1)
    if cue == "tense_timpani":
        f = 78.0 - 18.0 * np.minimum(1.0, t / 0.8)
        s = np.sin(np.cumsum(2 * math.pi * f / SR)) * np.exp(-t * 1.4) * 0.6
        return np.stack([s, s], axis=1)
    if cue == "festive_drums_soft":
        out = np.zeros((n, 2), dtype=np.float64)
        for step, bt in enumerate(np.arange(0.05, max(0.2, dur - 0.12), 0.34)):
            i0 = int(bt * SR)
            m = min(n - i0, int(0.18 * SR))
            if m <= 8:
                continue
            lt = np.arange(m, dtype=np.float64) / SR
            f = 135.0 if step % 2 == 0 else 225.0
            hit = np.sin(2 * math.pi * (f * np.exp(-lt * 8.0)) * lt) * np.exp(-lt * 22.0) * 0.42
            out[i0 : i0 + m, 0] += hit * (0.95 if step % 2 == 0 else 0.72)
            out[i0 : i0 + m, 1] += hit * (0.72 if step % 2 == 0 else 0.95)
        return out
    if cue == "playful_flute":
        out = np.zeros((n, 2), dtype=np.float64)
        notes = [523.25, 587.33, 659.25, 783.99, 659.25]
        for idx, f in enumerate(notes):
            i0 = int(idx * 0.24 * SR)
            m = min(n - i0, int(0.32 * SR))
            if m <= 8:
                continue
            lt = np.arange(m, dtype=np.float64) / SR
            env = np.sin(np.minimum(1.0, lt / 0.04) * math.pi * 0.5) * np.exp(-lt * 5.2)
            vib = 1.0 + 0.006 * np.sin(2 * math.pi * 5.5 * lt)
            s = (np.sin(2 * math.pi * f * vib * lt) + 0.16 * np.sin(4 * math.pi * f * lt)) * env * 0.28
            out[i0 : i0 + m, 0] += s * 0.85
            out[i0 : i0 + m, 1] += s * 0.95
        return out
    return np.zeros((n, 2), dtype=np.float64)


def _find_music_stem(mood: str) -> Path | None:
    for cand in MOOD_ALIASES.get(mood, [mood]):
        for ext in (".wav", ".mp3", ".ogg", ".m4a"):
            p = SHARED_MUSIC / f"{cand}{ext}"
            if p.is_file():
                return p
    return None


def _find_sfx_stem(cue: str) -> Path | None:
    for cand in SFX_ALIASES.get(cue, [cue]):
        for ext in (".wav", ".mp3", ".ogg", ".m4a"):
            p = SHARED_SFX / f"{cand}{ext}"
            if p.is_file():
                return p
    return None


def _parse_srt(path: Path) -> list[tuple[float, float, str]]:
    text = path.read_text(encoding="utf-8", errors="ignore")
    blocks = re.split(r"\r?\n\r?\n", text.strip())
    out = []
    ts_re = re.compile(r"(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)")
    for b in blocks:
        lines = b.splitlines()
        if len(lines) < 2:
            continue
        m = ts_re.search(lines[1] if ts_re.search(lines[1]) else lines[0])
        if not m:
            continue
        vals = [int(g) for g in m.groups()]
        t0 = vals[0] * 3600 + vals[1] * 60 + vals[2] + vals[3] / 1000.0
        t1 = vals[4] * 3600 + vals[5] * 60 + vals[6] + vals[7] / 1000.0
        txt = " ".join(lines[2:]).strip()
        out.append((t0, t1, txt))
    return out


def align_beats_to_narration(rows: list[dict], total_sec: float, narration_wav: Path | None, episode_dir: Path) -> list[dict]:
    """Compute exact beat boundaries from marks/SRT, silence valleys, or estimated CSV ratios."""
    synced = [dict(r) for r in rows]
    est_durs = [max(0.5, float(r["duration_sec"])) for r in rows]
    est_total = sum(est_durs)

    marks_json = episode_dir / "assets/audio/beat_timings.json"
    marks_srt = episode_dir / "assets/audio/narration.srt"
    if marks_json.is_file():
        data = json.loads(marks_json.read_text(encoding="utf-8"))
        for r in synced:
            if r["beat_id"] in data:
                t0, t1 = float(data[r["beat_id"]][0]), float(data[r["beat_id"]][1])
                r["start_sec"] = f"{t0:.2f}"
                r["end_sec"] = f"{t1:.2f}"
                r["duration_sec"] = f"{max(0.2, t1 - t0):.2f}"
        return synced
    if marks_srt.is_file():
        cues = _parse_srt(marks_srt)
        if len(cues) == len(synced):
            for r, (t0, t1, _txt) in zip(synced, cues):
                r["start_sec"] = f"{t0:.2f}"
                r["end_sec"] = f"{t1:.2f}"
                r["duration_sec"] = f"{max(0.2, t1 - t0):.2f}"
            return synced

    # Automatic monotonic pause-weighted DP snapping when narration.wav exists
    cut_points = [0.0]
    pause_lengths: list[float] = []
    if narration_wav is not None and narration_wav.is_file() and total_sec > 2.0:
        sig = load_audio_stereo(narration_wav)
        mono = np.mean(sig, axis=1)
        hop = 0.05
        win = int(hop * SR)
        frames = max(1, len(mono) // win)
        rms = np.sqrt(np.mean(mono[: frames * win].reshape(frames, win) ** 2, axis=1))
        wdb = 20.0 * np.log10(np.maximum(rms, 1e-9))

        # Collect distinct pause midpoints (>= 0.18s below -35 dBFS)
        cands: list[tuple[float, float]] = []
        idx_f = 0
        while idx_f < frames:
            if wdb[idx_f] < -35.0:
                j = idx_f
                while j < frames and wdb[j] < -35.0:
                    j += 1
                pdur = (j - idx_f) * hop
                if pdur >= 0.18:
                    cands.append(((idx_f + j) * 0.5 * hop, pdur))
                idx_f = j
            else:
                idx_f += 1

        # Pick best monotonic boundary per beat transition favoring long pauses near scaled estimate
        acc = 0.0
        for d in est_durs[:-1]:
            acc += d
            target_s = (acc / est_total) * total_sec
            lo_t = cut_points[-1] + 1.5
            hi_t = min(total_sec - 1.5, target_s + 3.2)
            window_cands = [(pt, pd) for pt, pd in cands if lo_t <= pt <= hi_t and abs(pt - target_s) <= 3.2]
            if window_cands:
                best_pt, best_pd = max(window_cands, key=lambda x: min(x[1], 2.0) - 0.18 * abs(x[0] - target_s))
                cut_points.append(best_pt)
                pause_lengths.append(best_pd)
            else:
                lo_i = max(int(lo_t / hop), int((target_s - 1.5) / hop))
                hi_i = min(frames - 1, int(hi_t / hop))
                if hi_i > lo_i:
                    vi = lo_i + int(np.argmin(rms[lo_i:hi_i]))
                    cut_points.append(vi * hop)
                else:
                    cut_points.append(max(lo_t, min(total_sec - 0.5, target_s)))
                pause_lengths.append(0.0)
        cut_points.append(total_sec)
        pause_lengths.append(0.0)
    else:
        acc = 0.0
        for d in est_durs:
            acc += d
            cut_points.append(acc)
            pause_lengths.append(0.0)

    for i, r in enumerate(synced):
        t0, t1 = cut_points[i], cut_points[i + 1]
        r["start_sec"] = f"{t0:.2f}"
        r["end_sec"] = f"{t1:.2f}"
        r["duration_sec"] = f"{max(0.2, t1 - t0):.2f}"
        r["_pause_sec"] = pause_lengths[i] if i < len(pause_lengths) else 0.0
    return synced


def write_synced_csv_and_srt(synced_rows: list[dict], episode: dict, out_dir: Path) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    csv_out = out_dir / "timeline_synced.csv"
    fieldnames = [k for k in synced_rows[0].keys() if not k.startswith("_")]
    with csv_out.open("w", encoding="utf-8", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=fieldnames)
        w.writeheader()
        w.writerows([{k: r[k] for k in fieldnames} for r in synced_rows])

    cues_by_id = {b["beat_id"]: b.get("spoken_cue", "") for b in episode.get("beats", [])}
    report_lines = [
        f"# Beat Alignment Audit — {episode.get('episode_id', 'episode')}",
        "beat_id | start -> end | dur | pause_s | cue",
    ]
    for r in synced_rows:
        bid = r["beat_id"]
        ps = float(r.get("_pause_sec", 0.0))
        cue_head = cues_by_id.get(bid, "")[:52]
        report_lines.append(f"{bid} | {float(r['start_sec']):6.2f} -> {float(r['end_sec']):6.2f} | {float(r['duration_sec']):5.2f}s | {ps:4.2f}s | {cue_head}")
    (out_dir / "alignment_report.txt").write_text("\n".join(report_lines) + "\n", encoding="utf-8")

    def fmt_ts(sec: float) -> str:
        ms = int(round(sec * 1000))
        h, ms = divmod(ms, 3600000)
        m, ms = divmod(ms, 60000)
        s, ms = divmod(ms, 1000)
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

    srt_out = out_dir / "captions_te.srt"
    lines = []
    for idx, r in enumerate(synced_rows, start=1):
        lines.append(str(idx))
        lines.append(f"{fmt_ts(float(r['start_sec']))} --> {fmt_ts(float(r['end_sec']))}")
        lines.append(cues_by_id.get(r["beat_id"], r["beat_id"]))
        lines.append("")
    srt_out.write_text("\n".join(lines), encoding="utf-8")
    return csv_out, srt_out


def _find_quietest_splice_sample(sig: np.ndarray, nominal_sample: int, search_sec: float = 0.65) -> int:
    """Snap a silence-insertion splice point to the quietest 100ms window near nominal_sample."""
    n = len(sig)
    win = int(0.10 * SR)
    if n <= win * 2:
        return max(0, min(n, nominal_sample))
    radius = int(search_sec * SR)
    lo = max(0, nominal_sample - radius)
    hi = min(n - win, nominal_sample + radius)
    if hi <= lo:
        return max(0, min(n, nominal_sample))
    mono = np.mean(sig[lo : hi + win], axis=1)
    step = int(0.02 * SR)
    best_i = nominal_sample
    best_e = float("inf")
    for off in range(0, len(mono) - win + 1, step):
        e = float(np.mean(mono[off : off + win] ** 2))
        if e < best_e:
            best_e = e
            best_i = lo + off + win // 2
    return max(0, min(n, best_i))


def _normalize_rms_stereo(sig: np.ndarray, target_dbfs: float = -18.0, peak_ceil: float = 0.92) -> np.ndarray:
    """Gently normalize stereo stem RMS to target_dbfs without clipping."""
    rms = float(np.sqrt(np.mean(sig ** 2)))
    if rms < 1e-6:
        return sig
    gain = (10.0 ** (target_dbfs / 20.0)) / rms
    peak = float(np.max(np.abs(sig)))
    if peak * gain > peak_ceil:
        gain = peak_ceil / max(peak, 1e-9)
    return sig * gain


def _carve_music_eq(in_wav: Path, out_wav: Path) -> None:
    """Carve a warm pocket around speech frequencies so underscore stays gentle and unobtrusive."""
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error", "-i", str(in_wav),
            "-af", "highpass=f=90,lowpass=f=7600,equalizer=f=2200:t=q:w=1.2:g=-3.5",
            "-ar", str(SR), "-ac", "2", "-c:a", "pcm_s16le", str(out_wav),
        ],
        check=True,
    )


def _moving_avg(arr: np.ndarray, win: int) -> np.ndarray:
    if win <= 1 or len(arr) == 0:
        return arr
    pad = win // 2
    padded = np.pad(arr, (pad, win - 1 - pad), mode="edge")
    cs = np.cumsum(np.concatenate(([0.0], padded)))
    return (cs[win:] - cs[:-win]) / float(win)


def build_dynamic_music_envelope(
    voice_sig: np.ndarray,
    card_windows: list[tuple[float, float]],
    total_samples: int,
    *,
    speech_gain_db: float = -18.0,
    pause_gain_db: float = -4.5,
    card_gain_db: float = -1.5,
    has_voice: bool = True,
) -> np.ndarray:
    """Compute a smooth per-sample music gain envelope (linear) driven by narration activity.

    On a -18 dBFS RMS-normalized music bed:
      - Under active speech: ~-36 dBFS (minimal, ~20+ dB below narration)
      - In natural pauses:   ~-22.5 to -27 dBFS (+8 to +13 dB dynamic lift)
      - In card/outro gaps:  ~-19.5 dBFS (+16 dB rich swell, faded out at episode end)
    Includes ~80ms lookahead ducking so speech onset is never masked.
    """
    hop_s = 0.02
    hop = int(hop_s * SR)
    n_frames = max(1, int(math.ceil(total_samples / hop)))
    if not has_voice:
        # Silent dry-run: keep music gently raised throughout with card swells
        frame_db = np.full(n_frames, pause_gain_db, dtype=np.float64)
        for t0, t1 in card_windows:
            i0 = max(0, int(t0 / hop_s))
            i1 = min(n_frames, int(math.ceil(t1 / hop_s)))
            frame_db[i0:i1] = card_gain_db
        frame_db = _moving_avg(frame_db, 17)
        t_f = np.arange(n_frames) * hop
        return np.interp(np.arange(total_samples), t_f, 10.0 ** (frame_db / 20.0))

    mono = np.mean(voice_sig[:total_samples], axis=1)
    if len(mono) < n_frames * hop:
        mono = np.pad(mono, (0, n_frames * hop - len(mono)))
    frames = mono.reshape(n_frames, hop)
    rms = np.sqrt(np.mean(frames ** 2, axis=1))
    vdb = 20.0 * np.log10(np.maximum(rms, 1e-9))

    # Speech presence mask: active if frame > -36 dBFS, bridged cleanly across brief inter-syllable dips
    active = (vdb > -36.0).astype(np.float64)
    look_f = 4   # 80ms lookahead ducking
    hold_f = 4   # 80ms hangover
    speech_mask = np.zeros(n_frames, dtype=np.float64)
    for k in range(n_frames):
        lo = max(0, k - hold_f)
        hi = min(n_frames, k + look_f + 1)
        if np.any(active[lo:hi] > 0.5):
            speech_mask[k] = 1.0

    # Mark voice-free card windows (branding card, end screen) explicitly
    in_card = np.zeros(n_frames, dtype=bool)
    for t0, t1 in card_windows:
        i0 = max(0, int(math.floor(t0 / hop_s)))
        i1 = min(n_frames, int(math.ceil(t1 / hop_s)))
        in_card[i0:i1] = True

    # Smooth asymmetric gain trajectory in dB (fast duck down, graceful swell up)
    target_db = np.where(in_card, card_gain_db, np.where(speech_mask > 0.5, speech_gain_db, pause_gain_db))

    # Gentle organic musical breathing (±1.2 dB slow phrase wave) during speech so low score feels alive
    t_sec = np.arange(n_frames, dtype=np.float64) * hop_s
    breathe = 1.2 * np.sin(2.0 * math.pi * t_sec / 28.0) * speech_mask
    target_db = target_db + breathe

    env_db = np.empty(n_frames, dtype=np.float64)
    env_db[0] = target_db[0]
    attack_coeff = math.exp(-hop_s / 0.055)  # crisp smooth duck (~55ms tau)
    release_coeff = math.exp(-hop_s / 0.19)  # responsive graceful swell (~190ms tau)
    for k in range(1, n_frames):
        c = attack_coeff if target_db[k] < env_db[k - 1] else release_coeff
        env_db[k] = c * env_db[k - 1] + (1.0 - c) * target_db[k]

    # Mild symmetric polish to eliminate micro-corners
    env_db = _moving_avg(env_db, 5)
    t_f = np.arange(n_frames, dtype=np.float64) * hop
    env_lin = np.interp(np.arange(total_samples, dtype=np.float64), t_f, 10.0 ** (env_db / 20.0))
    return env_lin


def _db_rms(sig: np.ndarray) -> float:
    if len(sig) == 0:
        return -120.0
    rms = float(np.sqrt(np.mean(sig ** 2)))
    return float(20.0 * math.log10(max(rms, 1e-9)))


def build_episode_audio(episode_dir: Path, out_dir: Path, *, mode: str = "auto") -> dict:
    """Compile Tier 1 narration + dynamically ducked Tier 2 music bed + Tier 3 SFX into mastered 48 kHz WAV."""
    episode = json.loads((episode_dir / "episode.json").read_text(encoding="utf-8"))
    rows = load_csv_rows(episode_dir / "timeline.csv")
    outro_cfg = episode.get("outro_card", {})
    outro_sec = float(outro_cfg.get("duration_sec", 0.0)) if outro_cfg.get("enabled") else 0.0
    mid_cards_cfg = [c for c in episode.get("mid_cards", []) if c.get("enabled", True) and float(c.get("duration_sec", 0.0)) > 0]
    user_wav = episode_dir / episode.get("narration", {}).get("source_wav", "assets/audio/narration.wav")

    out_dir.mkdir(parents=True, exist_ok=True)
    use_mode = mode
    if use_mode == "auto":
        use_mode = "user" if user_wav.is_file() else "silent"

    if use_mode == "user" and user_wav.is_file():
        voice_sig = load_audio_stereo(user_wav)
        speech_sec = len(voice_sig) / SR
        synced = align_beats_to_narration(rows, speech_sec, user_wav, episode_dir)
    else:
        speech_sec = sum(float(r["duration_sec"]) for r in rows)
        voice_sig = np.zeros((int(math.ceil(speech_sec * SR)), 2), dtype=np.float64)
        synced = align_beats_to_narration(rows, speech_sec, None, episode_dir)

    # Insert silence slots for any enabled mid-cards (e.g. post-hook YouTube branding card)
    inserted_cards: list[dict] = []
    cards_by_after: dict[str, list[dict]] = {}
    for c in mid_cards_cfg:
        cards_by_after.setdefault(c["after_beat"], []).append(c)

    tier1_parts: list[np.ndarray] = []
    src_cursor = 0
    card_shift_sec = 0.0
    just_after_card = False
    fade_n = int(0.025 * SR)
    for r in synced:
        bid = r["beat_id"]
        orig_start_s = float(r["start_sec"])
        orig_end_s = float(r["end_sec"])
        mapped_start = inserted_cards[-1]["end_sec"] if just_after_card else (orig_start_s + card_shift_sec)
        just_after_card = False
        r["start_sec"] = f"{mapped_start:.2f}"
        if bid in cards_by_after:
            raw_split = int(round(orig_end_s * SR))
            split_idx = _find_quietest_splice_sample(voice_sig, raw_split) if use_mode != "silent" else min(len(voice_sig), raw_split)
            chunk = voice_sig[src_cursor:split_idx].copy()
            if len(chunk) > fade_n:
                chunk[-fade_n:] *= np.linspace(1.0, 0.0, fade_n)[:, None]
            tier1_parts.append(chunk)
            split_sec = split_idx / SR
            mapped_end = split_sec + card_shift_sec
            r["end_sec"] = f"{mapped_end:.2f}"
            r["duration_sec"] = f"{max(0.2, mapped_end - mapped_start):.2f}"
            src_cursor = split_idx
            card_cursor = mapped_end
            for c in cards_by_after[bid]:
                cdur = float(c["duration_sec"])
                tier1_parts.append(np.zeros((int(round(cdur * SR)), 2), dtype=np.float64))
                inserted_cards.append({
                    "card_id": c["card_id"],
                    "after_beat": bid,
                    "start_sec": round(card_cursor, 3),
                    "end_sec": round(card_cursor + cdur, 3),
                    "duration_sec": round(cdur, 3),
                    "sfx_cue": c.get("sfx_cue", "none"),
                    "music_mood": c.get("music_mood", r["music_mood"]),
                })
                card_cursor += cdur
                card_shift_sec += cdur
            just_after_card = True
        else:
            mapped_end = orig_end_s + card_shift_sec
            r["end_sec"] = f"{mapped_end:.2f}"
            r["duration_sec"] = f"{max(0.2, mapped_end - mapped_start):.2f}"

    # Append remaining narration after the last mid-card + outro silence
    tail_chunk = voice_sig[src_cursor:].copy()
    if inserted_cards and len(tail_chunk) > fade_n:
        tail_chunk[:fade_n] *= np.linspace(0.0, 1.0, fade_n)[:, None]
    tier1_parts.append(tail_chunk)
    if outro_sec > 0:
        tier1_parts.append(np.zeros((int(round(outro_sec * SR)), 2), dtype=np.float64))

    tier1 = np.concatenate(tier1_parts, axis=0) if tier1_parts else np.zeros((1, 2), dtype=np.float64)
    total_samples = len(tier1)
    total_sec = total_samples / SR
    # Keep final beat end_sec aligned cleanly with speech+mid_cards (excluding outro)
    if synced:
        final_end = max(0.2, total_sec - outro_sec)
        synced[-1]["end_sec"] = f"{final_end:.2f}"
        synced[-1]["duration_sec"] = f"{max(0.2, final_end - float(synced[-1]['start_sec'])):.2f}"

    # Card windows (voice-free branding card + end screen) for dynamic music swell
    card_windows: list[tuple[float, float]] = [(c["start_sec"], c["end_sec"]) for c in inserted_cards]
    outro_window: tuple[float, float] | None = None
    if outro_sec > 0:
        outro_window = (max(0.0, total_sec - outro_sec), total_sec)
        card_windows.append(outro_window)

    # Tier 2: Music beds across contiguous mood spans (RMS-normalized to -18 dBFS nominal)
    timeline_spans: list[tuple[str, float, float]] = []
    for r in synced:
        timeline_spans.append((r["music_mood"], float(r["start_sec"]), float(r["end_sec"])))
    for c in inserted_cards:
        timeline_spans.append((c.get("music_mood") or "joyful_adventure", c["start_sec"], c["end_sec"]))
    timeline_spans.sort(key=lambda x: x[1])

    spans: list[tuple[str, float, float]] = []
    for m, t0, t1 in timeline_spans:
        if spans and spans[-1][0] == m:
            spans[-1] = (m, spans[-1][1], max(spans[-1][2], t1))
        else:
            spans.append((m, t0, t1))
    if outro_sec > 0 and spans:
        spans[-1] = (spans[-1][0], spans[-1][1], total_sec)

    tier2 = np.zeros((total_samples, 2), dtype=np.float64)
    music_sources: dict[str, str] = {}
    xf_s = 1.0
    for mood, t0, t1 in spans:
        stem_path = _find_music_stem(mood)
        pad_len = max(1, int(math.ceil((t1 - t0 + xf_s) * SR)))
        if stem_path is not None:
            raw_bed = load_audio_stereo(stem_path)
            seg = _tile_crossfade(raw_bed, pad_len, xfade_s=1.2)
            music_sources[mood] = str(stem_path.name)
        else:
            seg = synth_music_bed(mood, pad_len / SR)
            music_sources[mood] = "procedural"
        seg = _normalize_rms_stereo(seg, target_dbfs=-18.0)
        fade = min(len(seg) // 2, int(xf_s * SR))
        if fade > 1:
            seg[:fade] *= np.linspace(0.0, 1.0, fade)[:, None]
            seg[-fade:] *= np.linspace(1.0, 0.0, fade)[:, None]
        i0 = max(0, int(t0 * SR))
        i1 = min(total_samples, i0 + len(seg))
        tier2[i0:i1] += seg[: i1 - i0]

    # Tier 3: Micro-SFX cues (subtle, gently ducked under narration; celebratory chime on cards)
    tier3 = np.zeros((total_samples, 2), dtype=np.float64)
    sfx_cache: dict[str, tuple[np.ndarray, str]] = {}
    sfx_used: dict[str, str] = {}

    def _place_sfx(cue_name: str, t0: float, dur: float, gain: float = 1.0) -> None:
        cue = (cue_name or "none").strip().lower()
        if not cue or cue == "none":
            return
        if cue not in sfx_cache:
            stem_p = _find_sfx_stem(cue)
            if stem_p is not None:
                sfx_cache[cue] = (load_audio_stereo(stem_p), stem_p.name)
            else:
                sfx_cache[cue] = (synth_sfx(cue, dur), "procedural")
        clip, origin = sfx_cache[cue]
        sfx_used[cue] = origin
        max_len = min(int(dur * SR), len(clip))
        i0 = max(0, int(t0 * SR))
        i1 = min(total_samples, i0 + max_len)
        if i1 > i0:
            seg = clip[: i1 - i0].copy() * gain
            fo = min(len(seg) // 2, int(0.18 * SR))
            if fo > 1:
                seg[-fo:] *= np.linspace(1.0, 0.0, fo)[:, None]
            tier3[i0:i1] += seg

    for r in synced:
        _place_sfx(r.get("sfx_cue") or "none", float(r["start_sec"]), float(r["duration_sec"]), gain=0.14)
    for c in inserted_cards:
        # Subtle welcoming sparkle chime at branding card start (and gentle pop at ~2.2s subscribe moment)
        _place_sfx(c.get("sfx_cue") or "chime_sparkle", c["start_sec"] + 0.15, 2.2, gain=0.22)
        _place_sfx("soft_chime", c["start_sec"] + 2.25, 1.5, gain=0.18)

    master_wav = out_dir / "master_audio.wav"
    csv_out, srt_out = write_synced_csv_and_srt(synced, episode, out_dir)
    cards_manifest = out_dir / "inserted_cards.json"
    cards_manifest.write_text(json.dumps(inserted_cards, indent=2), encoding="utf-8")

    with tempfile.TemporaryDirectory() as tmp:
        t2_raw_p = Path(tmp) / "tier2_raw.wav"
        t2_eq_p = Path(tmp) / "tier2_eq.wav"
        pre_p = Path(tmp) / "premix.wav"
        save_wav_i16(t2_raw_p, np.clip(tier2, -0.98, 0.98))
        _carve_music_eq(t2_raw_p, t2_eq_p)
        tier2_eq = _normalize_rms_stereo(load_audio_stereo(t2_eq_p), target_dbfs=-18.0)
        if len(tier2_eq) < total_samples:
            tier2_eq = np.pad(tier2_eq, ((0, total_samples - len(tier2_eq)), (0, 0)))
        else:
            tier2_eq = tier2_eq[:total_samples]

        # Apply smooth dynamic envelope: minimal under speech, lifts dynamically in pauses & card windows
        music_env = build_dynamic_music_envelope(
            tier1,
            card_windows,
            total_samples,
            speech_gain_db=-18.0,
            pause_gain_db=-4.5,
            card_gain_db=-1.5,
            has_voice=(use_mode != "silent"),
        )
        tier2_ducked = tier2_eq * music_env[:, None]

        # Gentle outro fade-out on music bed over the final 2.0s of the end screen
        if outro_sec > 0.5:
            fo = min(total_samples, int(min(2.2, outro_sec) * SR))
            tier2_ducked[-fo:] *= (np.linspace(1.0, 0.0, fo) ** 1.3)[:, None]
        # Gentle intro fade-in (0.35s)
        fi = min(total_samples, int(0.35 * SR))
        if fi > 1:
            tier2_ducked[:fi] *= np.linspace(0.0, 1.0, fi)[:, None]

        premix = tier2_ducked + tier3 if use_mode == "silent" else (tier1 + tier2_ducked + tier3)
        premix = np.clip(premix, -0.95, 0.95)
        save_wav_i16(pre_p, premix)

        # Target -2.0 dBTP ceiling so encoded AAC stays strictly <= -1.0 dBTP.
        p1_stats, final_stats = run_two_pass_loudnorm(pre_p, master_wav, target_i=-14.0, target_tp=-2.0)

    # Compute objective stem-level dynamic-ducking metrics (adjusted by linear loudnorm gain)
    ln_gain_db = float(final_stats.get("input_i", -14.0)) - float(p1_stats.get("input_i", -14.0))
    hop = int(0.05 * SR)
    n_f = total_samples // hop
    v_mono = np.mean(tier1[: n_f * hop], axis=1).reshape(n_f, hop)
    m_mono = np.mean(tier2_ducked[: n_f * hop], axis=1).reshape(n_f, hop)
    v_db = 20.0 * np.log10(np.maximum(np.sqrt(np.mean(v_mono ** 2, axis=1)), 1e-9))
    t_mid = (np.arange(n_f) + 0.5) * 0.05
    in_card_mask = np.zeros(n_f, dtype=bool)
    for t0, t1 in card_windows:
        in_card_mask |= (t_mid >= t0 + 0.25) & (t_mid <= t1 - 0.25)
    speech_mask_m = (v_db > -30.0) & (~in_card_mask)
    pause_mask_m = (v_db < -48.0) & (~in_card_mask)

    def _masked_rms_db(arr2d: np.ndarray, mask: np.ndarray) -> float:
        if not np.any(mask):
            return -120.0
        vals = arr2d[mask]
        return float(20.0 * math.log10(max(math.sqrt(float(np.mean(vals ** 2))), 1e-9)))

    narr_active_db = _masked_rms_db(v_mono, speech_mask_m) + ln_gain_db
    music_speech_db = _masked_rms_db(m_mono, speech_mask_m) + ln_gain_db
    music_pause_db = _masked_rms_db(m_mono, pause_mask_m) + ln_gain_db
    branding_db = (
        _db_rms(tier2_ducked[int((inserted_cards[0]["start_sec"] + 0.5) * SR) : int((inserted_cards[0]["end_sec"] - 0.5) * SR)]) + ln_gain_db
        if inserted_cards else -120.0
    )
    end_screen_db = (
        _db_rms(tier2_ducked[int((outro_window[0] + 0.5) * SR) : int((outro_window[1] - 2.2) * SR)]) + ln_gain_db
        if (outro_window and outro_window[1] - outro_window[0] > 3.0) else -120.0
    )
    mix_metrics = {
        "loudnorm_gain_db": round(ln_gain_db, 2),
        "narration_active_rms_dbfs": round(narr_active_db, 2),
        "music_under_speech_rms_dbfs": round(music_speech_db, 2),
        "music_in_pauses_rms_dbfs": round(music_pause_db, 2),
        "music_branding_card_rms_dbfs": round(branding_db, 2),
        "music_end_screen_rms_dbfs": round(end_screen_db, 2),
        "speech_to_music_margin_db": round(narr_active_db - music_speech_db, 2) if use_mode != "silent" else None,
        "pause_dynamic_lift_db": round(music_pause_db - music_speech_db, 2),
        "branding_card_lift_db": round(branding_db - music_speech_db, 2) if inserted_cards else None,
        "end_screen_lift_db": round(end_screen_db - music_speech_db, 2) if outro_window else None,
        "active_speech_frames": int(np.sum(speech_mask_m)),
        "pause_frames": int(np.sum(pause_mask_m)),
    }
    metrics_path = out_dir / "audio_mix_metrics.json"
    metrics_path.write_text(json.dumps(mix_metrics, indent=2), encoding="utf-8")

    return {
        "mode": use_mode,
        "duration_sec": round(total_sec, 3),
        "speech_sec": round(speech_sec, 3),
        "outro_sec": outro_sec,
        "inserted_cards": inserted_cards,
        "master_wav": str(master_wav),
        "timeline_synced_csv": str(csv_out),
        "captions_srt": str(srt_out),
        "audio_mix_metrics": str(metrics_path),
        "mix_metrics": mix_metrics,
        "loudness_lufs": float(final_stats.get("input_i", -14.0)),
        "true_peak_dbtp": float(final_stats.get("input_tp", -2.0)),
        "music_sources": music_sources,
        "sfx_sources": sfx_used,
    }
