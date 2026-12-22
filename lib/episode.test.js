import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCsv,
  parseSrt,
  resolveMusicTrack,
  resolveSfxTrack,
  reconcileSegments,
  assembleEpisodePayload,
} from './episode.js';

test('parseCsv handles CRLF and quoted commas', () => {
  const csv = 'beat_id,start_sec,note\r\nBEAT_01,0.00,"hello, world"\r\nBEAT_02,2.50,"say ""hi"""\r\n';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].note, 'hello, world');
  assert.equal(rows[1].note, 'say "hi"');
});

test('parseSrt extracts Telugu subtitle blocks cleanly', () => {
  const srt = `1\n00:00:00,000 --> 00:00:02,450\nఒక్క నిమిషం ఆగండి!\n\n2\n00:00:02,450 --> 00:00:08,180\nయాగ అగ్ని\nవెలుగుతోంది`;
  const cues = parseSrt(srt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, '00:00:00.000');
  assert.equal(cues[1].text, 'యాగ అగ్ని వెలుగుతోంది');
});

test('resolveMusicTrack and resolveSfxTrack apply fallback aliases', () => {
  const musicSet = new Set(['mysterious_flute.wav', 'peaceful_garden.wav']);
  const sfxSet = new Set(['forest_birds.wav', 'wind_rush.wav']);
  assert.equal(resolveMusicTrack('serene_ashram', musicSet), '/audio/music/mysterious_flute.wav');
  assert.equal(resolveMusicTrack('unknown_mood', musicSet), null);
  assert.equal(resolveSfxTrack('breeze_leaves', sfxSet), '/audio/sfx/forest_birds.wav');
  assert.equal(resolveSfxTrack('none', sfxSet), null);
});

test('reconcileSegments flags mismatch against handover count', () => {
  const audit = reconcileSegments(
    [
      { id: 'BEAT_01', segment_url: '/segments/BEAT_01_a.mp4' },
      { id: 'BEAT_02', segment_url: null },
      { id: 'OUTRO', segment_url: null },
    ],
    2
  );
  assert.equal(audit.cached_count, 1);
  assert.deepEqual(audit.missing_segment_ids, ['BEAT_02', 'OUTRO']);
  assert.equal(audit.handover_mismatch, true);
  assert.equal(audit.handover_delta, -1);
});

test('assembleEpisodePayload inserts HOOK_BRANDING, appends OUTRO, and flags BEAT_44 QC note', () => {
  const payload = assembleEpisodePayload({
    episode: {
      series_id: 's',
      arc: 'bala_kanda',
      episode_id: 'ep01',
      title: 'Test Ep',
      mid_cards: [{ card_id: 'HOOK_BRANDING', enabled: true, duration_sec: 5, logo_file: 'logo.webp' }],
      outro_card: { enabled: true, duration_sec: 7, logo_file: 'logo.webp' },
      beats: [
        { beat_id: 'BEAT_04', spoken_cue: 'cue 4', prompt: 'prompt 4' },
        { beat_id: 'BEAT_44', spoken_cue: 'cue 44', prompt: 'prompt 44' },
      ],
    },
    rows: [
      {
        beat_id: 'BEAT_04',
        start_sec: '0',
        end_sec: '4',
        duration_sec: '4',
        image_file: 'b4.png',
        camera_move: 'PUSH_IN',
        particle_overlay: 'NONE',
        transition: 'FADE_IN',
        music_mood: 'mysterious_flute',
        sfx_cue: 'none',
      },
      {
        beat_id: 'BEAT_44',
        start_sec: '9',
        end_sec: '14',
        duration_sec: '5',
        image_file: 'b44.png',
        camera_move: 'PUSH_IN',
        particle_overlay: 'EMBERS_UP',
        transition: 'HARD_CUT',
        music_mood: 'sacred_yaga',
        sfx_cue: 'none',
      },
    ],
    insertedCards: [
      {
        card_id: 'HOOK_BRANDING',
        after_beat: 'BEAT_04',
        start_sec: 4,
        end_sec: 9,
        duration_sec: 5,
      },
    ],
    beatFiles: ['b4.png', 'b44.png'],
    segmentFiles: ['BEAT_04_abc.mp4'],
    musicFiles: ['mysterious_flute.wav'],
    sharedAssetFiles: ['logo.webp'],
  });

  assert.equal(payload.validation.ok, true);
  assert.deepEqual(
    payload.timeline.map((t) => t.id),
    ['BEAT_04', 'HOOK_BRANDING', 'BEAT_44', 'OUTRO']
  );
  assert.equal(payload.total_duration_sec, 21);
  assert.equal(payload.timeline[2].qc_note?.severity, 'polish');
  assert.deepEqual(payload.segment_audit.missing_segment_ids, ['HOOK_BRANDING', 'BEAT_44', 'OUTRO']);
});
