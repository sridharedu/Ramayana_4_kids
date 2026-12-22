# StoryPulse Studio — Reusable Storybook Engine (`RAMAYANA FOR KIDS`)

Declarative **60fps HTML5 Canvas 2D + Playwright + FFmpeg** storybook video pipeline for *Achcha Telugu Ramayanamu*.

## Episode Folder Layout (`RAMAYANA FOR KIDS/ep1/`)
Every episode keeps **all** inputs, prompts, PDFs, artwork, audio, validation previews, and final exports together:

```text
RAMAYANA FOR KIDS/ep1/
├── episode.json            # Metadata, Telugu cues, Style 08 prompts, outro config
├── timeline.csv            # 47-beat master timeline (linked to assets/beats/*.png)
├── input/
│   ├── production_script.txt
│   ├── prompts.md          # Generated via gen-prompts
│   ├── *.wav               # Raw narration source recording
│   └── pdfs/               # Raw PDF artwork tranches
├── assets/
│   ├── beats/              # Cropped lossless 1280×720 timestamped PNGs
│   ├── audio/narration.wav # 48 kHz stereo working narration WAV
│   └── refs/               # Optional character reference sheets
└── output/
    ├── audio/              # master_audio.wav, timeline_synced.csv, captions_te.srt, alignment_report.txt
    ├── validation/         # Contact sheet + keyframe preview PNGs
    ├── segments/           # Per-beat cached MP4 segments
    └── bala_kanda_ep01.mp4 # Final 1080p 60fps MP4
```

Shared cross-episode assets live under `storybook/shared_assets/` (`brand_eezstories_logo.webp`) and `storybook/shared_audio/` (`music/`, `sfx/`, `pool/`, `ATTRIBUTION.md`).

## Commands (Defaults to `RAMAYANA FOR KIDS/ep1`)
```powershell
python pipeline/storybook/stage_assets.py
python pipeline/storybook/ingest_resources.py --contact-sheet
python pipeline/storybook/render_storybook.py gen-prompts
python pipeline/storybook/render_storybook.py validate
python pipeline/storybook/render_storybook.py audio --mode user
python pipeline/storybook/render_storybook.py preview --beats BEAT_01,BEAT_16,BEAT_44 --include-outro
python pipeline/storybook/render_storybook.py plan --fps 60
# Explicit opt-in export:
python pipeline/storybook/render_storybook.py render --fps 60 --encoder h264_amf --out "RAMAYANA FOR KIDS/ep1/output/bala_kanda_ep01.mp4"
```

## Adding `ep2`, `ep3`, ...
Duplicate `RAMAYANA FOR KIDS/ep1/` as `RAMAYANA FOR KIDS/ep2/`, update `episode.json` & `timeline.csv`, drop PDFs into `input/pdfs/` and narration into `input/`, and pass `"RAMAYANA FOR KIDS/ep2"` to each CLI command.
