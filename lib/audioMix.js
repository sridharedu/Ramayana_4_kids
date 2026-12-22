export const DEFAULT_MIX_PARAMS = Object.freeze({
  bgmMarginDb: -22,
  pauseLiftDb: 6,
  fadeInSec: 1.0,
  fadeOutSec: 2.5,
  tailSec: 2.0,
  targetLufs: -14.0,
  truePeakDbtp: -1.5,
});

export const MIX_LIMITS = Object.freeze({
  bgmMarginDb: { min: -30, max: -14 },
  pauseLiftDb: { min: 0, max: 12 },
  fadeInSec: { min: 0.2, max: 5.0 },
  fadeOutSec: { min: 0.5, max: 6.0 },
  tailSec: { min: 0.5, max: 6.0 },
  targetLufs: { min: -16.0, max: -12.0 },
  truePeakDbtp: { min: -3.0, max: -1.0 },
});

export const BUMBA_CROSSING_CREDIT =
  'Bumba Crossing by Kevin MacLeod is licensed under a Creative Commons Attribution 4.0 license. https://creativecommons.org/licenses/by/4.0/';

export const IF_I_HAD_A_CHICKEN_CREDIT =
  'If I Had a Chicken by Kevin MacLeod is licensed under a Creative Commons Attribution 4.0 license. https://creativecommons.org/licenses/by/4.0/';

function clamp(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function sanitizeMixParams(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    bgmMarginDb: Number(
      clamp(src.bgmMarginDb, MIX_LIMITS.bgmMarginDb.min, MIX_LIMITS.bgmMarginDb.max, DEFAULT_MIX_PARAMS.bgmMarginDb).toFixed(1)
    ),
    pauseLiftDb: Number(
      clamp(src.pauseLiftDb, MIX_LIMITS.pauseLiftDb.min, MIX_LIMITS.pauseLiftDb.max, DEFAULT_MIX_PARAMS.pauseLiftDb).toFixed(1)
    ),
    fadeInSec: Number(
      clamp(src.fadeInSec, MIX_LIMITS.fadeInSec.min, MIX_LIMITS.fadeInSec.max, DEFAULT_MIX_PARAMS.fadeInSec).toFixed(2)
    ),
    fadeOutSec: Number(
      clamp(src.fadeOutSec, MIX_LIMITS.fadeOutSec.min, MIX_LIMITS.fadeOutSec.max, DEFAULT_MIX_PARAMS.fadeOutSec).toFixed(2)
    ),
    tailSec: Number(
      clamp(src.tailSec, MIX_LIMITS.tailSec.min, MIX_LIMITS.tailSec.max, DEFAULT_MIX_PARAMS.tailSec).toFixed(2)
    ),
    targetLufs: Number(
      clamp(src.targetLufs, MIX_LIMITS.targetLufs.min, MIX_LIMITS.targetLufs.max, DEFAULT_MIX_PARAMS.targetLufs).toFixed(1)
    ),
    truePeakDbtp: Number(
      clamp(src.truePeakDbtp, MIX_LIMITS.truePeakDbtp.min, MIX_LIMITS.truePeakDbtp.max, DEFAULT_MIX_PARAMS.truePeakDbtp).toFixed(1)
    ),
  };
}

export function dbToLinear(db) {
  const num = Number(db);
  if (!Number.isFinite(num)) return 1;
  return Math.pow(10, num / 20);
}

export function linearToDb(lin) {
  if (!Number.isFinite(lin) || lin <= 1e-9) return -96;
  return 20 * Math.log10(lin);
}

export function computeBgmBaseGainDb({
  narrationRmsDbfs,
  bgmRmsDbfs,
  targetMarginDb,
  pauseLiftDb,
}) {
  // desired BGM level during speech = narrationRmsDbfs + targetMarginDb (targetMarginDb is negative, e.g. -22)
  // During pauses we lift BGM by +pauseLiftDb, so base pre-sidechain level targets the pause level.
  const desiredPauseBgmDbfs = narrationRmsDbfs + targetMarginDb + pauseLiftDb;
  return Number((desiredPauseBgmDbfs - bgmRmsDbfs).toFixed(2));
}

export function parseTrailingSilenceStart(stderrText, totalDurSec) {
  const text = String(stderrText || '');
  const dur = Number(totalDurSec) || 0;
  if (dur <= 0) return dur;
  const re = /silence_start:\s*(\d+(?:\.\d+)?)\s*[\s\S]*?silence_end:\s*(\d+(?:\.\d+)?)/g;
  let match;
  let lastStart = null;
  while ((match = re.exec(text)) !== null) {
    const st = Number(match[1]);
    const en = Number(match[2]);
    if (Number.isFinite(st) && Number.isFinite(en) && en >= dur - 0.5 && st > dur * 0.6) {
      lastStart = st;
    }
  }
  return lastStart !== null ? Number(lastStart.toFixed(3)) : dur;
}

