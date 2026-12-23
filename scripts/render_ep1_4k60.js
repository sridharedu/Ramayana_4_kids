import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../lib/episode.js';
import { buildSlideScheduleFromCsv } from '../lib/audioMix.js';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const EP_DIR = path.join(ROOT, 'RAMAYANA FOR KIDS', 'ep1');
const BEATS_DIR = path.join(EP_DIR, 'assets', 'beats');
const OUT_DIR = path.join(EP_DIR, 'output');
const AUDIO_DIR = path.join(OUT_DIR, 'audio');
const CSV_PATH = path.join(AUDIO_DIR, 'timeline_synced.csv');
const MASTER_WAV_PATH = path.join(AUDIO_DIR, 'ep1_bumba_master_48k.wav');
const TMP_BEATS_DIR = path.join(OUT_DIR, '.tmp_4k_beats');
const FINAL_MP4_PATH = path.join(OUT_DIR, 'bala_kanda_ep01_4k_60fps.mp4');

const FPS = 60;
const WIDTH = 3840;
const HEIGHT = 2160;
const TOTAL_DURATION_SEC = 317.57;
const NARRATION_DURATION_SEC = 315.57;

function parseArgs(argv) {
  const args = { start: 0, end: Infinity, concatOnly: false, clean: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--start' && argv[i + 1]) args.start = Number(argv[++i]);
    else if (a === '--end' && argv[i + 1]) args.end = Number(argv[++i]);
    else if (a === '--concat-only') args.concatOnly = true;
    else if (a === '--clean') args.clean = true;
    else if (a === '--force') args.force = true;
  }
  return args;
}

