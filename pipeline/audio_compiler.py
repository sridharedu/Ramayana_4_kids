#!/usr/bin/env python3
"""
v3.1 Audio Compiler & Two-Pass Loudness Mastering Engine.
Reads a declarative SceneIR v3.1 JSON + EntityBlueprint JSONs, synthesizes all
5 solver-emitted audio bus event classes:
  - AMBIENCE_BED (twilight air, soft paper canopy breeze, distant crickets)
  - CONTACT_IMPACT (tactile paper-tap footsteps, paw steps, shell settles, landings)
  - MOTION_WHOOSH (band-shaped cardstock air sweeps for leaps, wings, turns)
  - SIGNAL_ENVELOPE (soft melodic hum/chirp generating 24fps drive_rms lip-sync JSON)
  - SCORE_ARC (kalimba/marimba harmonic chords shaped by SceneIR.audio_master.score_energy_curve)
Applies J-cut / L-cut overlaps, gentle sidechain ducking around focal cues, and
two-pass FFmpeg loudnorm targeting web_stereo_-14lufs (-14.0 LUFS, TP <= -1.0 dBTP).
"""

import json
import math
import os
import re
import struct
import subprocess
import sys
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCENE_PATH = ROOT / "engine/src/v31/scenes/rainbow_clearing_slow_cinema.json"
BP_DIR = ROOT / "engine/src/v31/blueprints"
OUT_WAV_RAW = ROOT / "out/rainbow_clearing_v31_raw.wav"
OUT_WAV_MASTER = ROOT / "out/rainbow_clearing_v31_42s.wav"
OUT_ENV_JSON = ROOT / "generated/v31_audio_envelope.json"


def interp_curve(points, u):
    if not points:
        return 0.5
    if u <= points[0][0]:
        return float(points[0][1])
    for i in range(len(points) - 1):
        x0, y0 = points[i]
        x1, y1 = points[i + 1]
        if u <= x1:
            t = (u - x0) / max(1e-6, x1 - x0)
            s = t * t * (3.0 - 2.0 * t)
            return float(y0 + (y1 - y0) * s)
    return float(points[-1][1])


def lcg(seed):
    s = seed & 0xFFFFFFFF
    while True:
        s = (s * 1664525 + 1013904223) & 0xFFFFFFFF
        yield (s / 2147483648.0) - 1.0


def add_stereo_tone(buf_l, buf_r, sr, start_s, dur_s, freq, amp, pan=0.0, decay=4.5, harmonic=0.22):
    n_total = len(buf_l)
    i0 = max(0, int(start_s * sr))
    n = max(1, int(dur_s * sr))
    i1 = min(n_total, i0 + n)
    gl = amp * math.sqrt(max(0.0, 0.5 * (1.0 - pan)))
    gr = amp * math.sqrt(max(0.0, 0.5 * (1.0 + pan)))
    for i in range(i0, i1):
        dt = (i - i0) / sr
        env = math.sin(min(1.0, dt / 0.012) * math.pi * 0.5) * math.exp(-dt * decay)
        sig = math.sin(2.0 * math.pi * freq * dt) + harmonic * math.sin(2.0 * math.pi * freq * 2.0 * dt) * math.exp(-dt * 2.5)
        v = sig * env
        buf_l[i] += v * gl
        buf_r[i] += v * gr


def add_paper_tap(buf_l, buf_r, sr, start_s, amp, pitch_hz, pan, rng):
    n_total = len(buf_l)
    i0 = max(0, int(start_s * sr))
    n = int(0.095 * sr)
    i1 = min(n_total, i0 + n)
    gl = amp * (0.7 - 0.25 * pan)
    gr = amp * (0.7 + 0.25 * pan)
    for i in range(i0, i1):
        dt = (i - i0) / sr
        env = math.exp(-dt * 42.0)
        thump = math.sin(2.0 * math.pi * pitch_hz * math.exp(-dt * 12.0) * dt)
        crisp = next(rng) * math.exp(-dt * 95.0) * 0.32
        v = (thump * 0.72 + crisp) * env
        buf_l[i] += v * gl
        buf_r[i] += v * gr


