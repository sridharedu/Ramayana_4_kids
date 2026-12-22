# Ramayana for Kids (`eeZstories`)

Standalone production repository for *Achcha Telugu Ramayanamu* (HTML5 Canvas 2D + Playwright + FFmpeg 60fps storybook pipeline).

## Episode 01 Status
See [RAMAYANA FOR KIDS/ep1/handover.md](RAMAYANA%20FOR%20KIDS/ep1/handover.md) for full status, audio mix metrics, branding cards, folder map, and QC steps.

## Resume EP01 Render (27 / 49 Segments Cached)
```powershell
python pipeline/storybook/render_storybook.py render --fps 60 --encoder h264_amf --workers 2 --out "RAMAYANA FOR KIDS/ep1/output/bala_kanda_ep01.mp4"
```

## Checks
```powershell
python pipeline/storybook/render_storybook.py validate
python pipeline/storybook/render_storybook.py plan --fps 60
python -m unittest discover -s pipeline/storybook -p "test_*.py" -v
```