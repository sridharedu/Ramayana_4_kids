export const VALID_MOVES = new Set(['PUSH_IN', 'PULL_OUT', 'PAN_RIGHT', 'PAN_LEFT', 'BREATHE']);
export const VALID_PARTICLES = new Set([
  'EMBERS_UP',
  'PETALS_DRIFT',
  'DUST_MOTES',
  'RAIN_STREAKS',
  'STAR_TWINKLE',
  'NONE',
]);
export const VALID_TRANSITIONS = new Set(['FADE_IN', 'HARD_CUT', 'DISSOLVE_350MS']);

export const HANDOVER_EXPECTED_CACHED_SEGMENTS = 27;

export const QC_NOTES = {
  BEAT_44: {
    severity: 'polish',
    title: 'Optional artwork swap before YouTube upload',
    detail:
      'Current illustration shows Dasharatha beside a white archway rather than a large sacred yaga fire altar. Fine to keep as-is, or swap the PNG and re-render BEAT_44 + BEAT_45 locally.',
  },
};

export const MOOD_ALIASES = {
  mysterious_flute: ['mysterious_flute'],
  serene_ashram: ['serene_ashram', 'mysterious_flute', 'peaceful_garden'],
  flashback_story: ['flashback_story', 'mysterious_flute'],
  joyful_adventure: ['joyful_adventure'],
  playful_energy: ['playful_energy', 'joyful_adventure'],
  warm_market: ['warm_market', 'noble_santoor', 'joyful_adventure'],
  noble_santoor: ['noble_santoor'],
  peaceful_garden: ['peaceful_garden', 'noble_santoor'],
  grand_regal: ['grand_regal'],
  uplifting_hope: ['uplifting_hope', 'grand_regal'],
  sacred_yaga: ['sacred_yaga', 'peaceful_garden', 'grand_regal'],
  tender_emotion: ['tender_emotion'],
  celestial_suspense: ['celestial_suspense'],
  cliffhanger_outro: ['cliffhanger_outro', 'celestial_suspense'],
};

export const SFX_ALIASES = {
  breeze_leaves: ['breeze_leaves', 'forest_birds'],
  dry_wind: ['dry_wind', 'wind_rush'],
  soft_sigh_wind: ['soft_sigh_wind', 'wind_rush'],
};

export function parseCsv(text) {
  const lines = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];

  const parseLine = (line) => {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  };

  const headers = parseLine(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const vals = parseLine(line);
    const row = {};
    headers.forEach((h, idx) => {
      row[h] = vals[idx] ?? '';
    });
    return row;
  });
}

export function parseSrt(text) {
  const blocks = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
    .split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 3) continue;
    const index = Number(lines[0]);
    const match = lines[1].match(
      /^(\d{2}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}[,.]\d{3})/
    );
    if (!match) continue;
    cues.push({
      index: Number.isFinite(index) ? index : cues.length + 1,
      start: match[1].replace(',', '.'),
      end: match[2].replace(',', '.'),
      text: lines.slice(2).join(' '),
    });
  }
  return cues;
}

export function resolveMusicTrack(mood, availableMusicSet) {
  if (!mood) return null;
  const candidates = MOOD_ALIASES[mood] || [mood];
  for (const c of candidates) {
    const file = `${c}.wav`;
    if (availableMusicSet.has(file)) return `/audio/music/${encodeURIComponent(file)}`;
  }
  return null;
}

export function resolveSfxTrack(cue, availableSfxSet) {
  if (!cue || cue === 'none') return null;
  const candidates = SFX_ALIASES[cue] || [cue];
  for (const c of candidates) {
    const file = `${c}.wav`;
    if (availableSfxSet.has(file)) return `/audio/sfx/${encodeURIComponent(file)}`;
  }
  return null;
}

export function findSegmentForId(id, segmentFiles) {
  const prefix = `${id}_`;
  const match = segmentFiles.find((f) => f.startsWith(prefix) && f.endsWith('.mp4'));
  return match ? `/segments/${encodeURIComponent(match)}` : null;
}