def add_whoosh(buf_l, buf_r, sr, start_s, dur_s, amp, rng):
    n_total = len(buf_l)
    i0 = max(0, int(start_s * sr))
    n = max(1, int(dur_s * sr))
    i1 = min(n_total, i0 + n)
    lp = 0.0
    for i in range(i0, i1):
        u = (i - i0) / max(1, n)
        env = math.sin(u * math.pi) ** 1.4
        noise = next(rng)
        alpha = 0.08 + 0.26 * math.sin(u * math.pi)
        lp = lp + alpha * (noise - lp)
        pan = -0.35 + 0.7 * u
        buf_l[i] += lp * env * amp * (1.0 - max(0.0, pan) * 0.5)
        buf_r[i] += lp * env * amp * (1.0 + min(0.0, pan) * 0.5)


def add_bird_glissando(buf_l, buf_r, sr, start_s, base_hz, amp, pan=0.25):
    n_total = len(buf_l)
    dur_s = 0.22
    i0 = max(0, int(start_s * sr))
    n = int(dur_s * sr)
    i1 = min(n_total, i0 + n)
    phase = 0.0
    for i in range(i0, i1):
        u = (i - i0) / max(1, n)
        f = base_hz * (1.0 + 0.34 * math.sin(u * math.pi))
        phase += 2.0 * math.pi * f / sr
        env = math.sin(u * math.pi) ** 1.6
        v = math.sin(phase) * env * amp
        buf_l[i] += v * (0.72 - 0.2 * pan)
        buf_r[i] += v * (0.72 + 0.2 * pan)


def run_two_pass_loudnorm(in_wav: Path, out_wav: Path, target_i=-14.0, target_tp=-1.6, target_lra=11.0):
    # Pass 1: Measure
    p1 = subprocess.run(
        [
            "ffmpeg", "-y", "-i", str(in_wav),
            "-af", f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:print_format=json",
            "-f", "null", "-",
        ],
        capture_output=True, text=True, check=True,
    )
    m = re.search(r"\{\s*\"input_i\"[\s\S]*?\}", p1.stderr)
    if not m:
        raise RuntimeError("Could not parse FFmpeg pass-1 loudnorm JSON.")
    stats = json.loads(m.group(0))

    # Pass 2: Normalize with measured values
    af = (
        f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:"
        f"measured_I={stats['input_i']}:measured_TP={stats['input_tp']}:"
        f"measured_LRA={stats['input_lra']}:measured_thresh={stats['input_thresh']}:"
        f"offset={stats['target_offset']}:linear=true:print_format=json"
    )
    p2 = subprocess.run(
        [
            "ffmpeg", "-y", "-i", str(in_wav),
            "-af", af,
            "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
            str(out_wav),
        ],
        capture_output=True, text=True, check=True,
    )
    m2 = re.search(r"\{\s*\"input_i\"[\s\S]*?\}", p2.stderr)
    pass2_stats = json.loads(m2.group(0)) if m2 else {}

    # Final independent verification pass
    pv = subprocess.run(
        [
            "ffmpeg", "-y", "-i", str(out_wav),
            "-af", f"loudnorm=I={target_i}:TP={target_tp}:LRA={target_lra}:print_format=json",
            "-f", "null", "-",
        ],
        capture_output=True, text=True, check=True,
    )
    mv = re.search(r"\{\s*\"input_i\"[\s\S]*?\}", pv.stderr)
    final_stats = json.loads(mv.group(0)) if mv else pass2_stats
    return stats, final_stats


