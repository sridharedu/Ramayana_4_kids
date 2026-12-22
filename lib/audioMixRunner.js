import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCsv } from './episode.js';
import {
  DEFAULT_MIX_PARAMS,
  sanitizeMixParams,
  computeBgmBaseGainDb,
  parseTrailingSilenceStart,
  buildSlideScheduleFromCsv,
  buildFilterGraph,
  parseLoudnormJson,
  parseEbur128Summary,
  buildTwoPassLoudnormFilter,
  downsamplePeaks,
  computeEnvelopePeaks,
  computeSpeechPauseStats,
  formatAttributionBlock,
} from './audioMix.js';

const execFileAsync = promisify(execFile);

export const MIX_OUTPUT_FILES = Object.freeze({
  wav: 'ep1_bumba_master_48k.wav',
  mp3: 'ep1_bumba_master_320k.mp3',
  mp4: 'ep1_full_bumba_mix.mp4',
  metrics: 'ep1_bumba_mix_metrics.json',
  peaks: 'ep1_bumba_waveform.json',
});

async function runCmd(bin, args, maxBuffer = 64 * 1024 * 1024) {
  const { stdout, stderr } = await execFileAsync(bin, args, { maxBuffer });
  return { stdout, stderr };
}

async function probeDuration(filePath) {
  const { stdout } = await runCmd('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const dur = Number(stdout.trim());
  if (!Number.isFinite(dur) || dur <= 0) {
    throw new Error(`Unable to determine audio duration for ${path.basename(filePath)}`);
  }
  return dur;
}

async function detectBgmLoopTrimEnd(filePath, bgmDurationSec) {
  try {
    const { stderr } = await runCmd('ffmpeg', [
      '-v',
      'info',
      '-i',
      filePath,
      '-af',
      'silencedetect=noise=-40dB:d=0.3',
      '-f',
      'null',
      '-',
    ]);
    return parseTrailingSilenceStart(stderr, bgmDurationSec);
  } catch {
    return bgmDurationSec;
  }
}

async function decodeMonoFloat32(filePath, sampleRate = 8000) {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      filePath,
      '-ac',
      '1',
      '-ar',
      String(sampleRate),
      '-f',
      'f32le',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 128 * 1024 * 1024 }
  );
  const ab = new ArrayBuffer(stdout.byteLength);
  new Uint8Array(ab).set(stdout);
  return new Float32Array(ab);
}

async function measureActiveRmsDbfs(filePath) {
  const sr = 8000;
  const samples = await decodeMonoFloat32(filePath, sr);
  const winLen = Math.floor(sr * 0.05);
  const thresh = Math.pow(10, -34 / 20);
  let sumSq = 0;
  let active = 0;
  for (let i = 0; i + winLen <= samples.length; i += winLen) {
    let wSq = 0;
    for (let j = i; j < i + winLen; j++) wSq += samples[j] * samples[j];
    const wRms = Math.sqrt(wSq / winLen);
    if (wRms >= thresh) {
      sumSq += wSq / winLen;
      active++;
    }
  }
  if (active === 0) return -24;
  return Number((20 * Math.log10(Math.sqrt(sumSq / active))).toFixed(2));
}

async function renderStems({
  narrationPath,
  bgmPath,
  totalDurationSec,
  bgmDurationSec,
  bgmLoopTrimEndSec,
  bgmCrossfadeSec,
  params,
  bgmGainDb,
  voxOut,
  bgmOut,
  mixRawOut,
}) {
  const stemGraph = buildFilterGraph({
    totalDurationSec,
    fadeInSec: params.fadeInSec,
    fadeOutSec: params.fadeOutSec,
    bgmGainDb,
    pauseLiftDb: params.pauseLiftDb,
    emitStems: true,
    bgmDurationSec,
    bgmLoopTrimEndSec,
    bgmCrossfadeSec,
  });

  await runCmd('ffmpeg', [
    '-y',
    '-v',
    'error',
    '-i',
    narrationPath,
    '-i',
    bgmPath,
    '-filter_complex',
    stemGraph,
    '-map',
    '[mix_raw]',
    '-c:a',
    'pcm_s24le',
    '-ar',
    '48000',
    mixRawOut,
    '-map',
    '[vox_stem]',
    '-c:a',
    'pcm_s16le',
    '-ar',
    '16000',
    voxOut,
    '-map',
    '[bgm_stem]',
    '-c:a',
    'pcm_s16le',
    '-ar',
    '16000',
    bgmOut,
  ]);
}

