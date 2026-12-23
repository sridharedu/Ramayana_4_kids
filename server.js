import express from 'express';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleEpisodePayload, parseCsv, parseSrt } from './lib/episode.js';
import { DEFAULT_MIX_PARAMS, formatAttributionBlock, sanitizeMixParams } from './lib/audioMix.js';
import { MIX_OUTPUT_FILES, renderEpisodeMix } from './lib/audioMixRunner.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const ROOT = __dirname;
const DEFAULT_EP_DIR = path.join(ROOT, 'RAMAYANA FOR KIDS', 'ep1');
function resolveEpisodeDir() {
  const envVal = String(process.env.EPISODE_DIR || '').trim();
  if (envVal) {
    const candidate = path.resolve(ROOT, envVal);
    if (fsSync.existsSync(path.join(candidate, 'episode.json'))) {
      return candidate;
    }
  }
  return DEFAULT_EP_DIR;
}
const EP_DIR = resolveEpisodeDir();
const PUBLIC_DIR = path.join(ROOT, 'public');
const SHARED_ASSETS_DIR = path.join(ROOT, 'storybook', 'shared_assets');
const SHARED_MUSIC_DIR = path.join(ROOT, 'storybook', 'shared_audio', 'music');
const SHARED_SFX_DIR = path.join(ROOT, 'storybook', 'shared_audio', 'sfx');
const GRAIN_DIR = path.join(ROOT, 'assets', 'textures', 'film_grain_pack');
const BEATS_DIR = path.join(EP_DIR, 'assets', 'beats');
const SEGMENTS_DIR = path.join(EP_DIR, 'output', 'segments');
const VALIDATION_DIR = path.join(EP_DIR, 'output', 'validation');
const EP_OUT_DIR = path.join(EP_DIR, 'output');
const EP_AUDIO_OUT_DIR = path.join(EP_OUT_DIR, 'audio');
const MASTER_4K_FILENAME = 'bala_kanda_ep01_4k_60fps.mp4';
const ALLOWED_OUTPUT_FILES = new Set([MASTER_4K_FILENAME]);
const MIX_NARRATION_PATH = path.join(PUBLIC_DIR, 'assets', 'aistudio', 'WAV-1_3e48e4ff.wav');
const MIX_BGM_PATH = path.join(
  PUBLIC_DIR,
  'assets',
  'aistudio',
  'Kevin_MacLeod_-_Bumba_Crossing_c435bd5f.mp3'
);
const TIMELINE_SYNCED_CSV_PATH = path.join(EP_AUDIO_OUT_DIR, 'timeline_synced.csv');
const MIX_NARRATION_URL = '/assets/aistudio/WAV-1_3e48e4ff.wav';
const MIX_BGM_URL = '/assets/aistudio/Kevin_MacLeod_-_Bumba_Crossing_c435bd5f.mp3';
const ALLOWED_MIX_FILES = new Set([
  MIX_OUTPUT_FILES.wav,
  MIX_OUTPUT_FILES.mp3,
  MIX_OUTPUT_FILES.mp4,
]);

let mixRenderInFlight = false;
const render4kState = {
  status: 'idle', // 'idle' | 'running' | 'done' | 'error'
  completed: 0,
  total: 47,
  lastLine: '',
  error: null,
  startedAt: null,
  finishedAt: null,
};

function getRender4kStatusPayload() {
  const master4kPath = path.join(EP_OUT_DIR, MASTER_4K_FILENAME);
  let exists = false;
  let bytes = null;
  let mtime = null;
  try {
    const st = fsSync.statSync(master4kPath);
    if (st.isFile()) {
      exists = true;
      bytes = st.size;
      mtime = String(Math.floor(st.mtimeMs));
    }
  } catch {
    exists = false;
  }
  return {
    ...render4kState,
    exists,
    bytes,
    download_4k_url: exists ? `/output/${MASTER_4K_FILENAME}?download=1&v=${mtime}` : null,
    percent: render4kState.total > 0 ? Math.min(100, Math.round((render4kState.completed / render4kState.total) * 100)) : 0,
  };
}