export function reconcileSegments(timeline, handoverExpectedCached = HANDOVER_EXPECTED_CACHED_SEGMENTS) {
  const cachedIds = [];
  const missingIds = [];
  for (const item of timeline) {
    if (item.segment_url) cachedIds.push(item.id);
    else missingIds.push(item.id);
  }
  return {
    cached_count: cachedIds.length,
    missing_count: missingIds.length,
    expected_total: timeline.length,
    cached_segment_ids: cachedIds,
    missing_segment_ids: missingIds,
    handover_expected_cached: handoverExpectedCached,
    handover_mismatch: cachedIds.length !== handoverExpectedCached,
    handover_delta: cachedIds.length - handoverExpectedCached,
  };
}

export function assembleEpisodePayload({
  episode,
  rows,
  insertedCards = [],
  audioMetrics = null,
  beatFiles = [],
  segmentFiles = [],
  musicFiles = [],
  sfxFiles = [],
  validationFiles = [],
  grainFiles = [],
  sharedAssetFiles = [],
  hasNarrationWav = false,
  hasMasterAudioWav = false,
}) {
  const beatFileSet = new Set(beatFiles);
  const musicSet = new Set(musicFiles);
  const sfxSet = new Set(sfxFiles);
  const metaById = new Map((episode.beats || []).map((b) => [b.beat_id, b]));
  const midCardById = new Map(
    (episode.mid_cards || [])
      .filter((c) => c.enabled !== false)
      .map((c) => [c.card_id, c])
  );

  const errors = [];
  const warnings = [];
  const seenIds = new Set();
  let missingImages = 0;

  const beats = rows.map((r) => {
    const id = r.beat_id;
    const extra = metaById.get(id) || {};
    const startSec = Number(r.start_sec || 0);
    const endSec = Number(r.end_sec || 0);
    const durationSec = Number(r.duration_sec || endSec - startSec);
    if (seenIds.has(id)) errors.push(`Duplicate beat_id ${id}`);
    seenIds.add(id);
    if (Math.abs(endSec - startSec - durationSec) > 0.05 || durationSec <= 0) {
      errors.push(`${id} invalid duration ${durationSec}`);
    }
    if (!VALID_MOVES.has(r.camera_move)) errors.push(`${id} invalid camera_move ${r.camera_move}`);
    if (!VALID_PARTICLES.has(r.particle_overlay)) {
      errors.push(`${id} invalid particle_overlay ${r.particle_overlay}`);
    }
    if (!VALID_TRANSITIONS.has(r.transition)) errors.push(`${id} invalid transition ${r.transition}`);
    const hasImage = beatFileSet.has(r.image_file);
    if (!hasImage) missingImages++;

    return {
      ...r,
      start_sec: startSec,
      end_sec: endSec,
      duration_sec: durationSec,
      zoom_start: Number(r.zoom_start || 1),
      zoom_end: Number(r.zoom_end || 1),
      pan_x_pct: Number(r.pan_x_pct || 0),
      beat_pulse: String(r.beat_pulse || 'false').toLowerCase() === 'true',
      spoken_cue: extra.spoken_cue || '',
      prompt: extra.prompt || '',
      image_url: hasImage ? `/beats/${encodeURIComponent(r.image_file)}` : null,
      music_url: resolveMusicTrack(r.music_mood, musicSet),
      sfx_url: resolveSfxTrack(r.sfx_cue, sfxSet),
      segment_url: findSegmentForId(id, segmentFiles),
      qc_note: QC_NOTES[id] || null,
    };
  });

  if (missingImages > 0) {
    warnings.push(`${missingImages}/${beats.length} beat image(s) missing (Style 08 placeholders active)`);
  }

  const insertedByAfterBeat = new Map();
  for (const ic of insertedCards) {
    const cfg = midCardById.get(ic.card_id);
    if (!cfg) continue;
    const list = insertedByAfterBeat.get(ic.after_beat) || [];
    list.push({
      item_type: 'mid_card',
      id: ic.card_id,
      after_beat: ic.after_beat,
      start_sec: Number(ic.start_sec),
      end_sec: Number(ic.end_sec),
      duration_sec: Number(ic.duration_sec),
      music_mood: ic.music_mood || cfg.music_mood || 'joyful_adventure',
      sfx_cue: ic.sfx_cue || cfg.sfx_cue || 'chime_sparkle',
      music_url: resolveMusicTrack(ic.music_mood || cfg.music_mood, musicSet),
      sfx_url: resolveSfxTrack(ic.sfx_cue || cfg.sfx_cue, sfxSet),
      segment_url: findSegmentForId(ic.card_id, segmentFiles),
      qc_note: null,
      config: cfg,
    });
    insertedByAfterBeat.set(ic.after_beat, list);
  }

  const timeline = [];
  let lastEnd = 0;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    timeline.push({
      item_type: 'beat',
      id: b.beat_id,
      index: i,
      start_sec: b.start_sec,
      end_sec: b.end_sec,
      duration_sec: b.duration_sec,
      beat: b,
      prev_beat: i > 0 ? beats[i - 1] : null,
      music_url: b.music_url,
      sfx_url: b.sfx_url,
      segment_url: b.segment_url,
      qc_note: b.qc_note,
    });
    if (b.end_sec > lastEnd) lastEnd = b.end_sec;

    const cardsAfter = insertedByAfterBeat.get(b.beat_id) || [];
    for (const card of cardsAfter) {
      timeline.push(card);
      if (card.end_sec > lastEnd) lastEnd = card.end_sec;
    }
  }

  const outroCfg = episode.outro_card;
  if (outroCfg && outroCfg.enabled !== false && Number(outroCfg.duration_sec || 0) > 0) {
    const dur = Number(outroCfg.duration_sec);
    timeline.push({
      item_type: 'outro',
      id: 'OUTRO',
      start_sec: lastEnd,
      end_sec: Number((lastEnd + dur).toFixed(2)),
      duration_sec: dur,
      music_mood: 'tender_emotion',
      music_url: resolveMusicTrack('tender_emotion', musicSet),
      segment_url: findSegmentForId('OUTRO', segmentFiles),
      qc_note: null,
      config: outroCfg,
    });
    lastEnd += dur;
  }

  const segmentAudit = reconcileSegments(timeline, HANDOVER_EXPECTED_CACHED_SEGMENTS);
  if (segmentAudit.handover_mismatch) {
    warnings.push(
      `Segment cache mismatch: ${segmentAudit.cached_count}/${segmentAudit.expected_total} on disk vs ${segmentAudit.handover_expected_cached} noted in handover.md.`
    );
  }
  if (!hasNarrationWav || !hasMasterAudioWav) {
    warnings.push('Raw narration WAV and mixed master audio WAV are absent from this synced repo (mood music beds play in-browser).');
  }

  const grainUrl = grainFiles.includes('grain_00.png') ? '/grain/grain_00.png' : null;
  const logoFile =
    episode.mid_cards?.[0]?.logo_file || episode.outro_card?.logo_file || 'brand_eezstories_logo.webp';
  const logoUrl = sharedAssetFiles.includes(logoFile) ? `/shared/${encodeURIComponent(logoFile)}` : null;

  return {
    episode: {
      series_id: episode.series_id,
      arc: episode.arc,
      episode_id: episode.episode_id,
      title: episode.title,
      source_text: episode.source_text,
      language: episode.language,
      art_style_lock: episode.art_style_lock,
      spatial_lock: episode.spatial_lock,
      video: episode.video,
      narration: episode.narration,
    },
    total_duration_sec: Number(lastEnd.toFixed(2)),
    assets: {
      grain_url: grainUrl,
      logo_url: logoUrl,
      beat_count: beatFiles.length,
      segment_count: segmentFiles.length,
      total_segments_expected: timeline.length,
      has_narration_wav: hasNarrationWav,
      has_master_audio_wav: hasMasterAudioWav,
      music_files: musicFiles.map((f) => ({ name: f, url: `/audio/music/${encodeURIComponent(f)}` })),
      sfx_files: sfxFiles.map((f) => ({ name: f, url: `/audio/sfx/${encodeURIComponent(f)}` })),
      validation_images: validationFiles.map((f) => ({ name: f, url: `/validation/${encodeURIComponent(f)}` })),
    },
    segment_audit: segmentAudit,
    audio_metrics: audioMetrics,
    validation: {
      ok: errors.length === 0,
      errors,
      warnings,
    },
    qc_notes: Object.entries(QC_NOTES).map(([beat_id, note]) => ({ beat_id, ...note })),
    timeline,
  };
}
