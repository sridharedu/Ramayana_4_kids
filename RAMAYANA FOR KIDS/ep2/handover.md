# Ramayana for Kids — Episode 02 (`bala_kanda_ep02`) Handover

**Episode folder:** `RAMAYANA FOR KIDS/ep2/`
**Title:** *The Cosmic Rescue Plan, Divine Payasam & Birth of Four Princes* (Verses 34–61)
**Status:** All **42 / 42 beats** ingested, dynamic minimal audio mix complete (`-14.11 LUFS`), `HOOK_BRANDING` + `OUTRO` configured and preview-verified. Ready for full `1080p 60fps` render.

---

## What Is Done
- **Inputs (`input/`):** `production_script.txt`, exported `prompts.md`, `ATTRIBUTION.md`, raw `ep2.wav` (`337.53s`), and all 5 PDF tranches in `input/pdfs/`.
- **Artwork (`assets/beats/`):** `42 / 42` lossless `1280×720` (`16:9`) PNGs (`48px` bottom watermark crop removing `Gemini Notebook` logo + `48px` side center-crop), timestamped (`ep2_b01_00m00s-00m09s.png` .. `ep2_b42_05m34s-05m43s.png`). Contact sheet at `output/validation/ramayanam_ep2_ingested_beats.png`.
- **Narration & Dynamic Mix (`output/audio/`):**
  - `assets/audio/narration.wav` (`48 kHz` stereo, `337.53s`).
  - `master_audio.wav` (`349.53s` = `337.53s` speech + `5.0s` `HOOK_BRANDING` + `7.0s` `OUTRO`), **`-14.11 LUFS`**, **`-1.99 dBTP`**, `12/12` real WAV moods (`0` procedural music).
  - `audio_mix_metrics.json`: narration `-15.26 dBFS`, music under speech `-36.50 dBFS` (**`21.24 dB` margin**), pause lift **`+8.45 dB`**, branding card lift **`+17.65 dB`**, end screen lift **`+13.29 dB`**.
  - Synced `timeline_synced.csv`, `captions_te.srt`, `alignment_report.txt`, `inserted_cards.json`.
- **Branding Cards:**
  - `HOOK_BRANDING`: `5.0s` right after `BEAT_03` (`22.07 → 27.07s`), English polite Indian subscribe prompt + `eeZstories` logo.
  - `OUTRO`: `7.0s` channel-growth end screen previewing **`Bala Kanda · Episode 03`** (*Sage Vishwamitra Arrives at Ayodhya*).
- **Optional Art Note:** `BEAT_19` (`ep2_b19_02m27s-02m35s.png`) depicts Agni in a red saree (female) while narration says `అగ్నిదేవుడు` (male deity). Easy to swap that single PNG anytime before rendering.

---

## Render Command
```powershell
python pipeline/storybook/render_storybook.py render "RAMAYANA FOR KIDS/ep2" --fps 60 --encoder h264_amf --workers 2 --out "RAMAYANA FOR KIDS/ep2/output/bala_kanda_ep02.mp4"
```

## Checks
```powershell
python pipeline/storybook/render_storybook.py validate "RAMAYANA FOR KIDS/ep2"
python pipeline/storybook/render_storybook.py plan "RAMAYANA FOR KIDS/ep2" --fps 60 --encoder h264_amf
python -m unittest discover -s pipeline/storybook -p "test_*.py" -v
```
