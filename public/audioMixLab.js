(() => {
  const els = {
    panel: document.getElementById('audioMixPanel'),
    subtitle: document.getElementById('mixSubtitle'),
    scopeBody: document.getElementById('mixScopeBody'),
    download4kLink: document.getElementById('download4kLink'),
    stageDownload4kLink: document.getElementById('stageDownload4kLink'),
    render4kBtn: document.getElementById('render4kBtn'),
    stageRender4kBtn: document.getElementById('stageRender4kBtn'),
    downloadMp4Link: document.getElementById('downloadMp4Link'),
    downloadWavLink: document.getElementById('downloadWavLink'),
    downloadMp3Link: document.getElementById('downloadMp3Link'),
    previewVideo: document.getElementById('mixPreviewVideo'),
    waveformWrap: document.getElementById('waveformWrap'),
    canvas: document.getElementById('mixWaveformCanvas'),
    sizeMeta: document.getElementById('waveformSizeMeta'),
    playBtn: document.getElementById('mixPlayBtn'),
    backBtn: document.getElementById('mixBackBtn'),
    fwdBtn: document.getElementById('mixFwdBtn'),
    timeLabel: document.getElementById('mixTimeLabel'),
    activeDesc: document.getElementById('mixActiveDesc'),
    kpiStrip: document.getElementById('mixKpiStrip'),
    marginSlider: document.getElementById('mixMarginSlider'),
    marginValue: document.getElementById('mixMarginValue'),
    pauseLiftSlider: document.getElementById('mixPauseLiftSlider'),
    pauseLiftValue: document.getElementById('mixPauseLiftValue'),
    rerenderBtn: document.getElementById('rerenderMixBtn'),
    resetBtn: document.getElementById('resetMixBtn'),
    statusFeedback: document.getElementById('mixStatusFeedback'),
    copyCreditBtn: document.getElementById('copyMixCreditBtn'),
    creditFeedback: document.getElementById('mixCreditFeedback'),
    attrBlock: document.getElementById('mixAttributionBlock'),
  };

  if (!els.panel || !els.canvas) return;

  const mixState = {
    loaded: false,
    data: null,
    activeSource: 'master', // 'master' | 'narration' | 'bgm' | 'live'
    playing: false,
    currentTime: 0,
    duration: 317.57,
    rendering: false,
    rafId: null,
    seeking: false,
    primaryAudio: new Audio(),
    bgmPreviewAudio: new Audio(),
  };

  mixState.primaryAudio.preload = 'metadata';
  mixState.bgmPreviewAudio.preload = 'metadata';
  mixState.bgmPreviewAudio.loop = true;

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function fmtMb(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '—';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function setStatus(msg, tone = 'muted') {
    els.statusFeedback.textContent = msg;
    els.statusFeedback.style.color =
      tone === 'error'
        ? 'var(--crimson)'
        : tone === 'success'
          ? 'var(--green)'
          : 'var(--muted)';
  }

  function dbToPreviewGain(marginDb) {
    // Map margin relative to narration active RMS (~-15 dBFS) vs Bumba Crossing (~-16.6 LUFS)
    const lin = Math.pow(10, Number(marginDb) / 20);
    return Math.min(1, Math.max(0.015, lin));
  }

  function syncAudioSources() {
    const data = mixState.data;
    if (!data?.sources) return;
    const src = data.sources;
    const targetUrl =
      mixState.activeSource === 'master'
        ? src.master_wav_url || src.master_mp3_url
        : mixState.activeSource === 'narration' || mixState.activeSource === 'live'
          ? src.narration_url
          : src.bgm_url;

    if (targetUrl && mixState.primaryAudio.dataset.loadedUrl !== targetUrl) {
      mixState.primaryAudio.src = targetUrl;
      mixState.primaryAudio.dataset.loadedUrl = targetUrl;
      mixState.primaryAudio.load();
    }

    if (src.bgm_url && mixState.bgmPreviewAudio.dataset.loadedUrl !== src.bgm_url) {
      mixState.bgmPreviewAudio.src = src.bgm_url;
      mixState.bgmPreviewAudio.dataset.loadedUrl = src.bgm_url;
      mixState.bgmPreviewAudio.load();
    }

    if (mixState.activeSource === 'bgm') {
      mixState.primaryAudio.volume = 0.72;
    } else {
      mixState.primaryAudio.volume = 1.0;
    }

    mixState.bgmPreviewAudio.volume = dbToPreviewGain(els.marginSlider.value);

    const descMap = {
      master: `FFmpeg two-pass sidechain master (${data.metrics?.integrated_lufs ?? '-14.0'} LUFS)`,
      narration: 'Original dry Telugu narration (WAV-1.wav, 24 kHz mono)',
      bgm: 'Bumba Crossing underscore bed (Kevin MacLeod, full dynamics)',
      live: `Live dual-track balance preview (music at ${Number(els.marginSlider.value).toFixed(1)} dB)`,
    };
    els.activeDesc.textContent = descMap[mixState.activeSource] || '';
    document.body.dataset.mixSource = mixState.activeSource;
  }

  function getPeaksForActiveSource() {
    const wf = mixState.data?.waveform;
    if (!wf) return [];
    if (mixState.activeSource === 'narration' || mixState.activeSource === 'live') {
      return wf.narration_peaks || wf.master_peaks || [];
    }
    if (mixState.activeSource === 'bgm') {
      return wf.bgm_envelope || wf.master_peaks || [];
    }
    return wf.master_peaks || [];
  }

  function drawWaveform() {
    const canvas = els.canvas;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const peaks = getPeaksForActiveSource();
    const dur = Math.max(1, mixState.duration || 317.57);
    const progress = Math.max(0, Math.min(1, mixState.currentTime / dur));
    const midY = h / 2;

    // Subtle centerline
    ctx.strokeStyle = 'rgba(255, 245, 224, 0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    // Fade-in & fade-out soft shade guides
    const fadeInSec = mixState.data?.metrics?.preset?.fadeInSec ?? 1.0;
    const fadeOutSec = mixState.data?.metrics?.preset?.fadeOutSec ?? 2.5;
    const fadeInX = (fadeInSec / dur) * w;
    const fadeOutX = ((dur - fadeOutSec) / dur) * w;
    ctx.fillStyle = 'rgba(245, 194, 88, 0.06)';
    ctx.fillRect(0, 0, fadeInX, h);
    ctx.fillRect(fadeOutX, 0, w - fadeOutX, h);

    // Draw real peak bars
    if (peaks.length > 0) {
      const gap = 2;
      const step = w / peaks.length;
      const barW = Math.max(1.5, step - gap);
      const maxBarH = h - 22;

      for (let i = 0; i < peaks.length; i++) {
        const amp = Math.max(0.04, Math.min(1, Number(peaks[i]) || 0));
        const barH = amp * maxBarH;
        const x = i * step + gap / 2;
        const y = midY - barH / 2;
        const barRatio = (i + 0.5) / peaks.length;
        ctx.fillStyle = barRatio <= progress ? '#f5c258' : 'rgba(245, 239, 228, 0.28)';
        ctx.fillRect(x, y, barW, barH);
      }
    }

    // Narration end marker (tail start)
    const narrDur = mixState.data?.metrics?.narration_duration_sec ?? 315.57;
    if (narrDur > 0 && narrDur < dur) {
      const nx = (narrDur / dur) * w;
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(176, 169, 157, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(nx, 4);
      ctx.lineTo(nx, h - 4);
      ctx.stroke();
      ctx.restore();
    }

    // Playhead line
    const px = Math.max(1, Math.min(w - 1, progress * w));
    ctx.fillStyle = '#f5c258';
    ctx.fillRect(px - 1, 0, 2, h);

    els.canvas.setAttribute('aria-valuemax', String(dur.toFixed(2)));
    els.canvas.setAttribute('aria-valuenow', String(mixState.currentTime.toFixed(2)));
  }

  function updateTimeReadout() {
    els.timeLabel.textContent = `${fmtTime(mixState.currentTime)} / ${fmtTime(mixState.duration)}`;
  }

  function tick() {
    if (!mixState.playing) return;
    mixState.currentTime = mixState.primaryAudio.currentTime || 0;
    if (mixState.activeSource === 'live') {
      // Gently keep BGM aligned with dry narration during live preview
      const drift = Math.abs((mixState.bgmPreviewAudio.currentTime || 0) - mixState.currentTime);
      if (drift > 0.15) {
        try {
          mixState.bgmPreviewAudio.currentTime = mixState.currentTime;
        } catch {
          // ignore if metadata not yet seekable
        }
      }
    }
    updateTimeReadout();
    drawWaveform();
    mixState.rafId = requestAnimationFrame(tick);
  }

  function pause() {
    mixState.playing = false;
    mixState.primaryAudio.pause();
    mixState.bgmPreviewAudio.pause();
    if (els.previewVideo && !els.previewVideo.paused) {
      els.previewVideo.pause();
    }
    if (mixState.rafId) {
      cancelAnimationFrame(mixState.rafId);
      mixState.rafId = null;
    }
    els.playBtn.textContent = 'Play Mix';
    document.body.dataset.mixPlaying = 'false';
    drawWaveform();
  }

  async function play() {
    if (!mixState.data?.ready) return;
    if (els.previewVideo && !els.previewVideo.paused) {
      els.previewVideo.pause();
    }
    syncAudioSources();
    const maxDur = Math.max(0.5, mixState.duration - 0.1);
    if (mixState.currentTime >= maxDur) {
      mixState.currentTime = 0;
    }
    try {
      mixState.primaryAudio.currentTime = mixState.currentTime;
    } catch {
      // seek once metadata settles
    }
    try {
      await mixState.primaryAudio.play();
      if (mixState.activeSource === 'live') {
        try {
          mixState.bgmPreviewAudio.currentTime = mixState.currentTime;
        } catch {
          // noop
        }
        mixState.bgmPreviewAudio.volume = dbToPreviewGain(els.marginSlider.value);
        await mixState.bgmPreviewAudio.play().catch(() => {});
      } else {
        mixState.bgmPreviewAudio.pause();
      }
      mixState.playing = true;
      els.playBtn.textContent = 'Pause Mix';
      document.body.dataset.mixPlaying = 'true';
      mixState.rafId = requestAnimationFrame(tick);
    } catch (err) {
      setStatus(`Playback unavailable: ${err.message}`, 'error');
    }
  }

  function seekTo(sec) {
    const clamped = Math.max(0, Math.min(mixState.duration, sec));
    mixState.currentTime = clamped;
    try {
      mixState.primaryAudio.currentTime = clamped;
      if (mixState.activeSource === 'live') {
        mixState.bgmPreviewAudio.currentTime = clamped;
      }
    } catch {
      // audio metadata may still be loading
    }
    updateTimeReadout();
    drawWaveform();
  }

  function renderData(data) {
    mixState.data = data;
    const m = data.metrics || {};
    mixState.duration = Number(m.duration_sec || 317.57);
    const narrDur = Number(m.narration_duration_sec || 315.57);
    const bgmDurStr = fmtTime(m.bgm_duration_sec || 277);
    const xfSec = Number(m.bgm_loop_crossfade_sec ?? 3.0).toFixed(1);
    const loopLabel = m.bgm_looped ? `Bumba Crossing (${bgmDurStr}, looped)` : `Bumba Crossing (${bgmDurStr})`;

    els.subtitle.innerHTML = `
      <span>WAV-1.wav (${fmtTime(narrDur)})</span>
      <span aria-hidden="true">·</span>
      <span>${escapeHtml(loopLabel)}</span>
      <span aria-hidden="true">·</span>
      <span class="mono">${m.integrated_lufs != null ? `${m.integrated_lufs} LUFS` : '—'}</span>
      <span aria-hidden="true">·</span>
      <span class="mono">${fmtTime(mixState.duration)} master</span>
    `;

    const tail = Number(m.preset?.tailSec ?? 2.0).toFixed(1);
    const fIn = Number(m.preset?.fadeInSec ?? 1.0).toFixed(1);
    const fOut = Number(m.preset?.fadeOutSec ?? 2.5).toFixed(1);
    const loopSentence = m.bgm_looped
      ? `Because <strong>Bumba Crossing</strong> (<span class="mono">${bgmDurStr}</span>) is shorter than the narration, it loops seamlessly with a <span class="mono">${xfSec}s</span> crossfade before its trailing silence`
      : `The bed uses <strong>Bumba Crossing</strong> (<span class="mono">${bgmDurStr}</span>) with zero looping`;
    els.scopeBody.innerHTML = `<code>WAV-1.wav</code> (<span class="mono">${narrDur.toFixed(1)}s</span>) carries the full Episode 1 Telugu narration (<span class="mono">BEAT_01–BEAT_47</span>), synced to the continuous timeline with the 5s branding card break excluded. ${loopSentence}, plus a <span class="mono">${fIn}s</span> fade-in, <span class="mono">${tail}s</span> tail, and <span class="mono">${fOut}s</span> fade-out.`;

    if (data.sources?.download_4k_url) {
      const sizeStr = data.master_4k_bytes ? ` (${fmtMb(data.master_4k_bytes)})` : '';
      if (els.download4kLink) {
        els.download4kLink.href = data.sources.download_4k_url;
        els.download4kLink.textContent = `Download 4K 60fps${sizeStr}`;
        els.download4kLink.hidden = false;
      }
      if (els.stageDownload4kLink) {
        els.stageDownload4kLink.href = data.sources.download_4k_url;
        els.stageDownload4kLink.textContent = `Download 4K 60fps${sizeStr}`;
        els.stageDownload4kLink.hidden = false;
      }
    } else {
      if (els.download4kLink) els.download4kLink.hidden = true;
      if (els.stageDownload4kLink) els.stageDownload4kLink.hidden = true;
    }
    if (data.sources?.download_mp4_url && els.downloadMp4Link) {
      els.downloadMp4Link.href = data.sources.download_mp4_url;
      els.downloadMp4Link.removeAttribute('aria-disabled');
    }
    if (data.sources?.preview_mp4_url && els.previewVideo) {
      if (els.previewVideo.getAttribute('src') !== data.sources.preview_mp4_url) {
        els.previewVideo.src = data.sources.preview_mp4_url;
      }
    }
    if (data.sources?.download_wav_url) {
      els.downloadWavLink.href = data.sources.download_wav_url;
      els.downloadWavLink.removeAttribute('aria-disabled');
    }
    if (data.sources?.download_mp3_url) {
      els.downloadMp3Link.href = data.sources.download_mp3_url;
      els.downloadMp3Link.removeAttribute('aria-disabled');
    }

    const k4SizeTxt = data.master_4k_bytes ? `4K ${fmtMb(data.master_4k_bytes)} · ` : '';
    const mp4SizeTxt = m.preview_mp4_bytes ? `720p ${fmtMb(m.preview_mp4_bytes)} · ` : '';
    els.sizeMeta.textContent = `${k4SizeTxt}${mp4SizeTxt}WAV ${fmtMb(m.master_wav_bytes)} · MP3 ${fmtMb(m.master_mp3_bytes)}`;

    const kpis = [
      ['Integrated Loudness', m.integrated_lufs != null ? `${Number(m.integrated_lufs).toFixed(1)} LUFS` : '—', 'Target -14.0 LUFS'],
      ['True Peak', m.true_peak_dbtp != null ? `${Number(m.true_peak_dbtp).toFixed(1)} dBTP` : '—', 'Ceiling <= -1.5 dBTP'],
      ['Speech-to-Music Margin', m.speech_to_music_margin_db != null ? `${Number(m.speech_to_music_margin_db).toFixed(1)} dB` : '—', `Voice ${m.speech_rms_dbfs ?? '—'} dBFS`],
      ['Pause Lift', m.pause_lift_db != null ? `+${Number(m.pause_lift_db).toFixed(1)} dB` : '—', `BGM pause ${m.bgm_in_pause_rms_dbfs ?? '—'} dBFS`],
      ['Loudness Range', m.loudness_range_lu != null ? `${Number(m.loudness_range_lu).toFixed(1)} LU` : '—', 'Smooth kids dynamic range'],
      ['Master Format', `${fmtTime(mixState.duration)}`, `${(m.sample_rate || 48000) / 1000} kHz stereo · WAV/MP3`],
    ];
    els.kpiStrip.innerHTML = kpis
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

    const preset = m.preset || data.default_preset || { bgmMarginDb: -22, pauseLiftDb: 6 };
    els.marginSlider.value = String(preset.bgmMarginDb);
    els.marginValue.textContent = `${Number(preset.bgmMarginDb).toFixed(1)} dB`;
    els.pauseLiftSlider.value = String(preset.pauseLiftDb);
    els.pauseLiftValue.textContent = `+${Number(preset.pauseLiftDb).toFixed(1)} dB`;

    els.attrBlock.textContent = data.attribution_text || '';
    updateTimeReadout();
    syncAudioSources();
    drawWaveform();
  }

  async function loadMixData() {
    try {
      const res = await fetch('/api/audio-mix', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      mixState.loaded = true;
      renderData(data);
    } catch (err) {
      els.subtitle.innerHTML = `<span class="state-error">Failed to load audio mix: ${escapeHtml(err.message)}</span>`;
      setStatus(`Load failed: ${err.message}`, 'error');
    }
  }

  async function rerenderMaster() {
    if (mixState.rendering) return;
    pause();
    mixState.rendering = true;
    els.rerenderBtn.disabled = true;
    els.resetBtn.disabled = true;
    els.rerenderBtn.textContent = 'Rendering...';
    setStatus('Mastering 48 kHz WAV & 320 kbps MP3 with FFmpeg...', 'muted');

    try {
      const res = await fetch('/api/audio-mix/render', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bgmMarginDb: Number(els.marginSlider.value),
          pauseLiftDb: Number(els.pauseLiftSlider.value),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || `HTTP ${res.status}`);
      }
      renderData(json);
      if (typeof window.refreshStageAudioMix === 'function') {
        window.refreshStageAudioMix(json);
      }
      setStatus(
        `Master & MP4 updated — ${json.metrics?.integrated_lufs} LUFS · ${json.metrics?.speech_to_music_margin_db} dB margin`,
        'success'
      );
    } catch (err) {
      setStatus(`Render failed: ${err.message}`, 'error');
    } finally {
      mixState.rendering = false;
      els.rerenderBtn.disabled = false;
      els.resetBtn.disabled = false;
      els.rerenderBtn.textContent = 'Re-render Master';
    }
  }

  async function copyCredit() {
    const text = els.attrBlock.textContent || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      els.creditFeedback.style.color = 'var(--green)';
      els.creditFeedback.textContent = 'Credit copied';
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      els.creditFeedback.style.color = ok ? 'var(--green)' : 'var(--crimson)';
      els.creditFeedback.textContent = ok ? 'Credit copied' : 'Copy failed — select manually';
    }
    window.setTimeout(() => {
      if (els.creditFeedback.textContent === 'Credit copied') els.creditFeedback.textContent = '';
    }, 2400);
  }

  // Source switcher
  document.querySelectorAll('[data-mix-source]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.mixSource;
      if (!next || next === mixState.activeSource) return;
      const wasPlaying = mixState.playing;
      const savedTime = mixState.currentTime;
      pause();
      mixState.activeSource = next;
      document.querySelectorAll('[data-mix-source]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      syncAudioSources();
      seekTo(savedTime);
      if (wasPlaying) play();
    });
  });

  // Transport
  els.playBtn.addEventListener('click', () => {
    if (mixState.playing) pause();
    else play();
  });
  els.backBtn.addEventListener('click', () => seekTo(mixState.currentTime - 5));
  els.fwdBtn.addEventListener('click', () => seekTo(mixState.currentTime + 5));

  mixState.primaryAudio.addEventListener('ended', () => {
    pause();
    mixState.currentTime = 0;
    updateTimeReadout();
    drawWaveform();
  });

  // Pointer waveform seeking
  function seekFromPointerEvent(e) {
    const rect = els.canvas.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(ratio * mixState.duration);
  }

  els.canvas.addEventListener('pointerdown', (e) => {
    mixState.seeking = true;
    els.canvas.setPointerCapture?.(e.pointerId);
    seekFromPointerEvent(e);
  });
  els.canvas.addEventListener('pointermove', (e) => {
    if (!mixState.seeking) return;
    seekFromPointerEvent(e);
  });
  els.canvas.addEventListener('pointerup', () => {
    mixState.seeking = false;
  });
  els.canvas.addEventListener('keydown', (e) => {
    if (e.code === 'ArrowRight') {
      e.preventDefault();
      seekTo(mixState.currentTime + 5);
    } else if (e.code === 'ArrowLeft') {
      e.preventDefault();
      seekTo(mixState.currentTime - 5);
    } else if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault();
      if (mixState.playing) pause();
      else play();
    }
  });

  // Sliders
  els.marginSlider.addEventListener('input', () => {
    const val = Number(els.marginSlider.value);
    els.marginValue.textContent = `${val.toFixed(1)} dB`;
    mixState.bgmPreviewAudio.volume = dbToPreviewGain(val);
    if (mixState.activeSource === 'live') {
      els.activeDesc.textContent = `Live dual-track balance preview (music at ${val.toFixed(1)} dB)`;
    }
  });

  els.pauseLiftSlider.addEventListener('input', () => {
    const val = Number(els.pauseLiftSlider.value);
    els.pauseLiftValue.textContent = `+${val.toFixed(1)} dB`;
  });

  els.rerenderBtn.addEventListener('click', rerenderMaster);
  els.resetBtn.addEventListener('click', () => {
    const def = mixState.data?.default_preset || { bgmMarginDb: -22, pauseLiftDb: 6 };
    els.marginSlider.value = String(def.bgmMarginDb);
    els.marginValue.textContent = `${Number(def.bgmMarginDb).toFixed(1)} dB`;
    els.pauseLiftSlider.value = String(def.pauseLiftDb);
    els.pauseLiftValue.textContent = `+${Number(def.pauseLiftDb).toFixed(1)} dB`;
    mixState.bgmPreviewAudio.volume = dbToPreviewGain(def.bgmMarginDb);
    setStatus('Default subtle preset loaded (-22.0 dB / +6.0 dB). Click Re-render Master to apply.', 'muted');
  });

  els.copyCreditBtn.addEventListener('click', copyCredit);

  if (els.previewVideo) {
    els.previewVideo.addEventListener('play', () => {
      if (mixState.playing) {
        mixState.playing = false;
        mixState.primaryAudio.pause();
        mixState.bgmPreviewAudio.pause();
        if (mixState.rafId) {
          cancelAnimationFrame(mixState.rafId);
          mixState.rafId = null;
        }
        els.playBtn.textContent = 'Play Mix';
      }
    });
  }

  window.addEventListener('resize', () => {
    if (els.panel.classList.contains('open')) drawWaveform();
  });

  let render4kPollTimer = null;

  function apply4kButtonState(status) {
    const exists = Boolean(status?.exists && status?.download_4k_url);
    const running = status?.status === 'running';
    const sizeStr = status?.bytes ? ` (${fmtMb(status.bytes)})` : '';

    if (els.download4kLink) {
      els.download4kLink.hidden = !exists || running;
      if (exists) {
        els.download4kLink.href = status.download_4k_url;
        els.download4kLink.textContent = `Download 4K 60fps${sizeStr}`;
      }
    }
    if (els.stageDownload4kLink) {
      els.stageDownload4kLink.hidden = !exists || running;
      if (exists) {
        els.stageDownload4kLink.href = status.download_4k_url;
        els.stageDownload4kLink.textContent = `Download 4K 60fps${sizeStr}`;
      }
    }

    const btnLabel = running
      ? `Rendering 4K (${status.completed || 0}/${status.total || 47})...`
      : status?.status === 'error'
        ? 'Retry Render 4K'
        : 'Render 4K 60fps';

    for (const btn of [els.render4kBtn, els.stageRender4kBtn]) {
      if (!btn) continue;
      btn.hidden = exists && !running;
      btn.disabled = running;
      btn.textContent = btnLabel;
    }

    if (running && !render4kPollTimer) {
      render4kPollTimer = window.setInterval(poll4kStatus, 4000);
    } else if (!running && render4kPollTimer) {
      window.clearInterval(render4kPollTimer);
      render4kPollTimer = null;
    }
  }

  async function poll4kStatus() {
    try {
      const res = await fetch('/api/render-4k/status', { cache: 'no-store' });
      if (!res.ok) return;
      const status = await res.json();
      apply4kButtonState(status);
      if (status.status === 'done' && status.exists) {
        setStatus(`4K 60fps master ready (${fmtMb(status.bytes)}).`, 'success');
      } else if (status.status === 'error') {
        setStatus(`4K render failed: ${status.error || 'Unknown error'}`, 'error');
      }
    } catch {
      // ignore transient network check
    }
  }

  async function trigger4kRender() {
    for (const btn of [els.render4kBtn, els.stageRender4kBtn]) {
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Starting 4K...';
      }
    }
    setStatus('Rendering full 4K 60fps master in background (~7–9 min)...', 'muted');
    try {
      const res = await fetch('/api/render-4k', { method: 'POST' });
      const status = await res.json();
      apply4kButtonState(status);
    } catch (err) {
      setStatus(`Failed to start 4K render: ${err.message}`, 'error');
      poll4kStatus();
    }
  }

  if (els.render4kBtn) els.render4kBtn.addEventListener('click', trigger4kRender);
  if (els.stageRender4kBtn) els.stageRender4kBtn.addEventListener('click', trigger4kRender);

  // Check 4K status on initial page load so Stage button is always accurate
  poll4kStatus();

  // Global hooks used by player.js when switching tabs
  window.pauseAudioMixLab = pause;
  window.onAudioMixTabOpen = () => {
    if (!mixState.loaded) {
      loadMixData();
    } else {
      drawWaveform();
    }
    poll4kStatus();
  };
})();