function startBackground4kRender() {
  if (render4kState.status === 'running') {
    return getRender4kStatusPayload();
  }
  render4kState.status = 'running';
  render4kState.completed = 0;
  render4kState.total = 47;
  render4kState.lastLine = 'Starting 4K 60fps render...';
  render4kState.error = null;
  render4kState.startedAt = new Date().toISOString();
  render4kState.finishedAt = null;

  const masterWavPath = path.join(EP_AUDIO_OUT_DIR, MIX_OUTPUT_FILES.wav);
  const runVideo = () => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'render_ep1_4k60.js'), '--clean'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const onChunk = (buf) => {
      const text = String(buf || '');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        render4kState.lastLine = trimmed;
        const m = trimmed.match(/^\[done\s+(\d+)\/(\d+)\]/);
        if (m) {
          render4kState.completed = Number(m[1]);
          render4kState.total = Number(m[2]);
        }
      }
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    child.on('error', (err) => {
      render4kState.status = 'error';
      render4kState.error = err.message;
      render4kState.finishedAt = new Date().toISOString();
    });
    child.on('close', (code) => {
      if (code === 0) {
        render4kState.status = 'done';
        render4kState.completed = render4kState.total;
        render4kState.finishedAt = new Date().toISOString();
      } else {
        render4kState.status = 'error';
        render4kState.error = render4kState.lastLine || `Render exited with code ${code}`;
        render4kState.finishedAt = new Date().toISOString();
      }
    });
  };

  if (!fsSync.existsSync(masterWavPath)) {
    render4kState.lastLine = 'Mastering 48 kHz WAV audio first...';
    const audioChild = spawn(process.execPath, [path.join(ROOT, 'scripts', 'build_ayodhya_mix.js')], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    audioChild.on('error', (err) => {
      render4kState.status = 'error';
      render4kState.error = `Audio master failed: ${err.message}`;
      render4kState.finishedAt = new Date().toISOString();
    });
    audioChild.on('close', (code) => {
      if (code !== 0) {
        render4kState.status = 'error';
        render4kState.error = `Audio master exited with code ${code}`;
        render4kState.finishedAt = new Date().toISOString();
        return;
      }
      runVideo();
    });
  } else {
    runVideo();
  }

  return getRender4kStatusPayload();
}