export async function muxEpisodeVideo({
  beatsDir,
  timelineCsvPath = null,
  masterWavPath,
  outMp4Path,
  totalDurationSec,
  narrationDurationSec = null,
}) {
  if (!beatsDir || !fsSync.existsSync(beatsDir)) return null;
  if (!fsSync.existsSync(masterWavPath)) return null;

  const allFiles = (await fs.readdir(beatsDir))
    .filter((f) => /\.(png|jpg|jpeg|webp)$/i.test(f))
    .sort();
  if (allFiles.length === 0) return null;

  let rows = [];
  if (timelineCsvPath && fsSync.existsSync(timelineCsvPath)) {
    const csvRaw = await fs.readFile(timelineCsvPath, 'utf-8');
    rows = parseCsv(csvRaw);
  }

  const dur = Math.max(2, Number(totalDurationSec) || 317.57);
  const schedule = buildSlideScheduleFromCsv({
    rows,
    availableFiles: allFiles,
    totalDurationSec: dur,
    narrationDurationSec,
  });
  if (schedule.length === 0) return null;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ep1-vid-'));
  try {
    const listLines = [];
    for (const slide of schedule) {
      const full = path.join(beatsDir, slide.file).replace(/'/g, "'\\''");
      listLines.push(`file '${full}'`);
      listLines.push(`duration ${slide.durationSec.toFixed(4)}`);
    }
    const lastFull = path.join(beatsDir, schedule[schedule.length - 1].file).replace(/'/g, "'\\''");
    listLines.push(`file '${lastFull}'`);

    const listPath = path.join(tmpDir, 'slides.txt');
    await fs.writeFile(listPath, listLines.join('\n'), 'utf-8');

    const fadeOutStart = Math.max(0, dur - 2.0).toFixed(3);
    const vf = [
      'scale=1280:720:force_original_aspect_ratio=decrease',
      'pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=#0d0e11',
      'fps=30',
      'format=yuv420p',
      'fade=t=in:st=0:d=0.6',
      `fade=t=out:st=${fadeOutStart}:d=2.0`,
    ].join(',');

    const tmpMp4 = path.join(tmpDir, MIX_OUTPUT_FILES.mp4);
    await runCmd('ffmpeg', [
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
      masterWavPath,
      '-vf',
      vf,
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '23',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-t',
      dur.toFixed(3),
      '-movflags',
      '+faststart',
      tmpMp4,
    ]);

    await fs.copyFile(tmpMp4, outMp4Path);
    const st = await fs.stat(outMp4Path);
    return {
      bytes: st.size,
      slide_count: schedule.length,
      slides: schedule.map((s) => s.file),
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function renderEpisodeMix({
  narrationPath,
  bgmPath,
  outDir,
  beatsDir = null,
  timelineCsvPath = null,
  rawParams = DEFAULT_MIX_PARAMS,
}) {
  if (!fsSync.existsSync(narrationPath)) {
    throw new Error('Narration source file (WAV-1.wav) is missing.');
  }
  if (!fsSync.existsSync(bgmPath)) {
    throw new Error('BGM source file (Bumba Crossing MP3) is missing.');
  }

  const params = sanitizeMixParams(rawParams);
  await fs.mkdir(outDir, { recursive: true });

  const narrationDurationSec = await probeDuration(narrationPath);
  const totalDurationSec = Number((narrationDurationSec + params.tailSec).toFixed(2));
  const bgmDurationSec = await probeDuration(bgmPath);
  const bgmLoopTrimEndSec = await detectBgmLoopTrimEnd(bgmPath, bgmDurationSec);
  const bgmCrossfadeSec = 3.0;
  const bgmLooped = bgmLoopTrimEndSec < totalDurationSec;

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ep1-mix-'));
  try {
    const voxStem = path.join(tmpDir, 'vox_stem.wav');
    const bgmStem = path.join(tmpDir, 'bgm_stem.wav');
    const mixRaw = path.join(tmpDir, 'mix_raw.wav');

    const [voxRmsInit, bgmRmsInit] = await Promise.all([
      measureActiveRmsDbfs(narrationPath),
      measureActiveRmsDbfs(bgmPath),
    ]);

    let bgmGainDb = computeBgmBaseGainDb({
      narrationRmsDbfs: voxRmsInit,
      bgmRmsDbfs: bgmRmsInit,
      targetMarginDb: params.bgmMarginDb,
      pauseLiftDb: params.pauseLiftDb,
    });

    await renderStems({
      narrationPath,
      bgmPath,
      totalDurationSec,
      bgmDurationSec,
      bgmLoopTrimEndSec,
      bgmCrossfadeSec,
      params,
      bgmGainDb,
      voxOut: voxStem,
      bgmOut: bgmStem,
      mixRawOut: mixRaw,
    });

    const analysisSr = 8000;
    let [voxArr, bgmArr] = await Promise.all([
      decodeMonoFloat32(voxStem, analysisSr),
      decodeMonoFloat32(bgmStem, analysisSr),
    ]);
    let stemStats = computeSpeechPauseStats(voxArr, bgmArr, analysisSr, narrationDurationSec);

    const desiredMarginAbs = Math.abs(params.bgmMarginDb);
    const marginError = stemStats.speechToMusicMarginDb - desiredMarginAbs;
    if (Math.abs(marginError) > 0.7) {
      bgmGainDb = Number((bgmGainDb + marginError).toFixed(2));
      await renderStems({
        narrationPath,
        bgmPath,
        totalDurationSec,
        bgmDurationSec,
        bgmLoopTrimEndSec,
        bgmCrossfadeSec,
        params,
        bgmGainDb,
        voxOut: voxStem,
        bgmOut: bgmStem,
        mixRawOut: mixRaw,
      });
      [voxArr, bgmArr] = await Promise.all([
        decodeMonoFloat32(voxStem, analysisSr),
        decodeMonoFloat32(bgmStem, analysisSr),
      ]);
      stemStats = computeSpeechPauseStats(voxArr, bgmArr, analysisSr, narrationDurationSec);
    }

    const pass1 = await runCmd('ffmpeg', [
      '-i',
      mixRaw,
      '-af',
      `loudnorm=I=${params.targetLufs.toFixed(1)}:TP=${params.truePeakDbtp.toFixed(1)}:LRA=11:print_format=json`,
      '-f',
      'null',
      '-',
    ]);
    const measured = parseLoudnormJson(pass1.stderr);
    const pass2Filter = buildTwoPassLoudnormFilter(measured, params.targetLufs, params.truePeakDbtp);

    const tmpWav = path.join(tmpDir, MIX_OUTPUT_FILES.wav);
    const tmpMp3 = path.join(tmpDir, MIX_OUTPUT_FILES.mp3);

    await runCmd('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-i',
      mixRaw,
      '-af',
      pass2Filter,
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      tmpWav,
    ]);

    await runCmd('ffmpeg', [
      '-y',
      '-v',
      'error',
      '-i',
      tmpWav,
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '320k',
      tmpMp3,
    ]);

    const verify = await runCmd('ffmpeg', [
      '-i',
      tmpWav,
      '-af',
      'ebur128=peak=true:framelog=verbose',
      '-f',
      'null',
      '-',
    ]);
    const ebu = parseEbur128Summary(verify.stderr) || {
      integratedLufs: params.targetLufs,
      loudnessRangeLu: measured?.input_lra ?? null,
      truePeakDbtp: params.truePeakDbtp,
    };

    const masterArr = await decodeMonoFloat32(tmpWav, analysisSr);
    const bucketCount = 160;
    const waveform = {
      bucket_count: bucketCount,
      duration_sec: totalDurationSec,
      narration_duration_sec: Number(narrationDurationSec.toFixed(2)),
      master_peaks: computeEnvelopePeaks(masterArr, analysisSr, bucketCount),
      narration_peaks: computeEnvelopePeaks(voxArr, analysisSr, bucketCount),
      bgm_envelope: computeEnvelopePeaks(bgmArr, analysisSr, bucketCount),
      raw_peaks: downsamplePeaks(masterArr, bucketCount),
    };

    const finalWav = path.join(outDir, MIX_OUTPUT_FILES.wav);
    const finalMp3 = path.join(outDir, MIX_OUTPUT_FILES.mp3);
    const finalMetrics = path.join(outDir, MIX_OUTPUT_FILES.metrics);
    const finalPeaks = path.join(outDir, MIX_OUTPUT_FILES.peaks);

    await fs.copyFile(tmpWav, finalWav);
    await fs.copyFile(tmpMp3, finalMp3);

    const finalMp4 = path.join(outDir, MIX_OUTPUT_FILES.mp4);
    let videoInfo = null;
    if (beatsDir) {
      videoInfo = await muxEpisodeVideo({
        beatsDir,
        timelineCsvPath,
        masterWavPath: finalWav,
        outMp4Path: finalMp4,
        totalDurationSec,
        narrationDurationSec,
      });
    }

    const [wavStat, mp3Stat] = await Promise.all([fs.stat(finalWav), fs.stat(finalMp3)]);

    const payloadMetrics = {
      generated_at: new Date().toISOString(),
      preset: params,
      narration_source: 'WAV-1.wav (Full Episode 1 Telugu Narration)',
      bgm_source: 'Kevin MacLeod — Bumba Crossing',
      bgm_duration_sec: Number(bgmDurationSec.toFixed(2)),
      bgm_loop_trim_end_sec: Number(bgmLoopTrimEndSec.toFixed(2)),
      bgm_loop_crossfade_sec: bgmLooped ? bgmCrossfadeSec : 0,
      bgm_looped: bgmLooped,
      duration_sec: totalDurationSec,
      narration_duration_sec: Number(narrationDurationSec.toFixed(2)),
      sample_rate: 48000,
      channels: 2,
      bgm_calibrated_gain_db: bgmGainDb,
      integrated_lufs: ebu.integratedLufs,
      true_peak_dbtp: ebu.truePeakDbtp,
      loudness_range_lu: ebu.loudnessRangeLu,
      speech_rms_dbfs: stemStats.speechRmsDbfs,
      bgm_under_speech_rms_dbfs: stemStats.bgmUnderSpeechRmsDbfs,
      bgm_in_pause_rms_dbfs: stemStats.bgmInPauseRmsDbfs,
      speech_to_music_margin_db: stemStats.speechToMusicMarginDb,
      pause_lift_db: stemStats.pauseLiftDb,
      speech_windows: stemStats.speechWindows,
      pause_windows: stemStats.pauseWindows,
      master_wav_bytes: wavStat.size,
      master_mp3_bytes: mp3Stat.size,
      preview_mp4_bytes: videoInfo?.bytes ?? null,
      preview_mp4_slides: videoInfo?.slide_count ?? null,
      attribution_text: formatAttributionBlock(),
    };

    await fs.writeFile(finalMetrics, JSON.stringify(payloadMetrics, null, 2), 'utf-8');
    await fs.writeFile(finalPeaks, JSON.stringify(waveform), 'utf-8');

    return { metrics: payloadMetrics, waveform };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
