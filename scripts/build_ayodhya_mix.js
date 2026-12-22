import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderEpisodeMix } from '../lib/audioMixRunner.js';
import { DEFAULT_MIX_PARAMS } from '../lib/audioMix.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const narrationPath = path.join(ROOT, 'public', 'assets', 'aistudio', 'WAV-1_3e48e4ff.wav');
const bgmPath = path.join(
  ROOT,
  'public',
  'assets',
  'aistudio',
  'Kevin_MacLeod_-_Bumba_Crossing_c435bd5f.mp3'
);
const outDir = path.join(ROOT, 'RAMAYANA FOR KIDS', 'ep1', 'output', 'audio');
const beatsDir = path.join(ROOT, 'RAMAYANA FOR KIDS', 'ep1', 'assets', 'beats');
const timelineCsvPath = path.join(outDir, 'timeline_synced.csv');

const { metrics } = await renderEpisodeMix({
  narrationPath,
  bgmPath,
  outDir,
  beatsDir,
  timelineCsvPath,
  rawParams: DEFAULT_MIX_PARAMS,
});

console.log('Full Episode 1 mix mastered successfully:');
console.log(JSON.stringify(metrics, null, 2));