export function buildSlideScheduleFromCsv({
  rows = [],
  availableFiles = [],
  totalDurationSec,
  narrationDurationSec = null,
}) {
  const dur = Math.max(2, Number(totalDurationSec) || 317.57);
  const availSet = new Set(availableFiles);
  const validRows = (Array.isArray(rows) ? rows : []).filter(
    (r) => r && r.image_file && (availSet.size === 0 || availSet.has(r.image_file))
  );

  if (validRows.length === 0) {
    const fallback = availableFiles.filter((f) => /\.(png|jpg|jpeg|webp)$/i.test(f)).sort();
    if (fallback.length === 0) return [];
    const perSlide = dur / fallback.length;
    return fallback.map((file, idx) => ({
      file,
      durationSec: Number((idx === fallback.length - 1 ? dur - perSlide * (fallback.length - 1) : perSlide).toFixed(4)),
    }));
  }

  // Collapse any mid-card gaps between consecutive beats so continuous narration stays cue-synced
  let collapsedCursor = 0;
  const rawDurations = [];
  for (let i = 0; i < validRows.length; i++) {
    const row = validRows[i];
    const start = Number(row.start_sec);
    const end = Number(row.end_sec);
    const rowDur = Number(row.duration_sec);
    let d = Number.isFinite(rowDur) && rowDur > 0 ? rowDur : end - start;
    if (!Number.isFinite(d) || d <= 0) d = 1;
    rawDurations.push(d);
    collapsedCursor += d;
  }

  const targetNarr = Number.isFinite(Number(narrationDurationSec)) && Number(narrationDurationSec) > 0
    ? Number(narrationDurationSec)
    : Math.min(dur, collapsedCursor);
  const scale = collapsedCursor > 0 ? targetNarr / collapsedCursor : 1;

  const schedule = validRows.map((row, idx) => ({
    file: row.image_file,
    durationSec: Number(Math.max(0.25, rawDurations[idx] * scale).toFixed(4)),
  }));

  // Extend the final slide through the ending BGM tail so audio and video end together
  const sumBeforeLast = schedule.slice(0, -1).reduce((acc, s) => acc + s.durationSec, 0);
  const lastDur = Math.max(0.5, dur - sumBeforeLast);
  schedule[schedule.length - 1].durationSec = Number(lastDur.toFixed(4));
  return schedule;
}

