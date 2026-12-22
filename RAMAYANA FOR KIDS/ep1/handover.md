# Ramayana for Kids — Episode 01 (`bala_kanda_ep01`) Handover

**Project root:** `C:\Users\sridh\Documents\MY WORLD\storypulse-studio`
**Episode folder:** `C:\Users\sridh\Documents\MY WORLD\storypulse-studio\RAMAYANA FOR KIDS\ep1\`
**Status:** Paused mid-render at **27 / 49 completed MP4 segments** (all inputs, audio mix, branding cards, and unit code complete).
**Resume ETA:** ~4–8 minutes on `--workers 2` (27 cached segments are automatically skipped).

---

## 1. What Is Done

### A. Inputs & Artwork (100% Complete)
- Original consolidated script copied to `input/production_script.txt` (`71.5 KB`).
- Exported 47-beat Style 08 prompt sheet at `input/prompts.md`.
- All 5 raw PDF tranches archived in `input/pdfs/`:
  - `ep1_tranche_1_beats_01_10_v3.pdf`
  - `ep1_tranche_2_beats_11_20.pdf`
  - `ep1_tranche_3_beats_21_30.pdf`
  - `ep1_tranche_4_beats_31_39_v2.pdf`
  - `ep1_tranche_5_beats_40_47.pdf`
- Original narration preserved at `input/Generated Audio December 23, 2026 - 1_27AM.wav` (`315.57s`, `24 kHz` mono) and converted to `assets/audio/narration.wav` (`48 kHz` stereo, `57.78 MB`).
- **47 / 47 lossless `1280×720` (`16:9`) PNGs** extracted in `assets/beats/` via `pipeline/storybook/ingest_resources.py`:
  - Bottom `48px` cropped to remove the `Gemini Notebook` logo (+ `48px` side center-crop, zero resampling).
  - Named with synced timestamps (`ep1_b01_00m00s-00m02s.png` .. `ep1_b47_05m00s-05m16s.png`).
  - Verified in `output/validation/ramayanam_ep01_ingested_beats.png`.
- YouTube CC BY 4.0 credit block copied to `input/ATTRIBUTION.md` (source: `storybook/shared_audio/ATTRIBUTION.md`).

### B. Audio Library, Dynamic Minimal Mix & Timeline Sync (100% Complete)
- Shared music library normalized to **`-16.0 LUFS` (`TP <= -1.49 dBTP`)** under `storybook/shared_audio/music/` (`0` procedural music fallbacks; `14/14` EP01 moods mapped to real WAVs, including authentic Indian classical `Aditya Verma, Subir Dev - Manj Khammaj - Teental.mp3` on `noble_santoor.wav` & `warm_market`).
- Extra `mytho-sounds/` tracks parked in `storybook/shared_audio/pool/`.
- Final mixed audio & sidecars ready in `output/audio/`:
  - `master_audio.wav` (`59.98 MB`, `48 kHz` stereo, `loudnorm_gain_db: +2.17 dB`)
  - `timeline_synced.csv` (`47` beats + inserted `HOOK_BRANDING`)
  - `captions_te.srt` (Telugu captions synced to updated timeline)
  - `alignment_report.txt` (per-beat start/end/pause audit)
  - `inserted_cards.json` (`HOOK_BRANDING`: `after_beat: BEAT_04`, `20.44s → 25.44s`, `5.0s`)
  - `audio_mix_metrics.json`:
    - `narration_active_rms_dbfs`: **`-15.06 dBFS`**
    - `music_under_speech_rms_dbfs`: **`-37.35 dBFS`** (**`22.30 dB` speech-to-music margin**)
    - `music_in_pauses_rms_dbfs`: **`-28.81 dBFS`** (**`+8.55 dB` dynamic lift in pauses**)
    - `music_branding_card_rms_dbfs`: **`-20.69 dBFS`** (**`+16.67 dB` lift**)
    - `music_end_screen_rms_dbfs`: **`-24.99 dBFS`** (**`+12.36 dB` lift**)

### C. Post-Hook Branding Card & End Screen (100% Complete)
Configured in `episode.json` and rendered via `pipeline/storybook/stage/stage.js`:
- **`HOOK_BRANDING` (`5.0s`, right after `BEAT_04` / before `BEAT_05`):**
  - English on-screen text only, polite Indian tone (`"NAMASTE · WELCOME TO"`, `"Please Subscribe & Join Our Story Family"`, `"If you enjoyed this, kindly like, share & subscribe for more timeless epics!"`).
  - Uses `storybook/shared_assets/brand_eezstories_logo.webp` with lotus mandala halo, animated `SUBSCRIBE → SUBSCRIBED ✓` bell burst + confetti, and progress bar.
  - Preview PNGs: `output/validation/ramayanam_ep01_HOOK_BRANDING_{early,burst,late}.png`.
- **`OUTRO` (`7.0s`, channel-growth end screen):**
  - `"Thank You for Watching!"`, `WATCH NEXT` card (`Bala Kanda · Episode 02`), `FULL SERIES PLAYLIST` card (`Ramayana for Kids`), centered `eeZstories` logo + `SUBSCRIBE` pill.
  - Preview PNG: `output/validation/ramayanam_ep01_OUTRO.png`.

### D. Parallel Render Progress (27 / 49 Segments Cached & Valid)
- Added `--workers` parallel shard rendering in `pipeline/storybook/render_storybook.py`.
- Two interrupted `.tmp.mp4` files (`BEAT_26`, `BEAT_28`) were removed cleanly on stop.
- **Completed valid segments in `output/segments/` (27 total):**
  - `BEAT_01` through `BEAT_25` (25 beats)
  - `BEAT_27` (1 beat)
  - `HOOK_BRANDING` (1 card)

---

## 2. What Has To Be Done

1. **Finish rendering the remaining 22 segments & assemble final MP4**
   - Missing segments: **`BEAT_26`**, **`BEAT_28`–`BEAT_47`** (20 beats), and **`OUTRO`** (1 card).
   - Run the exact resume command below (cached 27 segments are automatically skipped; final step stream-copy concats all 49 segments + muxes `output/audio/master_audio.wav`):
     ```powershell
     Set-Location "C:\Users\sridh\Documents\MY WORLD\storypulse-studio"
     python pipeline/storybook/render_storybook.py render --fps 60 --encoder h264_amf --workers 2 --out "RAMAYANA FOR KIDS/ep1/output/bala_kanda_ep01.mp4"
     ```
   - *(Tip: if `free_ram_gb` is low on the 7.3 GB host, keep `--workers 2` or close extra apps first. If `h264_amf` fails concurrently, fall back to `--encoder libx264 --workers 2`.)*
2. **Run final automated checks & MP4 QC**
   ```powershell
   python pipeline/storybook/render_storybook.py validate
   python pipeline/storybook/render_storybook.py plan --fps 60
   python -m unittest discover -s pipeline -p "test_*.py" -v
   ffprobe -v error -show_format -show_streams "RAMAYANA FOR KIDS/ep1/output/bala_kanda_ep01.mp4"
   ffmpeg -i "RAMAYANA FOR KIDS/ep1/output/bala_kanda_ep01.mp4" -af loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json -f null -
   ```
   Confirm:
   - `1920x1080`, `60 fps`, exact duration matching `output/audio/master_audio.wav` (`~327.6s`).
   - Integrated loudness near `-14.0 LUFS` and true peak `<= -1.0 dBTP`.
   - Extract and visually inspect frames across `BEAT_04 → HOOK_BRANDING → BEAT_05` and `BEAT_47 → OUTRO` (or generate a contact sheet from the final MP4).
3. **Optional polish before YouTube upload**
   - `BEAT_44` (`ep1_b44_04m27s-04m38s.png`) shows Dasharatha beside a white archway rather than a large *yaga* fire — fine as-is, or swap that single PNG and re-run the render command (only `BEAT_44` + `BEAT_45` re-render).
   - Paste the CC BY 4.0 credit lines from `input/ATTRIBUTION.md` for `Bumba Crossing` and `If I Had a Chicken` into the YouTube description.

---

## 3. Folder Map (`RAMAYANA FOR KIDS/ep1/`)

| Path | Contents |
| :--- | :--- |
| `handover.md` | This handover guide |
| `episode.json` | Manifest, 47 Telugu cues, Style 08 prompts, `mid_cards` (`HOOK_BRANDING`), `outro_card` |
| `timeline.csv` | 47-beat master timeline linked to `assets/beats/*.png` |
| `input/production_script.txt` | Original consolidated production file |
| `input/prompts.md` | Exported 47-beat Style 08 prompt sheet |
| `input/ATTRIBUTION.md` | Copy of CC BY 4.0 credit block for YouTube description |
| `input/Generated Audio December 23, 2026 - 1_27AM.wav` | Original raw Telugu voiceover WAV |
| `input/pdfs/` | All 5 raw PDF tranches |
| `assets/beats/` | 47 lossless cropped `1280×720` timestamped PNGs |
| `assets/audio/narration.wav` | `48 kHz` stereo working narration WAV |
| `assets/refs/` | Optional character reference folder |
| `output/audio/` | `master_audio.wav`, `timeline_synced.csv`, `captions_te.srt`, `alignment_report.txt`, `inserted_cards.json`, `audio_mix_metrics.json` |
| `output/validation/` | 47-beat contact sheet + `BEAT_*`, `HOOK_BRANDING_*`, and `OUTRO` preview PNGs |
| `output/segments/` | 27 completed cached MP4 segments (22 remaining) |
| `output/logs/` | Per-beat FFmpeg logs |
| `output/bala_kanda_ep01.mp4` | Final assembled `1080p 60fps` MP4 (pending step 1 above) |

---

## 4. Supporting Engine Scripts & Shared Libraries (Repo Root)
- `pipeline/storybook/render_storybook.py` — validator, planner, previewer, parallel `--workers` renderer, stream-copy concat
- `pipeline/storybook/audio_builder.py` — pause-weighted DP beat aligner, mid-card insertion, minimal dynamically-ducked music mixer, two-pass loudnorm
- `pipeline/storybook/ingest_resources.py` — zero-dependency PDF XObject extractor + `48px` bottom watermark cropper + timestamped PNG renamer
- `pipeline/storybook/stage_assets.py` — kid-safe music/SFX stager + `-16.0 LUFS` normalization + `ATTRIBUTION.md` generator
- `pipeline/storybook/stage/{index.html,stage.js}` — Canvas 2D renderer (`HOOK_BRANDING`, `OUTRO`, camera moves, particles, grain)
- `pipeline/storybook/test_storybook.py` — unit tests
- `storybook/shared_assets/brand_eezstories_logo.webp` & `storybook/shared_audio/{music,sfx,pool,ATTRIBUTION.md}`

---

## 5. Git Notes
Per user instruction, `.gitignore` was removed so **all files** in the repository are committed locally. No remote push was performed.
*(Warning: if you later push to GitHub, standard GitHub rejects pushes containing files >100 MB — currently the largest file is `59.98 MB`, well under that limit, though total repo history will be large.)*