async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function listFilesSafe(dirPath, predicate = () => true) {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries.filter((e) => e.isFile() && predicate(e.name)).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

async function loadEpisodePayload() {
  const episode = await readJsonSafe(path.join(EP_DIR, 'episode.json'));
  if (!episode) {
    throw new Error('episode.json not found in episode directory');
  }

  const syncedCsvPath = path.join(EP_DIR, 'output', 'audio', 'timeline_synced.csv');
  const fallbackCsvPath = path.join(EP_DIR, 'timeline.csv');
  const csvPath = fsSync.existsSync(syncedCsvPath) ? syncedCsvPath : fallbackCsvPath;
  const csvRaw = await fs.readFile(csvPath, 'utf-8');
  const rows = parseCsv(csvRaw);

  const [
    insertedCards,
    audioMetrics,
    beatFiles,
    segmentFiles,
    musicFiles,
    sfxFiles,
    validationFiles,
    grainFiles,
    sharedAssetFiles,
  ] = await Promise.all([
    readJsonSafe(path.join(EP_DIR, 'output', 'audio', 'inserted_cards.json'), []),
    readJsonSafe(path.join(EP_DIR, 'output', 'audio', 'audio_mix_metrics.json'), null),
    listFilesSafe(BEATS_DIR, (f) => /\.(png|jpg|jpeg|webp)$/i.test(f)),
    listFilesSafe(SEGMENTS_DIR, (f) => /\.mp4$/i.test(f)),
    listFilesSafe(SHARED_MUSIC_DIR, (f) => /\.wav$/i.test(f)),
    listFilesSafe(SHARED_SFX_DIR, (f) => /\.wav$/i.test(f)),
    listFilesSafe(VALIDATION_DIR, (f) => /\.(png|jpg|jpeg|webp)$/i.test(f)),
    listFilesSafe(GRAIN_DIR, (f) => /\.png$/i.test(f)),
    listFilesSafe(SHARED_ASSETS_DIR, (f) => /\.(png|jpg|jpeg|webp)$/i.test(f)),
  ]);

  return assembleEpisodePayload({
    episode,
    rows,
    insertedCards: insertedCards || [],
    audioMetrics,
    beatFiles,
    segmentFiles,
    musicFiles,
    sfxFiles,
    validationFiles,
    grainFiles,
    sharedAssetFiles,
    hasNarrationWav: fsSync.existsSync(path.join(EP_DIR, 'assets', 'audio', 'narration.wav')),
    hasMasterAudioWav: fsSync.existsSync(path.join(EP_DIR, 'output', 'audio', 'master_audio.wav')),
  });
}

const app = express();
app.disable('x-powered-by');
app.use(express.json());

// Static mounts matching original _StorybookServer path mapping
app.use('/beats', express.static(BEATS_DIR));
app.use('/shared', express.static(SHARED_ASSETS_DIR));
app.use('/audio/music', express.static(SHARED_MUSIC_DIR));
app.use('/audio/sfx', express.static(SHARED_SFX_DIR));
app.use('/segments', express.static(SEGMENTS_DIR));
app.use('/validation', express.static(VALIDATION_DIR));
app.use('/grain', express.static(GRAIN_DIR));
app.use(express.static(PUBLIC_DIR));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.get('/api/episode', async (_req, res) => {
  try {
    const payload = await loadEpisodePayload();
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load episode data' });
  }
});

app.get('/api/attribution', async (_req, res) => {
  try {
    const epAttr = path.join(EP_DIR, 'input', 'ATTRIBUTION.md');
    const sharedAttr = path.join(ROOT, 'storybook', 'shared_audio', 'ATTRIBUTION.md');
    const target = fsSync.existsSync(epAttr) ? epAttr : sharedAttr;
    const text = await fs.readFile(target, 'utf-8');
    res.type('text/plain').send(text);
  } catch {
    res.status(404).type('text/plain').send('No attribution file found.');
  }
});

app.get('/api/script', async (_req, res) => {
  try {
    const scriptPath = path.join(EP_DIR, 'input', 'production_script.txt');
    const text = await fs.readFile(scriptPath, 'utf-8');
    res.type('text/plain').send(text);
  } catch {
    res.status(404).type('text/plain').send('Production script not found.');
  }
});

app.get('/api/captions', async (req, res) => {
  try {
    const srtPath = path.join(EP_DIR, 'output', 'audio', 'captions_te.srt');
    const text = await fs.readFile(srtPath, 'utf-8');
    if (req.query.format === 'json') {
      return res.json({ cues: parseSrt(text) });
    }
    return res.type('text/plain').send(text);
  } catch {
    return res.status(404).json({ error: 'Captions not found.' });
  }
});

async function loadAudioMixPayload() {
  const [metrics, waveform] = await Promise.all([
    readJsonSafe(path.join(EP_AUDIO_OUT_DIR, MIX_OUTPUT_FILES.metrics), null),
    readJsonSafe(path.join(EP_AUDIO_OUT_DIR, MIX_OUTPUT_FILES.peaks), null),
  ]);
  const wavExists = fsSync.existsSync(path.join(EP_AUDIO_OUT_DIR, MIX_OUTPUT_FILES.wav));
  const mp3Exists = fsSync.existsSync(path.join(EP_AUDIO_OUT_DIR, MIX_OUTPUT_FILES.mp3));
  const mp4Exists = fsSync.existsSync(path.join(EP_AUDIO_OUT_DIR, MIX_OUTPUT_FILES.mp4));
  const master4kPath = path.join(EP_OUT_DIR, MASTER_4K_FILENAME);
  let master4kBytes = null;
  let master4kMtime = null;
  try {
    const st = await fs.stat(master4kPath);
    if (st.isFile()) {
      master4kBytes = st.size;
      master4kMtime = String(Math.floor(st.mtimeMs));
    }
  } catch {
    master4kBytes = null;
  }
  const master4kExists = master4kBytes !== null;
  const ver = metrics?.generated_at ? encodeURIComponent(metrics.generated_at) : String(Date.now());
  const ver4k = master4kMtime || ver;
  return {
    ready: Boolean(metrics && wavExists && mp3Exists),
    default_preset: DEFAULT_MIX_PARAMS,
    episode_full_duration_sec: 327.57,
    sources: {
      narration_url: fsSync.existsSync(MIX_NARRATION_PATH) ? MIX_NARRATION_URL : null,
      bgm_url: fsSync.existsSync(MIX_BGM_PATH) ? MIX_BGM_URL : null,
      master_wav_url: wavExists ? `/audio/mix/${MIX_OUTPUT_FILES.wav}?v=${ver}` : null,
      master_mp3_url: mp3Exists ? `/audio/mix/${MIX_OUTPUT_FILES.mp3}?v=${ver}` : null,
      preview_mp4_url: mp4Exists ? `/audio/mix/${MIX_OUTPUT_FILES.mp4}?v=${ver}` : null,
      master_4k_url: master4kExists ? `/output/${MASTER_4K_FILENAME}?v=${ver4k}` : null,
      download_wav_url: wavExists ? `/audio/mix/${MIX_OUTPUT_FILES.wav}?download=1&v=${ver}` : null,
      download_mp3_url: mp3Exists ? `/audio/mix/${MIX_OUTPUT_FILES.mp3}?download=1&v=${ver}` : null,
      download_mp4_url: mp4Exists ? `/audio/mix/${MIX_OUTPUT_FILES.mp4}?download=1&v=${ver}` : null,
      download_4k_url: master4kExists ? `/output/${MASTER_4K_FILENAME}?download=1&v=${ver4k}` : null,
    },
    master_4k_bytes: master4kBytes,
    master_4k_filename: master4kExists ? MASTER_4K_FILENAME : null,
    metrics,
    waveform,
    attribution_text: metrics?.attribution_text || formatAttributionBlock(),
  };
}

app.get('/output/:filename', (req, res) => {
  const filename = String(req.params.filename || '');
  if (!ALLOWED_OUTPUT_FILES.has(filename)) {
    return res.status(404).send('Output file not found.');
  }
  const fullPath = path.join(EP_OUT_DIR, filename);
  if (!fsSync.existsSync(fullPath)) {
    return res.status(404).send('4K master video not generated yet.');
  }
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  }
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-store');
  return res.sendFile(fullPath);
});