function buildZoompanFilter({ row, frames, isFirst, isLast }) {
  const denom = Math.max(1, frames - 1);
  const ease = `(0.5-0.5*cos(PI*on/${denom}))`;
  const move = String(row.camera_move || 'PUSH_IN').toUpperCase();
  const zStartRaw = Number(row.zoom_start);
  const zEndRaw = Number(row.zoom_end);
  const z0 = Number.isFinite(zStartRaw) && zStartRaw >= 1 ? Math.min(1.16, zStartRaw) : 1.0;
  const z1 = Number.isFinite(zEndRaw) && zEndRaw >= 1 ? Math.min(1.16, zEndRaw) : 1.06;
  const panPct = Math.max(-10, Math.min(10, Number(row.pan_x_pct) || 0));

  let zExpr = `${z0.toFixed(4)}+(${(z1 - z0).toFixed(4)})*${ease}`;
  let xExpr = `'iw/2-(iw/zoom/2)'`;
  const yExpr = `'ih/2-(ih/zoom/2)'`;

  if (move === 'PAN_RIGHT' || move === 'PAN_LEFT') {
    const zPan = Math.max(1.06, Math.max(z0, z1));
    zExpr = zPan.toFixed(4);
    const maxShiftFrac = Math.min(0.95, Math.abs(panPct) / 10);
    if (move === 'PAN_RIGHT') {
      xExpr = `'(iw-iw/zoom)*(0.5-(${(maxShiftFrac * 0.5).toFixed(4)})+(${maxShiftFrac.toFixed(4)})*${ease})'`;
    } else {
      xExpr = `'(iw-iw/zoom)*(0.5+(${(maxShiftFrac * 0.5).toFixed(4)})-(${maxShiftFrac.toFixed(4)})*${ease})'`;
    }
  } else if (move === 'BREATHE') {
    const zMax = Math.max(1.035, z1);
    zExpr = `${z0.toFixed(4)}+(${(zMax - z0).toFixed(4)})*(0.5-0.5*cos(2*PI*on/${denom}))`;
  }

  const filters = [
    `scale=${WIDTH}:${HEIGHT}:flags=lanczos:force_original_aspect_ratio=increase`,
    `crop=${WIDTH}:${HEIGHT}`,
    `unsharp=5:5:0.35:3:3:0.0`,
    `zoompan=z='${zExpr}':x=${xExpr}:y=${yExpr}:d=${frames}:s=${WIDTH}x${HEIGHT}:fps=${FPS}`,
    `setsar=1`,
    `format=yuv420p`,
  ];

  if (isFirst) {
    filters.push('fade=t=in:st=0:d=0.6');
  }
  if (isLast) {
    const fadeDur = 2.0;
    const st = Math.max(0, frames / FPS - fadeDur).toFixed(3);
    filters.push(`fade=t=out:st=${st}:d=${fadeDur.toFixed(3)}`);
  }

  return filters.join(',');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await fs.mkdir(TMP_BEATS_DIR, { recursive: true });

  const csvRaw = await fs.readFile(CSV_PATH, 'utf-8');
  const rows = parseCsv(csvRaw);
  const avail = (await fs.readdir(BEATS_DIR)).filter((f) => /\.(png|jpg|jpeg|webp)$/i.test(f)).sort();

  const schedule = buildSlideScheduleFromCsv({
    rows,
    availableFiles: avail,
    totalDurationSec: TOTAL_DURATION_SEC,
    narrationDurationSec: NARRATION_DURATION_SEC,
  });

  // Allocate exact integer frame counts summing precisely to Math.round(TOTAL_DURATION_SEC * FPS)
  const targetTotalFrames = Math.round(TOTAL_DURATION_SEC * FPS);
  let cumSec = 0;
  let cumFrames = 0;
  const plan = schedule.map((s, idx) => {
    cumSec += s.durationSec;
    const desiredCumFrames = idx === schedule.length - 1 ? targetTotalFrames : Math.round(cumSec * FPS);
    const frames = Math.max(15, desiredCumFrames - cumFrames);
    cumFrames += frames;
    const row = rows.find((r) => r.image_file === s.file) || {};
    const id = row.beat_id || `BEAT_${String(idx + 1).padStart(2, '0')}`;
    return {
      idx,
      id,
      file: s.file,
      frames,
      durationSec: frames / FPS,
      row,
      outPath: path.join(TMP_BEATS_DIR, `${String(idx + 1).padStart(2, '0')}_${id}.mp4`),
    };
  });

  if (!args.concatOnly) {
    const startIdx = Math.max(0, args.start);
    const endIdx = Math.min(plan.length, args.end);
    for (let i = startIdx; i < endIdx; i++) {
      const item = plan[i];
      if (!args.force && fsSync.existsSync(item.outPath)) {
        const st = await fs.stat(item.outPath);
        if (st.size > 10000) {
          console.log(`[skip] ${item.id} (${item.frames}f, ${(st.size / 1048576).toFixed(1)} MB)`);
          continue;
        }
      }

      const t0 = Date.now();
      const inputPng = path.join(BEATS_DIR, item.file);
      const vf = buildZoompanFilter({
        row: item.row,
        frames: item.frames,
        isFirst: i === 0,
        isLast: i === plan.length - 1,
      });

      const tmpOut = `${item.outPath}.part.mp4`;
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-v',
          'error',
          '-i',
          inputPng,
          '-vf',
          vf,
          '-frames:v',
          String(item.frames),
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '21',
          '-g',
          '120',
          '-pix_fmt',
          'yuv420p',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-colorspace',
          'bt709',
          '-video_track_timescale',
          '60000',
          '-an',
          tmpOut,
        ],
        { maxBuffer: 64 * 1024 * 1024 }
      );
      await fs.rename(tmpOut, item.outPath);
      const st = await fs.stat(item.outPath);
      const dt = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(
        `[done ${i + 1}/${plan.length}] ${item.id} (${item.row.camera_move || 'PUSH_IN'}, ${item.frames}f / ${item.durationSec.toFixed(2)}s) in ${dt}s -> ${(st.size / 1048576).toFixed(1)} MB`
      );
    }
  }

  // Only concat if every single beat file exists
  const allReady = plan.every((p) => fsSync.existsSync(p.outPath));
  if (allReady || args.concatOnly) {
    if (!allReady) {
      const missing = plan.filter((p) => !fsSync.existsSync(p.outPath)).map((p) => p.id);
      throw new Error(`Missing rendered beat clips: ${missing.join(', ')}`);
    }
    const listPath = path.join(TMP_BEATS_DIR, 'concat.txt');
    const lines = plan.map((p) => `file '${p.outPath.replace(/'/g, "'\\''")}'`);
    await fs.writeFile(listPath, lines.join('\n') + '\n', 'utf-8');

    const tmpFinal = `${FINAL_MP4_PATH}.part.mp4`;
    const t0 = Date.now();
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-i',
        MASTER_WAV_PATH,
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '320k',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-movflags',
        '+faststart',
        '-shortest',
        tmpFinal,
      ],
      { maxBuffer: 64 * 1024 * 1024 }
    );
    await fs.rename(tmpFinal, FINAL_MP4_PATH);
    const st = await fs.stat(FINAL_MP4_PATH);
    console.log(
      `[FINAL 4K 60fps] ${FINAL_MP4_PATH} — ${(st.size / 1048576).toFixed(1)} MB, ${cumFrames} frames @ ${FPS}fps (muxed in ${((Date.now() - t0) / 1000).toFixed(1)}s)`
    );

    if (args.clean) {
      await fs.rm(TMP_BEATS_DIR, { recursive: true, force: true });
      console.log('[clean] Removed temporary beat clips.');
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
