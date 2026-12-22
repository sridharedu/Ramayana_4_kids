(() => {
  const els = {
    brandLink: document.getElementById('brandLink'),
    topPlayBtn: document.getElementById('topPlayBtn'),
    episodeHeading: document.getElementById('episodeHeading'),
    episodeMetaInline: document.getElementById('episodeMetaInline'),
    canvas: document.getElementById('stageCanvas'),
    video: document.getElementById('segmentVideo'),
    loading: document.getElementById('loadingOverlay'),
    activeIdBadge: document.getElementById('activeIdBadge'),
    activeModeLabel: document.getElementById('activeModeLabel'),
    scrubberWrap: document.getElementById('scrubberWrap'),
    scrubber: document.getElementById('scrubber'),
    timeLabel: document.getElementById('timeLabel'),
    prevBtn: document.getElementById('prevBtn'),
    playBtn: document.getElementById('playBtn'),
    nextBtn: document.getElementById('nextBtn'),
    cuePreview: document.getElementById('cuePreview'),
    ayodhyaVideoBtn: document.getElementById('ayodhyaVideoBtn'),
    sourceToggleBtn: document.getElementById('sourceToggleBtn'),
    captionsBtn: document.getElementById('captionsBtn'),
    audioBtn: document.getElementById('audioBtn'),
    inspectorToggleBtn: document.getElementById('inspectorToggleBtn'),
    beatInspector: document.getElementById('beatInspector'),
    inspectorQcCallout: document.getElementById('inspectorQcCallout'),
    inspectorCueHeading: document.getElementById('inspectorCueHeading'),
    inspectorCueText: document.getElementById('inspectorCueText'),
    inspectorPromptHeading: document.getElementById('inspectorPromptHeading'),
    inspectorPromptText: document.getElementById('inspectorPromptText'),
    copyPromptBtn: document.getElementById('copyPromptBtn'),
    promptCopyFeedback: document.getElementById('promptCopyFeedback'),
    choreoRow: document.getElementById('choreoRow'),
    sidebarCount: document.getElementById('sidebarCount'),
    timelineSearch: document.getElementById('timelineSearch'),
    timelineList: document.getElementById('timelineList'),
    stageWorkspace: document.getElementById('stageWorkspace'),
    audioMixPanel: document.getElementById('audioMixPanel'),
    qcPanel: document.getElementById('qcPanel'),
    creditsPanel: document.getElementById('creditsPanel'),
    qcKpiStrip: document.getElementById('qcKpiStrip'),
    qcDiscrepancyHost: document.getElementById('qcDiscrepancyHost'),
    qcNotesHost: document.getElementById('qcNotesHost'),
    missingSubtitle: document.getElementById('missingSubtitle'),
    missingSegmentsGrid: document.getElementById('missingSegmentsGrid'),
    resumeCmdCode: document.getElementById('resumeCmdCode'),
    copyCmdBtn: document.getElementById('copyCmdBtn'),
    cmdCopyFeedback: document.getElementById('cmdCopyFeedback'),
    audioMetricsGrid: document.getElementById('audioMetricsGrid'),
    validationGallery: document.getElementById('validationGallery'),
    attributionBlock: document.getElementById('attributionBlock'),
    copyAttrBtn: document.getElementById('copyAttrBtn'),
    attrCopyFeedback: document.getElementById('attrCopyFeedback'),
    srtSearch: document.getElementById('srtSearch'),
    srtList: document.getElementById('srtList'),
    lightboxDialog: document.getElementById('lightboxDialog'),
    lightboxTitle: document.getElementById('lightboxTitle'),
    lightboxImg: document.getElementById('lightboxImg'),
    lightboxCloseBtn: document.getElementById('lightboxCloseBtn'),
  };

  const state = {
    data: null,
    timeline: [],
    srtCues: [],
    totalSec: 0,
    fps: 60,
    currentTime: 0,
    playing: false,
    burnCaptions: false,
    audioMode: 'mix', // 'mix' (default WAV-1 + Bumba Crossing) | 'narration' | 'scene_bgm' | 'off'
    mixData: null,
    mixDurationSec: 317.57,
    mode: 'canvas', // 'canvas' | 'mp4' | 'ayodhya_mp4'
    filter: 'all', // 'all' | 'cached' | 'missing'
    searchQuery: '',
    srtQuery: '',
    inspectorOpen: false,
    activeIndex: -1,
    activeTab: 'stage',
    rafId: null,
    lastTickMs: 0,
    musicAudio: new Audio(),
    stageAudio: new Audio(),
    currentMusicUrl: '',
    currentStageAudioUrl: '',
  };

  state.musicAudio.loop = true;
  state.musicAudio.volume = 0.24;
  state.stageAudio.preload = 'auto';
  state.stageAudio.volume = 1.0;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function parseTimestampToSec(ts) {
    const match = String(ts || '').match(/(\d+):(\d+):(\d+)[.,](\d+)/);
    if (!match) return 0;
    return (
      Number(match[1]) * 3600 +
      Number(match[2]) * 60 +
      Number(match[3]) +
      Number(match[4]) / 1000
    );
  }

  async function copyTextWithFeedback(text, feedbackEl, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      feedbackEl.style.color = 'var(--green)';
      feedbackEl.textContent = successMsg;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      feedbackEl.style.color = ok ? 'var(--green)' : 'var(--crimson)';
      feedbackEl.textContent = ok ? successMsg : 'Copy failed — select text manually';
    }
    window.setTimeout(() => {
      if (feedbackEl.textContent === successMsg) feedbackEl.textContent = '';
    }, 2400);
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll('[data-tab]').forEach((b) => {
      const isActive = b.dataset.tab === tab;
      b.classList.toggle('active', isActive);
      if (isActive) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    if (tab === 'mix') {
      if (state.playing) setPlaying(false);
      state.musicAudio.pause();
      state.stageAudio.pause();
      els.video.pause();
    } else if (typeof window.pauseAudioMixLab === 'function') {
      window.pauseAudioMixLab();
    }
    els.stageWorkspace.style.display = tab === 'stage' ? 'grid' : 'none';
    if (els.audioMixPanel) els.audioMixPanel.classList.toggle('open', tab === 'mix');
    els.qcPanel.classList.toggle('open', tab === 'qc');
    els.creditsPanel.classList.toggle('open', tab === 'credits');
    if (tab === 'mix' && typeof window.onAudioMixTabOpen === 'function') {
      window.onAudioMixTabOpen();
    }
  }

  function getActiveStageAudioUrl() {
    const src = state.mixData?.sources;
    if (!src) return null;
    if (state.audioMode === 'mix') return src.master_mp3_url || src.master_wav_url;
    if (state.audioMode === 'narration') return src.narration_url;
    return null;
  }

  function updateAudioButtonUI() {
    const labels = {
      mix: 'Audio: Mix',
      narration: 'Audio: WAV-1',
      scene_bgm: 'Audio: BGM',
      off: 'Audio: Off',
    };
    const isActive = state.audioMode !== 'off';
    els.audioBtn.textContent = labels[state.audioMode] || 'Audio: Mix';
    els.audioBtn.classList.toggle('active', isActive);
    els.audioBtn.setAttribute('aria-pressed', String(isActive));
    document.body.dataset.audioMode = state.audioMode;
  }

  function mapStageTimeToNarration(stageSec) {
    // WAV-1 is continuous narration with no 5s branding mid-card gap,
    // so subtract preceding mid_card durations and pause during mid-cards.
    let offset = 0;
    for (const it of state.timeline) {
      if (it.item_type === 'mid_card') {
        if (stageSec >= it.start_sec && stageSec < it.end_sec) {
          return { inMidCard: true, audioTime: Math.max(0, it.start_sec - offset) };
        }
        if (stageSec >= it.end_sec) {
          offset += Number(it.duration_sec) || (it.end_sec - it.start_sec);
        }
      }
    }
    return { inMidCard: false, audioTime: Math.max(0, stageSec - offset) };
  }

  function findItemIndexAt(sec) {
    const t = Math.max(0, Math.min(state.totalSec, sec));
    for (let i = 0; i < state.timeline.length; i++) {
      const it = state.timeline[i];
      if (t >= it.start_sec && t < it.end_sec) return i;
    }
    return Math.max(0, state.timeline.length - 1);
  }

  function syncMusicForItem(item, forceSeek = false) {
    if (state.mode !== 'canvas' || !state.playing || state.audioMode === 'off') {
      state.musicAudio.pause();
      state.stageAudio.pause();
      return;
    }

    if (state.audioMode === 'scene_bgm') {
      state.stageAudio.pause();
      if (!item?.music_url) {
        state.musicAudio.pause();
        return;
      }
      if (state.currentMusicUrl !== item.music_url) {
        state.currentMusicUrl = item.music_url;
        state.musicAudio.src = item.music_url;
      }
      state.musicAudio.play().catch(() => {});
      return;
    }

    // 'mix' or 'narration' using the real mastered WAV-1 + looped Bumba Crossing track
    state.musicAudio.pause();
    const targetUrl = getActiveStageAudioUrl();
    if (!targetUrl) {
      state.stageAudio.pause();
      return;
    }
    if (state.currentStageAudioUrl !== targetUrl) {
      state.currentStageAudioUrl = targetUrl;
      state.stageAudio.src = targetUrl;
      state.stageAudio.load();
    }

    const mapped = mapStageTimeToNarration(state.currentTime);
    if (mapped.inMidCard) {
      state.stageAudio.pause();
      return;
    }

    const dur =
      state.audioMode === 'narration'
        ? Number(state.mixData?.metrics?.narration_duration_sec || 315.57)
        : Number(state.mixDurationSec || 317.57);

    if (mapped.audioTime >= dur - 0.05) {
      state.stageAudio.pause();
      return;
    }

    if (forceSeek || Math.abs((state.stageAudio.currentTime || 0) - mapped.audioTime) > 0.35) {
      try {
        state.stageAudio.currentTime = Math.max(0, mapped.audioTime);
      } catch {
        // seek settles after metadata load
      }
    }
    state.stageAudio.play().catch(() => {});
  }

  function syncBodyState() {
    const item = state.timeline[state.activeIndex];
    document.body.dataset.activeId = item?.id || '';
    document.body.dataset.playbackMode = state.mode;
    document.body.dataset.playing = String(state.playing);
  }

  function renderInspector(item) {
    if (!item) return;
    if (item.qc_note) {
      els.inspectorQcCallout.hidden = false;
      els.inspectorQcCallout.innerHTML = `<strong>QC Note (${escapeHtml(item.id)}):</strong> ${escapeHtml(item.qc_note.title)} — ${escapeHtml(item.qc_note.detail)}`;
    } else {
      els.inspectorQcCallout.hidden = true;
      els.inspectorQcCallout.textContent = '';
    }

    if (item.item_type === 'beat') {
      const b = item.beat;
      els.inspectorCueHeading.textContent = 'Spoken Telugu Cue';
      els.inspectorCueText.textContent = b.spoken_cue || 'No spoken cue provided.';
      els.inspectorPromptHeading.textContent = 'Style 08 Artwork Prompt';
      els.inspectorPromptText.textContent = b.prompt || 'No prompt recorded.';
      els.copyPromptBtn.disabled = !b.prompt;

      const cells = [
        ['Camera Move', `${b.camera_move}${b.beat_pulse ? ' + Pulse' : ''}`],
        ['Zoom', `${Number(b.zoom_start).toFixed(2)}x → ${Number(b.zoom_end).toFixed(2)}x`],
        ['Pan X', `${Number(b.pan_x_pct)}%`],
        ['Particles', b.particle_overlay || 'NONE'],
        ['Transition', b.transition || 'HARD_CUT'],
        ['Music Mood', b.music_mood || '—'],
        ['SFX Cue', b.sfx_cue || 'none'],
        ['Segment', item.segment_url ? 'Cached MP4' : 'Pending MP4'],
      ];
      els.choreoRow.innerHTML = cells
        .map(
          ([label, val]) =>
            `<div class="choreo-cell"><span class="choreo-label">${escapeHtml(label)}</span><span class="choreo-val">${escapeHtml(val)}</span></div>`
        )
        .join('');
    } else if (item.item_type === 'mid_card') {
      const c = item.config;
      els.inspectorCueHeading.textContent = 'Branding Card Copy (English Only)';
      els.inspectorCueText.textContent = `${c.eyebrow || ''} — ${c.headline || ''}. ${c.subline || ''}`;
      els.inspectorPromptHeading.textContent = 'Card Placement & Footer';
      els.inspectorPromptText.textContent = `Inserted after ${item.after_beat} (${item.start_sec.toFixed(2)}s → ${item.end_sec.toFixed(2)}s). Footer: ${c.footer || '—'}`;
      els.copyPromptBtn.disabled = true;

      els.choreoRow.innerHTML = [
        ['Card Type', 'YouTube Branding'],
        ['Duration', `${item.duration_sec.toFixed(1)}s`],
        ['Music Mood', item.music_mood || '—'],
        ['SFX Cue', item.sfx_cue || '—'],
        ['Segment', item.segment_url ? 'Cached MP4' : 'Pending MP4'],
      ]
        .map(
          ([label, val]) =>
            `<div class="choreo-cell"><span class="choreo-label">${escapeHtml(label)}</span><span class="choreo-val">${escapeHtml(val)}</span></div>`
        )
        .join('');
    } else {
      const c = item.config;
      els.inspectorCueHeading.textContent = 'End Screen Copy';
      els.inspectorCueText.textContent = `${c.header || ''} — ${c.subline || ''}`;
      els.inspectorPromptHeading.textContent = 'YouTube End Screen Slots';
      els.inspectorPromptText.textContent = `Left: ${c.watch_next_title || '—'} · Right: ${c.playlist_title || '—'} · Tagline: ${c.tagline || '—'}`;
      els.copyPromptBtn.disabled = true;

      els.choreoRow.innerHTML = [
        ['Card Type', 'Outro End Screen'],
        ['Duration', `${item.duration_sec.toFixed(1)}s`],
        ['Music Mood', item.music_mood || '—'],
        ['Segment', item.segment_url ? 'Cached MP4' : 'Pending MP4'],
      ]
        .map(
          ([label, val]) =>
            `<div class="choreo-cell"><span class="choreo-label">${escapeHtml(label)}</span><span class="choreo-val">${escapeHtml(val)}</span></div>`
        )
        .join('');
    }
  }

  function updateActiveUI(item) {
    if (!item) return;
    els.activeIdBadge.textContent = item.id;

    const hasMp4 = Boolean(item.segment_url);
    const hasAyodhyaMp4 = Boolean(state.mixData?.sources?.preview_mp4_url);
    if (state.mode === 'mp4' && !hasMp4) {
      state.mode = 'canvas';
    }
    if (state.mode === 'ayodhya_mp4' && !hasAyodhyaMp4) {
      state.mode = 'canvas';
    }

    if (els.ayodhyaVideoBtn) {
      els.ayodhyaVideoBtn.disabled = !hasAyodhyaMp4;
      const onAyodhya = state.mode === 'ayodhya_mp4' && hasAyodhyaMp4;
      els.ayodhyaVideoBtn.classList.toggle('active', onAyodhya);
      els.ayodhyaVideoBtn.setAttribute('aria-pressed', String(onAyodhya));
      els.ayodhyaVideoBtn.textContent = onAyodhya ? 'Back to Stage' : 'Episode Video';
    }

    els.sourceToggleBtn.disabled = !hasMp4;
    els.sourceToggleBtn.classList.toggle('active', state.mode === 'mp4' && hasMp4);
    els.sourceToggleBtn.textContent = state.mode === 'mp4' && hasMp4
      ? 'Live Canvas'
      : hasMp4
        ? 'Watch MP4'
        : 'No MP4';

    if (state.mode === 'ayodhya_mp4' && hasAyodhyaMp4) {
      els.activeIdBadge.textContent = 'FULL EP1';
      els.activeModeLabel.textContent = 'WAV-1 + Bumba Crossing MP4';
    } else if (state.mode === 'mp4' && hasMp4) {
      els.activeModeLabel.textContent = 'Cached MP4';
    } else {
      const mapped = mapStageTimeToNarration(state.currentTime);
      const narrDur = Number(state.mixData?.metrics?.narration_duration_sec || 315.57);
      const audioTag =
        state.audioMode === 'mix'
          ? mapped.inMidCard
            ? 'Card Break'
            : mapped.audioTime >= state.mixDurationSec
              ? `Mix ended (${fmtTime(state.mixDurationSec)})`
              : 'WAV-1 + BGM'
          : state.audioMode === 'narration'
            ? mapped.inMidCard
              ? 'Card Break'
              : mapped.audioTime >= narrDur
                ? `WAV-1 ended (${fmtTime(narrDur)})`
                : 'WAV-1 Dry'
            : state.audioMode === 'scene_bgm'
              ? 'Scene BGM'
              : 'Muted';
      els.activeModeLabel.textContent = `Canvas 60fps · ${audioTag}`;
    }

    if (item.item_type === 'beat') {
      els.cuePreview.textContent = item.beat.spoken_cue || '';
    } else if (item.item_type === 'mid_card') {
      els.cuePreview.textContent = item.config.headline || 'Branding Card';
    } else {
      els.cuePreview.textContent = item.config.header || 'Outro End Screen';
    }

    if (state.mode === 'ayodhya_mp4' && hasAyodhyaMp4) {
      const mp4Url = state.mixData.sources.preview_mp4_url;
      els.canvas.style.display = 'none';
      els.video.style.display = 'block';
      if (els.video.getAttribute('src') !== mp4Url) {
        els.video.src = mp4Url;
      }
      state.musicAudio.pause();
      state.stageAudio.pause();
      if (state.playing) els.video.play().catch(() => {});
    } else if (state.mode === 'mp4' && hasMp4) {
      els.canvas.style.display = 'none';
      els.video.style.display = 'block';
      if (els.video.getAttribute('src') !== item.segment_url) {
        els.video.src = item.segment_url;
      }
      state.musicAudio.pause();
      state.stageAudio.pause();
      if (state.playing) els.video.play().catch(() => {});
    } else {
      els.video.pause();
      els.video.style.display = 'none';
      els.canvas.style.display = 'block';
    }

    els.timelineList.querySelectorAll('.beat-item').forEach((btn) => {
      const isMatch = btn.dataset.itemId === item.id;
      btn.classList.toggle('active', isMatch);
      if (isMatch) btn.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });

    renderInspector(item);
    syncMusicForItem(item);
    syncBodyState();
  }

  function renderFrameAt(sec) {
    if (!state.timeline.length) return;
    const clamped = Math.max(0, Math.min(state.totalSec, sec));
    state.currentTime = clamped;
    const idx = findItemIndexAt(clamped);
    const item = state.timeline[idx];
    const localSec = Math.max(0, Math.min(item.duration_sec, clamped - item.start_sec));
    const totalFrames = Math.max(1, Math.round(item.duration_sec * state.fps));
    const localFrame = Math.min(totalFrames - 1, Math.floor(localSec * state.fps));

    if (state.mode === 'canvas') {
      if (item.item_type === 'beat') {
        const prevTotal = item.prev_beat
          ? Math.max(1, Math.round(item.prev_beat.duration_sec * state.fps))
          : 1;
        window.renderBeatFrame(item.beat, item.prev_beat, localFrame, totalFrames, state.fps, prevTotal);
      } else if (item.item_type === 'mid_card') {
        window.renderBrandingCardFrame(item.config, localFrame, totalFrames, state.fps);
      } else if (item.item_type === 'outro') {
        window.renderOutroFrame(item.config, localFrame, totalFrames, state.fps);
      }
    }

    els.scrubber.value = String(clamped);
    els.timeLabel.textContent = `${fmtTime(clamped)} / ${fmtTime(state.totalSec)}`;

    if (idx !== state.activeIndex) {
      state.activeIndex = idx;
      updateActiveUI(item);
    } else if (state.playing && state.mode === 'canvas') {
      // Keep WAV-1 mix synced smoothly and pause cleanly during branding card breaks
      syncMusicForItem(item, false);
      const mapped = mapStageTimeToNarration(state.currentTime);
      const narrDur = Number(state.mixData?.metrics?.narration_duration_sec || 315.57);
      if (state.audioMode === 'mix' && mapped.audioTime >= state.mixDurationSec) {
        els.activeModeLabel.textContent = `Canvas 60fps · Mix ended (${fmtTime(state.mixDurationSec)})`;
      } else if (state.audioMode === 'narration' && mapped.audioTime >= narrDur) {
        els.activeModeLabel.textContent = `Canvas 60fps · WAV-1 ended (${fmtTime(narrDur)})`;
      }
    }
  }

  function posterTimestampForItem(item) {
    if (!item) return 0;
    let offset = 0.05;
    if (item.item_type === 'beat' && item.beat?.transition === 'FADE_IN') {
      offset = Math.min(item.duration_sec * 0.45, 0.75);
    } else if (item.item_type === 'mid_card') {
      // Land right after the animated bell/confetti click moment for a vibrant preview
      offset = Math.min(item.duration_sec * 0.56, 2.7);
    } else if (item.item_type === 'outro') {
      offset = Math.min(item.duration_sec * 0.35, 1.4);
    }
    return Number((item.start_sec + Math.max(0.01, offset)).toFixed(2));
  }

  function jumpToItemById(id) {
    const idx = state.timeline.findIndex((x) => x.id === id);
    if (idx < 0) return;
    if (state.activeTab !== 'stage') switchTab('stage');
    if (state.mode === 'ayodhya_mp4') state.mode = 'canvas';
    const item = state.timeline[idx];
    renderFrameAt(posterTimestampForItem(item));
    updateActiveUI(item);
    syncMusicForItem(item, true);
  }

  function tick(nowMs) {
    if (!state.playing) return;
    const dt = Math.min(0.1, (nowMs - state.lastTickMs) / 1000);
    state.lastTickMs = nowMs;
    const nextTime = state.currentTime + dt;
    if (nextTime >= state.totalSec) {
      renderFrameAt(state.totalSec);
      setPlaying(false);
      return;
    }
    renderFrameAt(nextTime);
    state.rafId = requestAnimationFrame(tick);
  }

  function setPlaying(flag) {
    state.playing = flag;
    els.playBtn.textContent = flag ? 'Pause' : 'Play';
    const fullLbl = els.topPlayBtn.querySelector('.play-label-full');
    const shortLbl = els.topPlayBtn.querySelector('.play-label-short');
    if (fullLbl && shortLbl) {
      fullLbl.textContent = flag ? 'Pause' : 'Play Episode';
      shortLbl.textContent = flag ? 'Pause' : 'Play';
    } else {
      els.topPlayBtn.textContent = flag ? 'Pause' : 'Play Episode';
    }
    els.topPlayBtn.setAttribute('aria-label', flag ? 'Pause Episode' : 'Play Episode');
    syncBodyState();

    if (state.mode === 'mp4' || state.mode === 'ayodhya_mp4') {
      if (flag) els.video.play().catch(() => {});
      else els.video.pause();
      state.musicAudio.pause();
      state.stageAudio.pause();
      return;
    }

    if (flag) {
      if (state.activeTab !== 'stage') switchTab('stage');
      if (state.currentTime >= state.totalSec - 0.05) state.currentTime = 0;
      state.lastTickMs = performance.now();
      syncMusicForItem(state.timeline[state.activeIndex], true);
      state.rafId = requestAnimationFrame(tick);
    } else {
      if (state.rafId) cancelAnimationFrame(state.rafId);
      state.rafId = null;
      state.musicAudio.pause();
      state.stageAudio.pause();
    }
  }

  function matchesSearch(item, q) {
    if (!q) return true;
    const hay = [
      item.id,
      item.item_type,
      item.beat?.spoken_cue,
      item.beat?.camera_move,
      item.beat?.particle_overlay,
      item.beat?.music_mood,
      item.beat?.sfx_cue,
      item.config?.headline,
      item.config?.header,
      item.qc_note?.title,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  }

  function renderTimelineList() {
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = state.timeline.filter((item) => {
      if (state.filter === 'cached' && !item.segment_url) return false;
      if (state.filter === 'missing' && item.segment_url) return false;
      return matchesSearch(item, q);
    });

    els.sidebarCount.textContent = `${filtered.length} / ${state.timeline.length}`;

    if (filtered.length === 0) {
      els.timelineList.innerHTML = `
        <div class="empty-state">
          <p>No timeline items match your search or filter.</p>
          <button type="button" class="btn" id="clearFiltersBtn">Clear Filters</button>
        </div>
      `;
      const clearBtn = document.getElementById('clearFiltersBtn');
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          state.filter = 'all';
          state.searchQuery = '';
          els.timelineSearch.value = '';
          document.querySelectorAll('[data-filter]').forEach((b) => {
            b.classList.toggle('active', b.dataset.filter === 'all');
          });
          renderTimelineList();
        });
      }
      return;
    }

    const activeId = state.timeline[state.activeIndex]?.id;
    const frag = document.createDocumentFragment();
    for (const item of filtered) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `beat-item${item.item_type !== 'beat' ? ' card-item' : ''}${item.id === activeId ? ' active' : ''}`;
      btn.dataset.itemId = item.id;

      const label =
        item.item_type === 'beat'
          ? item.id
          : item.item_type === 'mid_card'
            ? `${item.id} · Card`
            : 'OUTRO · End Screen';

      const cue =
        item.item_type === 'beat'
          ? item.beat.spoken_cue
          : item.config.headline || item.config.header || '';

      const metaParts = [
        item.segment_url
          ? '<span class="state-cached">Cached</span>'
          : '<span class="state-pending">Pending</span>',
      ];
      if (item.item_type === 'beat') {
        metaParts.push(`<span>${escapeHtml(item.beat.camera_move)}</span>`);
        if (item.beat.music_mood) {
          metaParts.push(`<span>${escapeHtml(item.beat.music_mood)}</span>`);
        }
      } else {
        metaParts.push(`<span>${escapeHtml(item.music_mood || 'card')}</span>`);
      }
      if (item.qc_note) {
        metaParts.push('<span class="state-warn">QC note</span>');
      }

      btn.innerHTML = `
        <div class="beat-item-top">
          <span class="beat-id-text">${escapeHtml(label)}</span>
          <span class="beat-time">${fmtTime(item.start_sec)} · ${item.duration_sec.toFixed(1)}s</span>
        </div>
        <div class="beat-cue">${escapeHtml(cue)}</div>
        <div class="beat-meta">${metaParts.join(' <span aria-hidden="true">·</span> ')}</div>
      `;

      btn.addEventListener('click', () => jumpToItemById(item.id));
      frag.appendChild(btn);
    }

    els.timelineList.innerHTML = '';
    els.timelineList.appendChild(frag);
  }

  function renderMarkers() {
    els.scrubberWrap.querySelectorAll('.marker').forEach((m) => m.remove());
    if (!state.totalSec) return;
    for (const item of state.timeline) {
      if (item.item_type === 'beat') continue;
      const pct = (item.start_sec / state.totalSec) * 100;
      const m = document.createElement('div');
      m.className = 'marker';
      m.style.left = `${pct}%`;
      m.title = `${item.id} (${fmtTime(item.start_sec)})`;
      els.scrubberWrap.appendChild(m);
    }
  }

  function openLightbox(img) {
    els.lightboxTitle.textContent = img.name;
    els.lightboxImg.src = img.url;
    els.lightboxImg.alt = img.name;
    if (typeof els.lightboxDialog.showModal === 'function') {
      els.lightboxDialog.showModal();
    } else {
      els.lightboxDialog.setAttribute('open', 'open');
    }
  }

  function closeLightbox() {
    if (typeof els.lightboxDialog.close === 'function') {
      els.lightboxDialog.close();
    } else {
      els.lightboxDialog.removeAttribute('open');
    }
  }

  function renderQcPanel(data) {
    const audit = data.segment_audit || {
      cached_count: data.assets.segment_count,
      missing_count: data.assets.total_segments_expected - data.assets.segment_count,
      expected_total: data.assets.total_segments_expected,
      missing_segment_ids: [],
      handover_expected_cached: 27,
      handover_mismatch: false,
    };

    const ok = data.validation?.ok;
    const kpis = [
      ['Timeline Validation', ok ? 'Valid' : 'Errors', `${(data.validation?.errors || []).length} timeline errors`],
      ['Beat Artwork PNGs', `${data.assets.beat_count} / 47`, '1280×720 cropped lossless'],
      [
        'Cached MP4 Segments',
        `${audit.cached_count} / ${audit.expected_total}`,
        audit.handover_mismatch
          ? `handover.md lists ${audit.handover_expected_cached} / ${audit.expected_total}`
          : 'Matches handover.md',
      ],
      ['Pending MP4 Segments', `${audit.missing_count}`, 'Needed before final concat'],
      ['Total Runtime', fmtTime(data.total_duration_sec), `${data.total_duration_sec.toFixed(2)}s synced`],
    ];

    els.qcKpiStrip.innerHTML = kpis
      .map(
        ([label, val, note]) => `
          <div class="kpi-cell">
            <div class="kpi-label">${escapeHtml(label)}</div>
            <div class="kpi-value">${escapeHtml(val)}</div>
            <div class="kpi-note">${escapeHtml(note)}</div>
          </div>
        `
      )
      .join('');

    const discrepancyNotices = [];
    if (audit.handover_mismatch) {
      discrepancyNotices.push(`
        <div class="notice-box">
          <div class="notice-title">Segment Cache Discrepancy Detected</div>
          <p class="notice-body">
            <code>handover.md</code> reports <strong>${audit.handover_expected_cached} / ${audit.expected_total}</strong> cached MP4 segments,
            but live disk verification in this synced repository finds <strong>${audit.cached_count} / ${audit.expected_total}</strong>.
            The missing IDs below reflect exact files absent on disk (including <strong>BEAT_03</strong> and <strong>BEAT_14</strong> if not previously pushed).
          </p>
        </div>
      `);
    }
    if (!data.assets.has_narration_wav || !data.assets.has_master_audio_wav) {
      discrepancyNotices.push(`
        <div class="notice-box" style="border-color: var(--border); margin-top: 12px;">
          <div class="notice-title" style="color: var(--text);">Local Full Audio Tracks Not Synced</div>
          <p class="notice-body" style="color: var(--muted);">
            <code>assets/audio/narration.wav</code> and <code>output/audio/master_audio.wav</code> are absent from this repository copy.
            The browser plays the real staged mood music beds instead; final audio muxing runs locally using the resume command below.
          </p>
        </div>
      `);
    }
    els.qcDiscrepancyHost.innerHTML = discrepancyNotices.join('');

    els.qcNotesHost.innerHTML = (data.qc_notes || [])
      .map(
        (note) => `
          <div class="notice-box">
            <div class="notice-title">${escapeHtml(note.beat_id)} · ${escapeHtml(note.title)}</div>
            <p class="notice-body">${escapeHtml(note.detail)}</p>
            <div>
              <button type="button" class="btn" data-jump-id="${escapeHtml(note.beat_id)}">Inspect ${escapeHtml(note.beat_id)} on Stage</button>
            </div>
          </div>
        `
      )
      .join('');

    els.qcNotesHost.querySelectorAll('[data-jump-id]').forEach((btn) => {
      btn.addEventListener('click', () => jumpToItemById(btn.dataset.jumpId));
    });

    els.missingSubtitle.textContent = `${audit.missing_segment_ids.length} segments missing on disk — select any item to inspect it live on the Stage.`;
    els.missingSegmentsGrid.innerHTML = audit.missing_segment_ids
      .map(
        (id) =>
          `<button type="button" class="missing-btn" data-missing-id="${escapeHtml(id)}">${escapeHtml(id)}</button>`
      )
      .join('');
    els.missingSegmentsGrid.querySelectorAll('[data-missing-id]').forEach((btn) => {
      btn.addEventListener('click', () => jumpToItemById(btn.dataset.missingId));
    });

    const metrics = data.audio_metrics || {};
    const metricEntries = [
      ['Speech-to-Music Margin', metrics.speech_to_music_margin_db != null ? `${metrics.speech_to_music_margin_db} dB` : '—', 'Target clarity margin'],
      ['Pause Dynamic Lift', metrics.pause_dynamic_lift_db != null ? `+${metrics.pause_dynamic_lift_db} dB` : '—', 'Music swell between cues'],
      ['Branding Card Lift', metrics.branding_card_lift_db != null ? `+${metrics.branding_card_lift_db} dB` : '—', 'HOOK_BRANDING energy'],
      ['End Screen Lift', metrics.end_screen_lift_db != null ? `+${metrics.end_screen_lift_db} dB` : '—', 'OUTRO bed level'],
      ['Narration Active RMS', metrics.narration_active_rms_dbfs != null ? `${metrics.narration_active_rms_dbfs} dBFS` : '—', 'Lead voice level'],
      ['Loudnorm Gain', metrics.loudnorm_gain_db != null ? `+${metrics.loudnorm_gain_db} dB` : '—', 'Two-pass normalization'],
    ];
    els.audioMetricsGrid.innerHTML = metricEntries
      .map(
        ([k, v, n]) => `
          <div class="kpi-cell">
            <div class="kpi-label">${escapeHtml(k)}</div>
            <div class="kpi-value">${escapeHtml(v)}</div>
            <div class="kpi-note">${escapeHtml(n)}</div>
          </div>
        `
      )
      .join('');

    const gallery = data.assets.validation_images || [];
    els.validationGallery.innerHTML = '';
    for (const img of gallery) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gallery-btn';
      btn.innerHTML = `
        <img src="${img.url}" alt="${escapeHtml(img.name)}" loading="lazy" referrerpolicy="no-referrer" />
        <div class="gallery-caption">${escapeHtml(img.name)}</div>
      `;
      btn.addEventListener('click', () => openLightbox(img));
      els.validationGallery.appendChild(btn);
    }
  }

  function renderSrtList() {
    const q = state.srtQuery.trim().toLowerCase();
    const filtered = state.srtCues.filter((c) => {
      if (!q) return true;
      return c.text.toLowerCase().includes(q) || c.start.includes(q) || String(c.index).includes(q);
    });

    if (filtered.length === 0) {
      els.srtList.innerHTML = `<div class="empty-state"><p>No captions match "${escapeHtml(state.srtQuery)}".</p></div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    for (const cue of filtered) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'srt-row';
      row.innerHTML = `
        <span class="srt-ts">${escapeHtml(cue.start.slice(0, 8))} → ${escapeHtml(cue.end.slice(0, 8))}</span>
        <span class="srt-text">${escapeHtml(cue.text)}</span>
        <span class="srt-jump">Jump to stage</span>
      `;
      row.addEventListener('click', () => {
        const sec = parseTimestampToSec(cue.start);
        switchTab('stage');
        renderFrameAt(sec + 0.05);
        updateActiveUI(state.timeline[state.activeIndex]);
      });
      frag.appendChild(row);
    }
    els.srtList.innerHTML = '';
    els.srtList.appendChild(frag);
  }

  async function init() {
    try {
      const res = await fetch('/api/episode');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.data = data;
      state.timeline = data.timeline || [];
      state.totalSec = data.total_duration_sec || 0;
      state.fps = data.episode?.video?.fps || 60;

      const audit = data.segment_audit;
      els.episodeHeading.textContent = `Bala Kanda · Episode 01 — ${data.episode.title}`;
      els.episodeMetaInline.innerHTML = `
        <span>${data.assets.beat_count} beats</span>
        <span aria-hidden="true">·</span>
        <span class="mono">${audit.cached_count}/${audit.expected_total} cached MP4</span>
        <span aria-hidden="true">·</span>
        <span class="mono">${fmtTime(state.totalSec)}</span>
        <span aria-hidden="true">·</span>
        <span>${escapeHtml(data.episode.source_text)}</span>
      `;
      els.scrubber.max = String(state.totalSec);

      const imageUrls = {};
      for (const item of state.timeline) {
        if (item.item_type === 'beat' && item.beat.image_url) {
          imageUrls[item.beat.beat_id] = item.beat.image_url;
        }
      }

      await window.prepareStorybook({
        width: data.episode?.video?.width || 1920,
        height: data.episode?.video?.height || 1080,
        grainOpacity: data.episode?.video?.paper_grain_opacity ?? 0.06,
        burnCaptions: state.burnCaptions,
        grainUrl: data.assets.grain_url,
        logoUrl: data.assets.logo_url,
        imageUrls,
      });

      renderMarkers();
      renderTimelineList();
      renderQcPanel(data);
      updateAudioButtonUI();
      const firstPoster = state.timeline.length ? posterTimestampForItem(state.timeline[0]) : 0;
      renderFrameAt(firstPoster);
      els.loading.style.display = 'none';

      fetch('/api/audio-mix', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((mix) => {
          if (mix) {
            state.mixData = mix;
            state.mixDurationSec = Number(mix.metrics?.duration_sec || 317.57);
            const cur = state.timeline[state.activeIndex];
            if (cur) updateActiveUI(cur);
          }
        })
        .catch(() => {});

      fetch('/api/attribution')
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error('Not found'))))
        .then((txt) => {
          els.attributionBlock.textContent = txt;
        })
        .catch(() => {
          els.attributionBlock.textContent = 'Attribution file unavailable.';
        });

      fetch('/api/captions?format=json')
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Not found'))))
        .then((json) => {
          state.srtCues = json.cues || [];
          renderSrtList();
        })
        .catch(() => {
          els.srtList.innerHTML = '<div class="empty-state"><p>SRT captions file unavailable.</p></div>';
        });
    } catch (err) {
      els.loading.innerHTML = `<div class="state-error">Failed to load episode data: ${escapeHtml(err.message)}</div>`;
    }
  }

  // Event bindings
  els.brandLink.addEventListener('click', (e) => {
    e.preventDefault();
    switchTab('stage');
  });

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  els.playBtn.addEventListener('click', () => setPlaying(!state.playing));
  els.topPlayBtn.addEventListener('click', () => setPlaying(!state.playing));

  els.prevBtn.addEventListener('click', () => {
    const nextIdx = Math.max(0, state.activeIndex - 1);
    const target = state.timeline[nextIdx];
    renderFrameAt(posterTimestampForItem(target));
    updateActiveUI(target);
  });

  els.nextBtn.addEventListener('click', () => {
    const nextIdx = Math.min(state.timeline.length - 1, state.activeIndex + 1);
    const target = state.timeline[nextIdx];
    renderFrameAt(posterTimestampForItem(target));
    updateActiveUI(target);
  });

  els.scrubber.addEventListener('input', () => {
    if (state.mode !== 'canvas') state.mode = 'canvas';
    renderFrameAt(Number(els.scrubber.value));
    syncMusicForItem(state.timeline[state.activeIndex], true);
  });

  if (els.ayodhyaVideoBtn) {
    els.ayodhyaVideoBtn.addEventListener('click', () => {
      if (!state.mixData?.sources?.preview_mp4_url) return;
      if (state.playing) setPlaying(false);
      state.mode = state.mode === 'ayodhya_mp4' ? 'canvas' : 'ayodhya_mp4';
      const item = state.timeline[state.activeIndex];
      updateActiveUI(item);
      if (state.mode === 'canvas') {
        renderFrameAt(state.currentTime);
      } else {
        setPlaying(true);
      }
    });
  }

  els.sourceToggleBtn.addEventListener('click', () => {
    const item = state.timeline[state.activeIndex];
    if (!item?.segment_url) return;
    if (state.playing) setPlaying(false);
    state.mode = state.mode === 'mp4' ? 'canvas' : 'mp4';
    updateActiveUI(item);
    if (state.mode === 'canvas') renderFrameAt(state.currentTime);
  });

  els.captionsBtn.addEventListener('click', async () => {
    state.burnCaptions = !state.burnCaptions;
    els.captionsBtn.classList.toggle('active', state.burnCaptions);
    els.captionsBtn.setAttribute('aria-pressed', String(state.burnCaptions));
    await window.prepareStorybook({
      width: state.data?.episode?.video?.width || 1920,
      height: state.data?.episode?.video?.height || 1080,
      grainOpacity: state.data?.episode?.video?.paper_grain_opacity ?? 0.06,
      burnCaptions: state.burnCaptions,
      grainUrl: null,
      logoUrl: null,
      imageUrls: {},
    });
    renderFrameAt(state.currentTime);
  });

  els.audioBtn.addEventListener('click', () => {
    const order = ['mix', 'narration', 'scene_bgm', 'off'];
    const idx = order.indexOf(state.audioMode);
    state.audioMode = order[(idx + 1) % order.length];
    updateAudioButtonUI();
    const item = state.timeline[state.activeIndex];
    if (item) updateActiveUI(item);
    syncMusicForItem(item, true);
  });

  window.refreshStageAudioMix = (mix) => {
    if (!mix) return;
    state.mixData = mix;
    state.mixDurationSec = Number(mix.metrics?.duration_sec || 317.57);
    state.currentStageAudioUrl = '';
    const item = state.timeline[state.activeIndex];
    if (item) updateActiveUI(item);
  };

  els.inspectorToggleBtn.addEventListener('click', () => {
    state.inspectorOpen = !state.inspectorOpen;
    els.inspectorToggleBtn.classList.toggle('active', state.inspectorOpen);
    els.inspectorToggleBtn.setAttribute('aria-expanded', String(state.inspectorOpen));
    els.beatInspector.classList.toggle('collapsed', !state.inspectorOpen);
  });

  els.copyPromptBtn.addEventListener('click', () => {
    const prompt = els.inspectorPromptText.textContent || '';
    if (prompt && prompt !== '—') {
      copyTextWithFeedback(prompt, els.promptCopyFeedback, 'Prompt copied');
    }
  });

  els.copyCmdBtn.addEventListener('click', () => {
    copyTextWithFeedback(els.resumeCmdCode.textContent || '', els.cmdCopyFeedback, 'Command copied');
  });

  els.copyAttrBtn.addEventListener('click', () => {
    copyTextWithFeedback(els.attributionBlock.textContent || '', els.attrCopyFeedback, 'Attribution copied');
  });

  els.timelineSearch.addEventListener('input', () => {
    state.searchQuery = els.timelineSearch.value;
    renderTimelineList();
  });

  els.srtSearch.addEventListener('input', () => {
    state.srtQuery = els.srtSearch.value;
    renderSrtList();
  });

  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderTimelineList();
    });
  });

  els.lightboxCloseBtn.addEventListener('click', closeLightbox);
  els.lightboxDialog.addEventListener('click', (e) => {
    if (e.target === els.lightboxDialog) closeLightbox();
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.code === 'Escape' && els.lightboxDialog.hasAttribute('open')) {
      closeLightbox();
      return;
    }
    if (state.activeTab !== 'stage') return;
    if (e.code === 'Space') {
      e.preventDefault();
      setPlaying(!state.playing);
    } else if (e.code === 'ArrowRight') {
      els.nextBtn.click();
    } else if (e.code === 'ArrowLeft') {
      els.prevBtn.click();
    }
  });

  init();
})();