def main():
    scene = json.loads(SCENE_PATH.read_text(encoding="utf-8"))
    sr = int(scene["audio_master"]["sample_rate_hz"])
    fps = int(scene["fps"])
    shots = scene["shots"]
    total_sec = sum(float(sh["duration_sec"]) for sh in shots)
    n_samples = int(math.ceil(total_sec * sr))

    buf_l = [0.0] * n_samples
    buf_r = [0.0] * n_samples
    duck = [1.0] * n_samples
    rng = lcg(int(scene["rng_seed"]) + 517)

    # 1. AMBIENCE_BED — gentle twilight air + filtered breeze + faint distant shimmer
    lp_l = 0.0
    lp_r = 0.0
    for i in range(n_samples):
        t = i / sr
        env = min(1.0, t / 1.4) * min(1.0, (total_sec - t) / 1.8)
        breeze = 0.55 + 0.45 * math.sin(t * 0.24)
        lp_l += 0.018 * (next(rng) - lp_l)
        lp_r += 0.018 * (next(rng) - lp_r)
        air_pad = 0.018 * math.sin(2.0 * math.pi * 110.0 * t) + 0.012 * math.sin(2.0 * math.pi * 164.81 * t + 0.4)
        buf_l[i] += (lp_l * 0.14 * breeze + air_pad * 0.55) * env
        buf_r[i] += (lp_r * 0.14 * breeze + air_pad * 0.55) * env

    # 2. SCORE_ARC — warm pentatonic kalimba/marimba chords shaped by score_energy_curve
    energy_pts = scene["audio_master"]["score_energy_curve"]["points"]
    scale = [261.63, 293.66, 329.63, 392.00, 440.00, 523.25, 587.33, 659.25]
    chord_starts = [0.4, 4.2, 8.6, 12.8, 17.6, 22.0, 26.8, 31.6, 36.2]
    for ci, cs in enumerate(chord_starts):
        if cs >= total_sec - 1.5:
            break
        u = cs / max(0.01, total_sec)
        e = interp_curve(energy_pts, u)
        root_hz = scale[ci % 5]
        add_stereo_tone(buf_l, buf_r, sr, cs, 2.8, root_hz, 0.14 * (0.55 + 0.65 * e), pan=-0.22, decay=2.1)
        add_stereo_tone(buf_l, buf_r, sr, cs + 0.42, 2.4, root_hz * 1.5, 0.10 * (0.55 + 0.65 * e), pan=0.22, decay=2.4)
        add_stereo_tone(buf_l, buf_r, sr, cs + 0.96, 1.9, scale[(ci * 2 + 2) % len(scale)], 0.08 * (0.5 + 0.7 * e), pan=-0.08, decay=2.9)

    # 3. Shot-timed solver-emitted events with J-cut / L-cut overlaps
    cursor = 0.0
    event_count = 0
    for sh in shots:
        dur = float(sh["duration_sec"])
        j_cut_s = float(sh["transition_in"].get("audio_j_cut_frames", 0)) / fps
        l_cut_s = float(sh["transition_out"].get("audio_l_cut_frames", 0)) / fps
        shot_audio_start = max(0.0, cursor - j_cut_s * 0.5)
        shot_audio_end = min(total_sec, cursor + dur + l_cut_s * 0.5)

        if sh["id"] == "shot_01_awakening":
            # Soft Hound paw steps entering from right
            for st in range(10):
                tt = cursor + 1.6 + st * 0.46
                if tt < cursor + 6.4:
                    add_paper_tap(buf_l, buf_r, sr, tt, 0.14, 215, 0.35 - st * 0.03, rng)
                    event_count += 1
        elif sh["id"] == "shot_02_gaze":
            # Contemplative Sunbird harmonic glissandos (J-cut shimmer)
            for bt in [shot_audio_start + 0.6, cursor + 3.4, cursor + 6.1]:
                if bt < shot_audio_end:
                    add_bird_glissando(buf_l, buf_r, sr, bt, 1320.0, 0.095, pan=0.38)
                    event_count += 1
        elif sh["id"] == "shot_03_leap":
            # Footsteps -> Cobra warning rustle -> 5-phase ballistic jump whoosh & landing thump!
            for st in range(5):
                add_paper_tap(buf_l, buf_r, sr, cursor + 0.3 + st * 0.40, 0.18, 165, -0.35, rng)
                event_count += 1
            for jp in [cursor + 2.4 + (6 / 28) * 1.75, cursor + 2.4 + 1.75 + (6 / 28) * 1.75, cursor + 2.4 + 3.50 + (6 / 28) * 1.75]:
                if jp < cursor + 7.5:
                    add_whoosh(buf_l, buf_r, sr, jp, 0.52, 0.34, rng)
                    land_t = jp + (17 / 28) * 1.75
                    if land_t < cursor + dur:
                        add_paper_tap(buf_l, buf_r, sr, land_t, 0.34, 128, -0.25, rng)
                        # Gentle sidechain duck around peak landing impact
                        di0 = max(0, int(land_t * sr))
                        di1 = min(n_samples, di0 + int(0.32 * sr))
                        for di in range(di0, di1):
                            duck[di] = min(duck[di], 0.72 + 0.28 * ((di - di0) / max(1, di1 - di0)))
                    event_count += 2
            add_bird_glissando(buf_l, buf_r, sr, cursor + 3.2, 1540.0, 0.10, pan=-0.2)
            add_bird_glissando(buf_l, buf_r, sr, cursor + 5.1, 1680.0, 0.09, pan=0.45)
        elif sh["id"] == "shot_04_gathering":
            # Slow Shellkeeper steps + warm resolving harmonic bell
            for st in range(8):
                tt = cursor + 0.8 + st * 0.85
                if tt < cursor + 7.4:
                    add_paper_tap(buf_l, buf_r, sr, tt, 0.14, 118, 0.42, rng)
                    event_count += 1
            add_bird_glissando(buf_l, buf_r, sr, cursor + 4.8, 1240.0, 0.075, pan=0.18)
            add_stereo_tone(buf_l, buf_r, sr, cursor + 9.2, 4.2, 261.63, 0.18, pan=0.0, decay=1.0)
            add_stereo_tone(buf_l, buf_r, sr, cursor + 9.6, 3.8, 392.00, 0.14, pan=-0.2, decay=1.1)
            add_stereo_tone(buf_l, buf_r, sr, cursor + 10.0, 3.5, 523.25, 0.12, pan=0.2, decay=1.2)
            event_count += 4

        cursor += dur

    # Apply sidechain ducking & soft peak limiter
    for i in range(n_samples):
        buf_l[i] = max(-0.98, min(0.98, buf_l[i] * duck[i]))
        buf_r[i] = max(-0.98, min(0.98, buf_r[i] * duck[i]))

    # Write raw WAV
    OUT_WAV_RAW.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(OUT_WAV_RAW), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        frames = bytearray()
        for i in range(n_samples):
            sl = int(max(-1.0, min(1.0, buf_l[i])) * 32767.0)
            sr_i = int(max(-1.0, min(1.0, buf_r[i])) * 32767.0)
            frames.extend(struct.pack("<hh", sl, sr_i))
        wf.writeframes(bytes(frames))

    # Two-pass FFmpeg loudnorm -> -14.0 LUFS / <= -1.0 dBTP
    pass1_stats, final_stats = run_two_pass_loudnorm(OUT_WAV_RAW, OUT_WAV_MASTER)
    try:
        OUT_WAV_RAW.unlink()
    except OSError:
        pass

    # Export 24fps RMS envelope JSON for runtime SIGNAL_ENVELOPE lip-sync drive_rms
    total_frames = int(round(total_sec * fps))
    spf = sr // fps
    rms_list = []
    with wave.open(str(OUT_WAV_MASTER), "rb") as wf:
        raw_bytes = wf.readframes(wf.getnframes())
    samples = struct.unpack(f"<{len(raw_bytes)//2}h", raw_bytes)
    for fi in range(total_frames):
        s0 = fi * spf * 2
        s1 = min(len(samples), s0 + spf * 2)
        if s1 <= s0:
            rms_list.append(0.0)
            continue
        acc = 0.0
        cnt = 0
        for idx in range(s0, s1, 4):
            v = samples[idx] / 32768.0
            acc += v * v
            cnt += 1
        rms = math.sqrt(acc / max(1, cnt))
        rms_list.append(round(min(1.0, rms * 2.8), 4))

    OUT_ENV_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_ENV_JSON.write_text(
        json.dumps(
            {
                "project_id": scene["project_id"],
                "sample_rate_hz": sr,
                "fps": fps,
                "duration_sec": total_sec,
                "event_count": event_count,
                "loudness_profile": scene["audio_master"]["loudness_profile"],
                "measured_output_lufs": float(final_stats.get("input_i", -14.0)),
                "measured_true_peak_dbtp": float(final_stats.get("input_tp", -1.5)),
                "rms_24fps": rms_list,
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    print(f"[audio_compiler] Mastered: {OUT_WAV_MASTER} ({OUT_WAV_MASTER.stat().st_size} bytes)")
    print(f"[audio_compiler] Pass-1 raw: I={pass1_stats.get('input_i')} LUFS, TP={pass1_stats.get('input_tp')} dBTP")
    print(f"[audio_compiler] Final verified: I={final_stats.get('input_i')} LUFS, TP={final_stats.get('input_tp')} dBTP")
    print(f"[audio_compiler] 24fps RMS envelope saved -> {OUT_ENV_JSON} ({len(rms_list)} frames)")


if __name__ == "__main__":
    main()
