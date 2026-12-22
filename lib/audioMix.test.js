import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MIX_PARAMS,
  sanitizeMixParams,
  dbToLinear,
  linearToDb,
  computeBgmBaseGainDb,
  parseTrailingSilenceStart,
  buildSlideScheduleFromCsv,
  buildFilterGraph,
  parseLoudnormJson,
  parseEbur128Summary,
  buildTwoPassLoudnormFilter,
  downsamplePeaks,
  computeSpeechPauseStats,
  formatAttributionBlock,
} from './audioMix.js';

test('sanitizeMixParams clamps out-of-range values and falls back on NaN', () => {
  const safe = sanitizeMixParams({
    bgmMarginDb: -99,
    pauseLiftDb: 'bad',
    fadeInSec: 12,
    fadeOutSec: 0.01,
    tailSec: 3.256,
  });
  assert.equal(safe.bgmMarginDb, -30);
  assert.equal(safe.pauseLiftDb, DEFAULT_MIX_PARAMS.pauseLiftDb);
  assert.equal(safe.fadeInSec, 5);
  assert.equal(safe.fadeOutSec, 0.5);
  assert.equal(safe.tailSec, 3.26);
  assert.equal(safe.targetLufs, -14);
});

test('dbToLinear and linearToDb invert cleanly', () => {
  assert.ok(Math.abs(dbToLinear(0) - 1) < 1e-6);
  assert.ok(Math.abs(dbToLinear(-6) - 0.501187) < 1e-4);
  assert.ok(Math.abs(linearToDb(dbToLinear(-22)) - -22) < 1e-4);
});

test('computeBgmBaseGainDb sets pause target above speech target', () => {
  const gainDb = computeBgmBaseGainDb({
    narrationRmsDbfs: -16,
    bgmRmsDbfs: -16,
    targetMarginDb: -22,
    pauseLiftDb: 6,
  });
  // Speech target = -38 dBFS, pause target = -32 dBFS, from -16 dBFS => -16 dB gain
  assert.equal(gainDb, -16);
});

test('buildFilterGraph builds valid stereo 48kHz sidechain ducking and static chains', () => {
  const ducked = buildFilterGraph({
    totalDurationSec: 93.29,
    fadeInSec: 1,
    fadeOutSec: 2.5,
    bgmGainDb: -16,
    pauseLiftDb: 6,
  });
  assert.match(ducked, /aresample=48000/);
  assert.match(ducked, /highpass=f=80/);
  assert.match(ducked, /sidechaincompress=/);
  assert.match(ducked, /afade=t=out:st=90\.790:d=2\.500\[bgm_pre\]/);
  assert.doesNotMatch(ducked, /,\[bgm_pre\]/);
  assert.match(ducked, /normalize=0/);

  const stems = buildFilterGraph({
    totalDurationSec: 93.29,
    bgmGainDb: -16,
    pauseLiftDb: 6,
    emitStems: true,
  });
  assert.match(stems, /asplit=3\[vox_mix\]\[vox_sc\]\[vox_stem\]/);
  assert.match(stems, /\[bgm_duck\]asplit=2\[bgm_for_mix\]\[bgm_stem\]/);
  assert.match(stems, /\[vox_mix\]\[bgm_for_mix\]amix=/);

  const flat = buildFilterGraph({
    totalDurationSec: 93.29,
    bgmGainDb: -22,
    pauseLiftDb: 0,
  });
  assert.match(flat, /anullsink/);
  assert.doesNotMatch(flat, /sidechaincompress/);
});

test('parseLoudnormJson and buildTwoPassLoudnormFilter handle FFmpeg output', () => {
  const stderr = `
[Parsed_loudnorm_0 @ 0x1]
{
  "input_i" : "-14.82",
  "input_tp" : "-1.12",
  "input_lra" : "4.90",
  "input_thresh" : "-25.30",
  "target_offset" : "0.18"
}`;
  const measured = parseLoudnormJson(stderr);
  assert.equal(measured.input_i, -14.82);
  assert.equal(measured.target_offset, 0.18);
  const f = buildTwoPassLoudnormFilter(measured, -14, -1.5);
  assert.match(f, /linear=true/);
  assert.match(f, /measured_I=-14\.82/);
});

