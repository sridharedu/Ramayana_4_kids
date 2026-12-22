import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline/storybook"))

import numpy as np  # noqa: E402
from audio_builder import (  # noqa: E402
    MOOD_ALIASES, align_beats_to_narration, build_dynamic_music_envelope,
    save_wav_i16, synth_music_bed, synth_sfx,
)
from render_storybook import (  # noqa: E402
    _build_segment_jobs, _load_episode_and_rows, beat_cache_key,
    build_segment_ffmpeg_cmd, resolve_storybook_workers, validate_episode,
)

EP_DIR = ROOT / "RAMAYANA FOR KIDS/ep1"


class StorybookTests(unittest.TestCase):
    def test_ep01_timeline_and_beat_pulse_integrity(self):
        errors, _warnings = validate_episode(EP_DIR)
        self.assertEqual(errors, [])
        ep, rows = _load_episode_and_rows(EP_DIR)
        self.assertEqual(len(rows), 47)
        self.assertEqual(len(ep["beats"]), 47)
        self.assertAlmostEqual(float(rows[-1]["end_sec"]), 332.0, places=2)
        pulse_ids = [r["beat_id"] for r in rows if r["beat_pulse"]]
        self.assertEqual(pulse_ids, ["BEAT_16", "BEAT_31", "BEAT_47"])

    def test_all_moods_and_sfx_synthesize_deterministically(self):
        for mood in MOOD_ALIASES:
            a = synth_music_bed(mood, 1.0)
            b = synth_music_bed(mood, 1.0)
            self.assertTrue(np.array_equal(a, b))
            self.assertLessEqual(float(np.max(np.abs(a))), 0.98)
        for cue in (
            "temple_bell", "fire_crackle", "veena_pluck", "veena_strum",
            "royal_horn_soft", "gentle_rain", "horse_gallop", "elephant_soft",
            "harp_shimmer", "bow_twang_soft", "soft_whoosh", "page_turn",
            "mystery_chime", "soft_chime", "chime_sparkle", "cliffhanger_chime",
            "upbeat_strum", "playful_boing", "coin_clink", "forest_birds",
            "water_ripple", "wind_rush", "dry_wind", "soft_sigh_wind", "tense_timpani",
        ):
            s = synth_sfx(cue, 1.0)
            self.assertGreater(float(np.max(np.abs(s))), 0.0)
            self.assertLessEqual(float(np.max(np.abs(s))), 0.98)

    def test_narration_silence_aligner_and_cache_invalidation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            beats = root / "assets/beats"
            beats.mkdir(parents=True)
            (beats / "b1.png").write_bytes(b"img1")
            (beats / "b2.png").write_bytes(b"img2")
            r1 = {"beat_id": "B1", "image_file": "b1.png", "duration_sec": "2.0", "transition": "HARD_CUT"}
            r2 = {"beat_id": "B2", "image_file": "b2.png", "duration_sec": "2.0", "transition": "DISSOLVE_350MS"}
            k2_before = beat_cache_key(r2, r1, root, fps=60, size=(1920, 1080), encoder="libx264", burn_captions=False)
            (beats / "b1.png").write_bytes(b"img1_updated")
            k2_after = beat_cache_key(r2, r1, root, fps=60, size=(1920, 1080), encoder="libx264", burn_captions=False)
            self.assertNotEqual(k2_before, k2_after, "Dissolve beat must invalidate when previous image changes")

            # Synthetic narration with a clear silence valley at 2.0s
            sr = 48000
            sig = np.full((sr * 4, 2), 0.15, dtype=np.float64)
            sig[int(1.8 * sr):int(2.2 * sr)] = 0.0
            wav = root / "narr.wav"
            save_wav_i16(wav, sig)
            synced = align_beats_to_narration([dict(r1), dict(r2)], 4.0, wav, root)
            self.assertAlmostEqual(float(synced[0]["end_sec"]), 2.0, delta=0.35)
            self.assertAlmostEqual(float(synced[1]["end_sec"]), 4.0, places=2)

    def test_segment_ffmpeg_cmd_encoders(self):
        cmd_amf = " ".join(build_segment_ffmpeg_cmd(Path("seg.mp4"), 30, "h264_amf"))
        cmd_x264 = " ".join(build_segment_ffmpeg_cmd(Path("seg.mp4"), 60, "libx264"))
        self.assertIn("h264_amf", cmd_amf)
        self.assertIn("libx264", cmd_x264)
        self.assertIn("yuv420p", cmd_x264)

    def test_dynamic_music_envelope_ducks_under_speech_and_lifts_in_pauses(self):
        sr = 48000
        total_s = 12.0
        n = int(total_s * sr)
        voice = np.zeros((n, 2), dtype=np.float64)
        # Speech: 0.5-3.0s and 8.5-11.0s; pause: 3.0-4.2s; card: 4.5-8.0s
        voice[int(0.5 * sr):int(3.0 * sr)] = 0.16
        voice[int(8.5 * sr):int(11.0 * sr)] = 0.16
        env = build_dynamic_music_envelope(voice, [(4.5, 8.0)], n, has_voice=True)
        speech_g = float(np.mean(env[int(1.2 * sr):int(2.4 * sr)]))
        pause_g = float(np.mean(env[int(3.8 * sr):int(4.3 * sr)]))
        card_g = float(np.mean(env[int(5.5 * sr):int(7.2 * sr)]))
        # Speech must be significantly quieter than pauses, and pauses quieter than card swell
        pause_lift_db = 20.0 * np.log10(pause_g / speech_g)
        card_lift_db = 20.0 * np.log10(card_g / speech_g)
        self.assertGreater(pause_lift_db, 6.0, f"Expected pause lift > 6 dB, got {pause_lift_db:.2f} dB")
        self.assertGreater(card_lift_db, 11.0, f"Expected card lift > 11 dB, got {card_lift_db:.2f} dB")

    def test_mid_cards_and_outro_segment_ordering(self):
        ep, rows = _load_episode_and_rows(EP_DIR)
        jobs = _build_segment_jobs(ep, rows, EP_DIR, fps=60, size=(1920, 1080), encoder="h264_amf", burn_captions=False)
        ids = [j["id"] for j in jobs]
        self.assertEqual(len(jobs), 49)  # 47 beats + HOOK_BRANDING + OUTRO
        idx_b4 = ids.index("BEAT_04")
        self.assertEqual(ids[idx_b4 + 1], "HOOK_BRANDING")
        self.assertEqual(ids[idx_b4 + 2], "BEAT_05")
        self.assertEqual(jobs[idx_b4 + 2]["beat"]["transition"], "FADE_IN")
        self.assertIsNone(jobs[idx_b4 + 2]["prev"])
        self.assertEqual(ids[-1], "OUTRO")
        self.assertEqual(jobs[idx_b4 + 1]["frames"], 300)  # 5.0s @ 60fps
        self.assertEqual(jobs[-1]["frames"], 420)  # 7.0s @ 60fps
        self.assertIn(resolve_storybook_workers("auto", encoder="h264_amf"), (1, 2, 3))
        self.assertEqual(resolve_storybook_workers(2, encoder="h264_amf"), 2)
        self.assertEqual(resolve_storybook_workers(9, encoder="h264_amf"), 3)

    def test_validate_catches_invalid_mid_card(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "assets/beats").mkdir(parents=True)
            (root / "assets/beats/b1.png").write_bytes(b"x")
            (root / "timeline.csv").write_text(
                "beat_id,start_sec,end_sec,duration_sec,image_file,use_char_ref,camera_move,zoom_start,zoom_end,pan_x_pct,beat_pulse,particle_overlay,transition,sfx_cue,music_mood\n"
                "BEAT_01,0.00,2.00,2.00,b1.png,NO,PUSH_IN,1.0,1.05,0,false,NONE,HARD_CUT,none,noble_santoor\n",
                encoding="utf-8",
            )
            (root / "episode.json").write_text(json.dumps({
                "episode_id": "test_ep01",
                "mid_cards": [{"card_id": "BAD", "after_beat": "NOPE", "duration_sec": -1.0}],
                "beats": [{"beat_id": "BEAT_01"}],
            }), encoding="utf-8")
            errs, _warns = validate_episode(root)
            self.assertTrue(any("unknown after_beat" in e for e in errs))
            self.assertTrue(any("positive duration_sec" in e for e in errs))


if __name__ == "__main__":
    unittest.main()