export function buildFilterGraph({
  totalDurationSec,
  fadeInSec = DEFAULT_MIX_PARAMS.fadeInSec,
  fadeOutSec = DEFAULT_MIX_PARAMS.fadeOutSec,
  bgmGainDb = -16,
  pauseLiftDb = DEFAULT_MIX_PARAMS.pauseLiftDb,
  sidechainThreshold = 0.032,
  sidechainAttackMs = 28,
  sidechainReleaseMs = 420,
  emitStems = false,
  bgmDurationSec = 0,
  bgmLoopTrimEndSec = 0,
  bgmCrossfadeSec = 3.0,
}) {
  const dur = Math.max(1, Number(totalDurationSec) || 1);
  const fIn = Math.min(dur * 0.25, Math.max(0.05, Number(fadeInSec) || 1.0));
  const fOut = Math.min(dur * 0.4, Math.max(0.1, Number(fadeOutSec) || 2.5));
  const fadeOutStart = Math.max(0, dur - fOut).toFixed(3);
  const gainLin = dbToLinear(bgmGainDb).toFixed(6);

  const voxSplit = emitStems ? 'asplit=3[vox_mix][vox_sc][vox_stem]' : 'asplit=2[vox_mix][vox_sc]';
  const voxChain = [
    `[0:a]aresample=48000`,
    `aformat=channel_layouts=stereo`,
    `highpass=f=80`,
    `apad=whole_dur=${dur.toFixed(3)}`,
    `atrim=0:${dur.toFixed(3)}`,
    `asetpts=PTS-STARTPTS`,
    voxSplit,
  ].join(',');

  const rawBgmDur = Number(bgmDurationSec) || 0;
  const loopEnd = bgmLoopTrimEndSec > 2 && rawBgmDur > 0 ? Math.min(rawBgmDur, bgmLoopTrimEndSec) : rawBgmDur;
  const xf = loopEnd > 6 ? Math.min(Math.max(0.5, Number(bgmCrossfadeSec) || 3.0), loopEnd * 0.1) : 0;
  const needsLoop = loopEnd > 0 && loopEnd < dur - 0.05;

  let bgmBaseChain;
  if (needsLoop) {
    const step = Math.max(1, loopEnd - xf);
    const passes = Math.max(2, Math.ceil((dur - xf) / step));
    const labels = Array.from({ length: passes }, (_, i) => `[b${i}]`).join('');
    const parts = [
      `[1:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${loopEnd.toFixed(3)},asetpts=PTS-STARTPTS,asplit=${passes}${labels}`,
    ];
    let prev = '[b0]';
    for (let i = 1; i < passes; i++) {
      const outLbl = i === passes - 1 ? '[bgm_looped]' : `[bx${i}]`;
      if (xf > 0) {
        parts.push(`${prev}[b${i}]acrossfade=d=${xf.toFixed(3)}:c1=tri:c2=tri${outLbl}`);
      } else {
        parts.push(`${prev}[b${i}]concat=n=2:v=0:a=1${outLbl}`);
      }
      prev = outLbl;
    }
    parts.push(
      `[bgm_looped]atrim=0:${dur.toFixed(3)},asetpts=PTS-STARTPTS,volume=${gainLin},afade=t=in:st=0:d=${fIn.toFixed(3)},afade=t=out:st=${fadeOutStart}:d=${fOut.toFixed(3)}[bgm_pre]`
    );
    bgmBaseChain = parts.join(';');
  } else {
    bgmBaseChain = `${[
      `[1:a]aresample=48000`,
      `aformat=channel_layouts=stereo`,
      `atrim=0:${dur.toFixed(3)}`,
      `asetpts=PTS-STARTPTS`,
      `volume=${gainLin}`,
      `afade=t=in:st=0:d=${fIn.toFixed(3)}`,
      `afade=t=out:st=${fadeOutStart}:d=${fOut.toFixed(3)}`,
    ].join(',')}[bgm_pre]`;
  }

  let duckChain;
  if (pauseLiftDb > 0.25) {
    const ratio = Math.min(12, Math.max(2, Number((1 + pauseLiftDb * 0.55).toFixed(2))));
    duckChain = `[bgm_pre][vox_sc]sidechaincompress=threshold=${sidechainThreshold}:ratio=${ratio}:attack=${sidechainAttackMs}:release=${sidechainReleaseMs}:knee=2.8:detection=rms[bgm_duck]`;
  } else {
    duckChain = `[vox_sc]anullsink;[bgm_pre]anull[bgm_duck]`;
  }

  const mixChain = emitStems
    ? `[bgm_duck]asplit=2[bgm_for_mix][bgm_stem];[vox_mix][bgm_for_mix]amix=inputs=2:duration=first:normalize=0:dropout_transition=0[mix_raw]`
    : `[vox_mix][bgm_duck]amix=inputs=2:duration=first:normalize=0:dropout_transition=0[mix_raw]`;

  return `${voxChain};${bgmBaseChain};${duckChain};${mixChain}`;
}