test('parseEbur128Summary reads integrated loudness and LRA', () => {
  const out = `
[Parsed_ebur128_0 @ 0x1] Summary:
  Integrated loudness:
    I:         -14.1 LUFS
    Threshold: -24.6 LUFS
  Loudness range:
    LRA:         4.7 LU
  True peak:
    Peak:       -1.5 dBFS
`;
  const summary = parseEbur128Summary(out);
  assert.equal(summary.integratedLufs, -14.1);
  assert.equal(summary.loudnessRangeLu, 4.7);
  assert.equal(summary.truePeakDbtp, -1.5);
});

test('downsamplePeaks normalizes to 0..1 and respects bucket count', () => {
  const peaks = downsamplePeaks([0, 0.25, -0.5, 1.0, 0.1, -0.2, 0.0, 0.5], 4);
  assert.equal(peaks.length, 4);
  assert.equal(peaks[1], 1);
  assert.equal(peaks[3], 0.5);
});

test('computeSpeechPauseStats measures speech-to-music margin and pause lift', () => {
  const sr = 1000;
  const total = sr * 4;
  const vox = new Float32Array(total);
  const bgm = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const isSpeech = i >= 1000 && i < 2000;
    vox[i] = isSpeech ? 0.2 : 0.0;
    bgm[i] = isSpeech ? 0.016 : 0.032; // ~6 dB lift during pause
  }
  const stats = computeSpeechPauseStats(vox, bgm, sr, 4);
  assert.ok(stats.speechWindows > 10);
  assert.ok(stats.pauseWindows > 10);
  assert.ok(Math.abs(stats.pauseLiftDb - 6.02) < 0.25);
  assert.ok(stats.speechToMusicMarginDb > 21 && stats.speechToMusicMarginDb < 23);
});

test('formatAttributionBlock includes exact CC BY 4.0 credits for both tracks', () => {
  const text = formatAttributionBlock();
  assert.match(text, /Bumba Crossing by Kevin MacLeod/);
  assert.match(text, /If I Had a Chicken by Kevin MacLeod/);
  assert.match(text, /creativecommons\.org\/licenses\/by\/4\.0\//);
});

test('parseTrailingSilenceStart finds tail silence near end of BGM', () => {
  const stderr = `
[silencedetect @ 0x1] silence_start: 12.1
[silencedetect @ 0x1] silence_end: 12.5 | silence_duration: 0.4
[silencedetect @ 0x1] silence_start: 272.624
[silencedetect @ 0x1] silence_end: 276.976 | silence_duration: 4.35215
`;
  assert.equal(parseTrailingSilenceStart(stderr, 277.0), 272.624);
  assert.equal(parseTrailingSilenceStart('no silence here', 277.0), 277.0);
});

test('buildFilterGraph loops shorter BGM seamlessly with acrossfade', () => {
  const looped = buildFilterGraph({
    totalDurationSec: 317.57,
    bgmDurationSec: 277.0,
    bgmLoopTrimEndSec: 272.6,
    bgmCrossfadeSec: 3.0,
    bgmGainDb: -16,
    pauseLiftDb: 6,
  });
  assert.match(looped, /atrim=0:272\.600/);
  assert.match(looped, /asplit=2\[b0\]\[b1\]/);
  assert.match(looped, /acrossfade=d=3\.000:c1=tri:c2=tri\[bgm_looped\]/);
  assert.match(looped, /\[bgm_looped\]atrim=0:317\.570/);
});

test('buildSlideScheduleFromCsv collapses mid-card gaps and extends tail', () => {
  const schedule = buildSlideScheduleFromCsv({
    rows: [
      { image_file: 'b1.png', start_sec: '0.00', end_sec: '10.00', duration_sec: '10.00' },
      { image_file: 'b2.png', start_sec: '15.00', end_sec: '25.00', duration_sec: '10.00' },
    ],
    availableFiles: ['b1.png', 'b2.png'],
    totalDurationSec: 22.0,
    narrationDurationSec: 20.0,
  });
  assert.equal(schedule.length, 2);
  assert.equal(schedule[0].file, 'b1.png');
  assert.equal(schedule[0].durationSec, 10.0);
  assert.equal(schedule[1].durationSec, 12.0);
});