app.get('/audio/mix/:filename', (req, res) => {
  const filename = String(req.params.filename || '');
  if (!ALLOWED_MIX_FILES.has(filename)) {
    return res.status(404).send('Audio file not found.');
  }
  const fullPath = path.join(EP_AUDIO_OUT_DIR, filename);
  if (!fsSync.existsSync(fullPath)) {
    return res.status(404).send('Mastered audio file not generated yet.');
  }
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.sendFile(fullPath);
});

app.get('/api/audio-mix', async (_req, res) => {
  try {
    const payload = await loadAudioMixPayload();
    return res.json(payload);
  } catch (err) {
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load audio mix data.',
    });
  }
});

app.post('/api/audio-mix/render', async (req, res) => {
  if (mixRenderInFlight) {
    return res.status(409).json({ error: 'A mix render is already in progress. Please wait.' });
  }
  mixRenderInFlight = true;
  try {
    const params = sanitizeMixParams(req.body || {});
    await renderEpisodeMix({
      narrationPath: MIX_NARRATION_PATH,
      bgmPath: MIX_BGM_PATH,
      outDir: EP_AUDIO_OUT_DIR,
      beatsDir: BEATS_DIR,
      timelineCsvPath: TIMELINE_SYNCED_CSV_PATH,
      rawParams: params,
    });
    const payload = await loadAudioMixPayload();
    return res.json(payload);
  } catch (err) {
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to render mastered mix.',
    });
  } finally {
    mixRenderInFlight = false;
  }
});

app.get('/api/render-4k/status', (_req, res) => {
  return res.json(getRender4kStatusPayload());
});

app.post('/api/render-4k', (_req, res) => {
  return res.json(startBackground4kRender());
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

app.use((_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`StoryPulse Storybook Stage running at http://${HOST}:${PORT}`);
});