export function parseLoudnormJson(stderrText) {
  const text = String(stderrText || '');
  const matches = text.match(/\{[^{}]*"input_i"[^{}]*\}/g);
  if (!matches || matches.length === 0) return null;
  try {
    const raw = JSON.parse(matches[matches.length - 1]);
    const parsed = {
      input_i: Number(raw.input_i),
      input_tp: Number(raw.input_tp),
      input_lra: Number(raw.input_lra),
      input_thresh: Number(raw.input_thresh),
      target_offset: Number(raw.target_offset),
    };
    if (Object.values(parsed).some((v) => !Number.isFinite(v))) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function parseEbur128Summary(stderrText) {
  const text = String(stderrText || '');
  const iMatch = text.match(/Integrated loudness:[\s\S]*?I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/);
  const lraMatch = text.match(/Loudness range:[\s\S]*?LRA:\s*(\d+(?:\.\d+)?)\s*LU/);
  const tpMatch = text.match(/True peak:[\s\S]*?Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/);
  if (!iMatch) return null;
  return {
    integratedLufs: Number(iMatch[1]),
    loudnessRangeLu: lraMatch ? Number(lraMatch[1]) : null,
    truePeakDbtp: tpMatch ? Number(tpMatch[1]) : null,
  };
}

export function buildTwoPassLoudnormFilter(measured, targetLufs = -14.0, truePeakDbtp = -1.5) {
  if (!measured) {
    return `loudnorm=I=${Number(targetLufs).toFixed(1)}:TP=${Number(truePeakDbtp).toFixed(1)}:LRA=11`;
  }
  return [
    `loudnorm=I=${Number(targetLufs).toFixed(1)}`,
    `TP=${Number(truePeakDbtp).toFixed(1)}`,
    `LRA=11`,
    `measured_I=${measured.input_i.toFixed(2)}`,
    `measured_TP=${measured.input_tp.toFixed(2)}`,
    `measured_LRA=${measured.input_lra.toFixed(2)}`,
    `measured_thresh=${measured.input_thresh.toFixed(2)}`,
    `offset=${measured.target_offset.toFixed(2)}`,
    `linear=true`,
    `print_format=json`,
  ].join(':');
}

export function downsamplePeaks(floatSamples, bucketCount = 160) {
  if (!floatSamples || floatSamples.length === 0 || bucketCount <= 0) return [];
  const total = floatSamples.length;
  const count = Math.min(bucketCount, total);
  const blockSize = total / count;
  const raw = new Array(count);
  let maxPeak = 1e-6;

  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * blockSize);
    const end = Math.min(total, Math.max(start + 1, Math.floor((i + 1) * blockSize)));
    let peak = 0;
    for (let j = start; j < end; j++) {
      const a = Math.abs(floatSamples[j]);
      if (a > peak) peak = a;
    }
    raw[i] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  return raw.map((p) => Number((p / maxPeak).toFixed(3)));
}

export function computeSpeechPauseStats(voxSamples, bgmSamples, sampleRate, narrationDurationSec) {
  const winSec = 0.05; // 50ms analysis window
  const winLen = Math.max(1, Math.floor(sampleRate * winSec));
  const narrationEndSample = Math.min(
    voxSamples.length,
    Math.floor((narrationDurationSec || voxSamples.length / sampleRate) * sampleRate)
  );
  const totalWindows = Math.floor(narrationEndSample / winLen);

  let voxSumSqSpeech = 0;
  let bgmSumSqSpeech = 0;
  let speechWindows = 0;

  let bgmSumSqPause = 0;
  let pauseWindows = 0;

  const speechThresholdLinear = dbToLinear(-32);
  const pauseCeilingLinear = dbToLinear(-40);
  // Skip very first 1.0s fade-in and very last 0.5s before tail for steady-state RMS measurement
  const startWin = Math.min(totalWindows, Math.floor(1.0 / winSec));
  const endWin = Math.max(startWin, totalWindows - Math.floor(0.5 / winSec));

  for (let w = startWin; w < endWin; w++) {
    const s = w * winLen;
    let vSq = 0;
    let bSq = 0;
    for (let i = s; i < s + winLen; i++) {
      const v = voxSamples[i] || 0;
      const b = bgmSamples[i] || 0;
      vSq += v * v;
      bSq += b * b;
    }
    const vRms = Math.sqrt(vSq / winLen);
    if (vRms >= speechThresholdLinear) {
      voxSumSqSpeech += vSq / winLen;
      bgmSumSqSpeech += bSq / winLen;
      speechWindows++;
    } else if (vRms <= pauseCeilingLinear) {
      bgmSumSqPause += bSq / winLen;
      pauseWindows++;
    }
  }

  const speechRmsDbfs = speechWindows > 0 ? linearToDb(Math.sqrt(voxSumSqSpeech / speechWindows)) : -96;
  const bgmUnderSpeechRmsDbfs =
    speechWindows > 0 ? linearToDb(Math.sqrt(bgmSumSqSpeech / speechWindows)) : -96;
  const bgmInPauseRmsDbfs =
    pauseWindows > 0 ? linearToDb(Math.sqrt(bgmSumSqPause / pauseWindows)) : bgmUnderSpeechRmsDbfs;

  return {
    speechWindows,
    pauseWindows,
    speechRmsDbfs: Number(speechRmsDbfs.toFixed(2)),
    bgmUnderSpeechRmsDbfs: Number(bgmUnderSpeechRmsDbfs.toFixed(2)),
    bgmInPauseRmsDbfs: Number(bgmInPauseRmsDbfs.toFixed(2)),
    speechToMusicMarginDb: Number((speechRmsDbfs - bgmUnderSpeechRmsDbfs).toFixed(2)),
    pauseLiftDb: Number((bgmInPauseRmsDbfs - bgmUnderSpeechRmsDbfs).toFixed(2)),
  };
}

export function computeEnvelopePeaks(samples, sampleRate, bucketCount = 160) {
  if (!samples || samples.length === 0 || bucketCount <= 0) return [];
  const total = samples.length;
  const count = Math.min(bucketCount, total);
  const blockSize = total / count;
  const rmsArr = new Array(count);
  let maxRms = 1e-6;
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * blockSize);
    const end = Math.min(total, Math.max(start + 1, Math.floor((i + 1) * blockSize)));
    let sq = 0;
    for (let j = start; j < end; j++) {
      const x = samples[j];
      sq += x * x;
    }
    const rms = Math.sqrt(sq / (end - start));
    rmsArr[i] = rms;
    if (rms > maxRms) maxRms = rms;
  }
  return rmsArr.map((r) => Number((r / maxRms).toFixed(3)));
}

export function formatAttributionBlock() {
  return [
    'Music Attribution:',
    BUMBA_CROSSING_CREDIT,
    IF_I_HAD_A_CHICKEN_CREDIT,
  ].join('\n');
}
