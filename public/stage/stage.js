/* Deterministic 60fps HTML5 Canvas 2D Storybook Stage (zero external deps, offline safe). */
(() => {
  const canvas = document.getElementById('stageCanvas');
  const ctx = canvas.getContext('2d', { alpha: false });

  const MOOD_PALETTES = {
    mysterious_flute: ['#1f2d47', '#354c6f', '#e5a86b'],
    joyful_adventure: ['#f2c57c', '#e88b5a', '#4a9b7f'],
    noble_santoor: ['#f3d6a2', '#d9985a', '#6b4c3b'],
    serene_ashram: ['#a8c7a0', '#638c68', '#f4e8c9'],
    grand_regal: ['#f0c164', '#c96f3a', '#4d6f9e'],
    peaceful_garden: ['#99cfc2', '#4f9681', '#e895a0'],
    playful_energy: ['#f7d07a', '#eb7b54', '#5fa6c9'],
    warm_market: ['#e8b670', '#c45b44', '#2e6f73'],
    tender_emotion: ['#7f899c', '#4e586e', '#e3bfa0'],
    flashback_story: ['#d9b88c', '#9c7852', '#526575'],
    uplifting_hope: ['#7cb8d9', '#f2cf7c', '#5ca672'],
    sacred_yaga: ['#3b242c', '#d96f2e', '#f5c258'],
    celestial_suspense: ['#1d2442', '#3c436f', '#e3b868'],
    cliffhanger_outro: ['#241e36', '#6b4560', '#f0b65a'],
    celestial_mystery: ['#162447', '#2f4570', '#d8e4f2'],
    divine_vaikuntha: ['#1e3a5f', '#6b9ac4', '#f7dca4'],
    dark_tension: ['#261b2f', '#522e42', '#c76d56'],
    tender_joy: ['#f3d6c8', '#d99fa0', '#6d7894'],
    grand_celebration: ['#f5c768', '#d97242', '#7a3b57'],
    childhood_play: ['#f8dc8c', '#ef8c66', '#67b0a8'],
    cliffhanger_suspense: ['#2a1e30', '#69404b', '#e6a85c'],
  };

  let state = {
    width: 1920,
    height: 1080,
    images: new Map(),
    grainImg: null,
    logoImg: null,
    grainOpacity: 0.06,
    burnCaptions: false,
  };

  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashStr(s) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  function cosineEase(u) {
    const c = Math.max(0, Math.min(1, u));
    return 0.5 - 0.5 * Math.cos(Math.PI * c);
  }

  function loadImage(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function buildTransparentLogo(img) {
    try {
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      const oc = document.createElement('canvas');
      oc.width = iw;
      oc.height = ih;
      const octx = oc.getContext('2d', { willReadFrequently: true });
      octx.drawImage(img, 0, 0);
      const id = octx.getImageData(0, 0, iw, ih);
      const d = id.data;
      const bgR = d[0], bgG = d[1], bgB = d[2];
      const visited = new Uint8Array(iw * ih);
      const stack = [];
      const pushSeed = (x, y) => {
        const idx = y * iw + x;
        if (!visited[idx]) { visited[idx] = 1; stack.push(idx); }
      };
      for (let x = 0; x < iw; x++) { pushSeed(x, 0); pushSeed(x, ih - 1); }
      for (let y = 0; y < ih; y++) { pushSeed(0, y); pushSeed(iw - 1, y); }

      const tolHard = 24;
      const tolSoft = 48;
      let minX = iw, minY = ih, maxX = 0, maxY = 0;
      while (stack.length) {
        const idx = stack.pop();
        const p = idx * 4;
        const dist = Math.max(Math.abs(d[p] - bgR), Math.abs(d[p + 1] - bgG), Math.abs(d[p + 2] - bgB));
        if (dist <= tolHard) {
          d[p + 3] = 0;
          const x = idx % iw;
          const y = (idx - x) / iw;
          if (x > 0 && !visited[idx - 1]) { visited[idx - 1] = 1; stack.push(idx - 1); }
          if (x + 1 < iw && !visited[idx + 1]) { visited[idx + 1] = 1; stack.push(idx + 1); }
          if (y > 0 && !visited[idx - iw]) { visited[idx - iw] = 1; stack.push(idx - iw); }
          if (y + 1 < ih && !visited[idx + iw]) { visited[idx + iw] = 1; stack.push(idx + iw); }
        } else if (dist < tolSoft) {
          d[p + 3] = Math.round(((dist - tolHard) / (tolSoft - tolHard)) * 255);
        }
      }
      // Tighten crop bounds to visible logo pixels with small padding
      for (let y = 0; y < ih; y++) {
        for (let x = 0; x < iw; x++) {
          if (d[(y * iw + x) * 4 + 3] > 20) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      octx.putImageData(id, 0, 0);
      if (maxX > minX && maxY > minY) {
        const pad = 16;
        const cx = Math.max(0, minX - pad);
        const cy = Math.max(0, minY - pad);
        const cw = Math.min(iw - cx, maxX - minX + pad * 2);
        const ch = Math.min(ih - cy, maxY - minY + pad * 2);
        const cc = document.createElement('canvas');
        cc.width = cw;
        cc.height = ch;
        cc.getContext('2d').drawImage(oc, cx, cy, cw, ch, 0, 0, cw, ch);
        return cc;
      }
      return oc;
    } catch (_err) {
      return img;
    }
  }

  window.prepareStorybook = async (cfg) => {
    state.width = cfg.width || 1920;
    state.height = cfg.height || 1080;
    state.grainOpacity = cfg.grainOpacity ?? 0.06;
    state.burnCaptions = Boolean(cfg.burnCaptions);
    canvas.width = state.width;
    canvas.height = state.height;

    const loads = [];
    if (cfg.grainUrl) {
      loads.push(loadImage(cfg.grainUrl).then((img) => { state.grainImg = img; }));
    }
    if (cfg.logoUrl) {
      loads.push(loadImage(cfg.logoUrl).then((img) => { state.logoImg = img ? buildTransparentLogo(img) : null; }));
    }
    for (const [key, url] of Object.entries(cfg.imageUrls || {})) {
      if (!url) continue;
      loads.push(loadImage(url).then((img) => { if (img) state.images.set(key, img); }));
    }
    await Promise.all(loads);
    return { loadedImages: state.images.size, hasGrain: Boolean(state.grainImg), hasLogo: Boolean(state.logoImg) };
  };

  function wrapTeluguText(text, maxWidth, font) {
    ctx.font = font;
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    for (const w of words) {
      const cand = cur ? `${cur} ${w}` : w;
      if (ctx.measureText(cand).width > maxWidth && cur) {
        lines.push(cur);
        cur = w;
      } else {
        cur = cand;
      }
    }
    if (cur) lines.push(cur);
    return lines;
  }

  function drawStyle08Placeholder(beat, w, h) {
    const pal = MOOD_PALETTES[beat.music_mood] || MOOD_PALETTES.noble_santoor;
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0.0, pal[0]);
    grad.addColorStop(0.62, pal[1]);
    grad.addColorStop(1.0, pal[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Soft lineless gouache hills / single shallow storybook stage silhouette
    ctx.fillStyle = 'rgba(255, 245, 224, 0.14)';
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.34, Math.min(w, h) * 0.28, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = 'rgba(20, 24, 34, 0.20)';
    ctx.beginPath();
    ctx.moveTo(0, h * 0.78);
    ctx.quadraticCurveTo(w * 0.28, h * 0.66, w * 0.52, h * 0.74);
    ctx.quadraticCurveTo(w * 0.78, h * 0.82, w, h * 0.70);
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();

    // Soft card panel displaying Telugu cue & beat metadata
    const pad = Math.min(w, h) * 0.08;
    const panelW = w - pad * 2;
    const panelH = Math.min(h * 0.44, 420);
    const px = pad;
    const py = (h - panelH) * 0.46;

    ctx.fillStyle = 'rgba(18, 22, 30, 0.52)';
    ctx.beginPath();
    ctx.roundRect(px, py, panelW, panelH, 28);
    ctx.fill();

    ctx.fillStyle = '#f7d07a';
    const metaSize = Math.round(Math.min(w, h) * 0.025);
    ctx.font = `600 ${metaSize}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(
      `${beat.beat_id}  ·  ${beat.image_file}  ·  STYLE 08 PLACEHOLDER`,
      w * 0.5,
      py + metaSize * 2.2
    );

    const teSize = Math.round(Math.min(w, h) * 0.044);
    const teFont = `600 ${teSize}px "Nirmala UI", system-ui, sans-serif`;
    const lines = wrapTeluguText(beat.spoken_cue || beat.beat_id, panelW - 96, teFont).slice(0, 4);
    ctx.fillStyle = '#fff5e2';
    ctx.font = teFont;
    const lineH = teSize * 1.48;
    const startY = py + panelH * 0.5 - ((lines.length - 1) * lineH) * 0.5 + teSize * 0.25;
    lines.forEach((ln, idx) => ctx.fillText(ln, w * 0.5, startY + idx * lineH));

    ctx.fillStyle = 'rgba(244, 236, 218, 0.85)';
    const subSize = Math.round(Math.min(w, h) * 0.020);
    ctx.font = `500 ${subSize}px "Segoe UI", system-ui, sans-serif`;
    const pulseTag = beat.beat_pulse ? ' + BEAT_PULSE' : '';
    ctx.fillText(
      `${beat.camera_move}${pulseTag}  |  FX: ${beat.particle_overlay}  |  SFX: ${beat.sfx_cue}  |  ${beat.music_mood}`,
      w * 0.5,
      py + panelH - subSize * 1.4
    );
  }

  function drawBeatBase(beat, localFrame, totalFrames, fps) {
    const w = state.width;
    const h = state.height;
    const progress = totalFrames > 1 ? localFrame / (totalFrames - 1) : 0;
    const eased = cosineEase(progress);

    const zStart = Number(beat.zoom_start || 1.0);
    const zEnd = Number(beat.zoom_end || 1.0);
    let zoom = zStart + (zEnd - zStart) * eased;
    if (beat.camera_move === 'BREATHE') {
      const amp = Math.max(0.02, zEnd - zStart);
      zoom = zStart + Math.sin(progress * Math.PI) * amp;
    }

    const panPct = Number(beat.pan_x_pct || 0);
    const panMaxPx = (Math.abs(panPct) / 100) * w;
    // Auto-overscan guarantees zero blank bars during horizontal pans.
    const minOverscan = 1.0 + Math.abs(panPct) / 100 + 0.02;
    zoom = Math.max(zoom, minOverscan);

    // Subtle BEAT_PULSE micro-pop on first 8 frames @ 60fps (scaled cleanly for 30fps).
    if (beat.beat_pulse) {
      const pulseFrames = Math.max(3, Math.round((8 / 60) * fps));
      if (localFrame < pulseFrames) {
        const u = localFrame / pulseFrames;
        zoom *= 1.0 + 0.02 * Math.sin(u * Math.PI);
      }
    }

    const panX = (eased - 0.5) * (panPct >= 0 ? panMaxPx : -panMaxPx);
    const img = state.images.get(beat.beat_id);

    ctx.save();
    ctx.translate(w * 0.5 + panX, h * 0.5);
    ctx.scale(zoom, zoom);
    ctx.translate(-w * 0.5, -h * 0.5);

    if (img) {
      // Aspect-preserving cover crop (supports both 16:9 and 9:16 cleanly)
      const ir = img.width / Math.max(1, img.height);
      const cr = w / Math.max(1, h);
      let dw = w;
      let dh = h;
      if (ir > cr) {
        dw = h * ir;
      } else {
        dh = w / ir;
      }
      ctx.drawImage(img, (w - dw) * 0.5, (h - dh) * 0.5, dw, dh);
    } else {
      drawStyle08Placeholder(beat, w, h);
    }
    ctx.restore();
  }

  function drawParticles(type, tSec, seedKey) {
    if (!type || type === 'NONE') return;
    const w = state.width;
    const h = state.height;
    const rand = mulberry32(hashStr(`${seedKey}:${type}`));
    ctx.save();

    if (type === 'EMBERS_UP') {
      for (let i = 0; i < 42; i++) {
        const sp = 0.08 + rand() * 0.14;
        const x0 = rand() * w;
        const drift = Math.sin(tSec * (1.2 + rand() * 1.4) + i) * 38;
        const y = h - (((tSec * sp + rand()) % 1.0) * (h + 80));
        const r = 2.5 + rand() * 5.0;
        const alpha = (0.35 + 0.55 * Math.sin(tSec * 4 + i)) * Math.max(0, y / h);
        ctx.fillStyle = i % 3 === 0 ? `rgba(255, 232, 160, ${alpha})` : `rgba(244, 152, 66, ${alpha * 0.85})`;
        ctx.beginPath();
        ctx.arc(x0 + drift, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (type === 'PETALS_DRIFT') {
      for (let i = 0; i < 28; i++) {
        const sp = 0.05 + rand() * 0.08;
        const x = ((rand() * w) + tSec * (26 + rand() * 24) + Math.sin(tSec * 1.3 + i) * 40) % (w + 60) - 30;
        const y = (((tSec * sp + rand()) % 1.0) * (h + 60)) - 30;
        const ang = tSec * (0.8 + rand()) + i;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(ang);
        ctx.fillStyle = i % 2 === 0 ? 'rgba(244, 166, 178, 0.72)' : 'rgba(248, 214, 114, 0.68)';
        ctx.beginPath();
        ctx.ellipse(0, 0, 10 + rand() * 8, 5 + rand() * 4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (type === 'DUST_MOTES') {
      for (let i = 0; i < 36; i++) {
        const x = (rand() * w + Math.sin(tSec * 0.4 + i * 1.7) * 48 + w) % w;
        const y = (rand() * h + Math.cos(tSec * 0.32 + i * 1.1) * 32 + h) % h;
        const r = 2 + rand() * 4.5;
        const a = 0.16 + 0.24 * (0.5 + 0.5 * Math.sin(tSec * 1.6 + i));
        ctx.fillStyle = `rgba(255, 238, 188, ${a})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (type === 'RAIN_STREAKS') {
      ctx.strokeStyle = 'rgba(182, 222, 248, 0.42)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let i = 0; i < 95; i++) {
        const sp = 0.9 + rand() * 0.65;
        const x = ((rand() * w) - tSec * 180 + w * 4) % w;
        const y = ((tSec * sp + rand()) % 1.0) * (h + 120) - 60;
        ctx.moveTo(x, y);
        ctx.lineTo(x - 16, y + 48);
      }
      ctx.stroke();
    } else if (type === 'STAR_TWINKLE') {
      for (let i = 0; i < 40; i++) {
        const x = rand() * w;
        const y = rand() * h * 0.78;
        const r = 1.8 + rand() * 4.2;
        const tw = 0.5 + 0.5 * Math.sin(tSec * (1.8 + rand() * 2.2) + i * 2.3);
        ctx.fillStyle = `rgba(255, 244, 206, ${0.18 + tw * 0.55})`;
        ctx.beginPath();
        ctx.arc(x, y, r * (0.7 + tw * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  function drawGrainAndVignette() {
    const w = state.width;
    const h = state.height;
    if (state.grainImg && state.grainOpacity > 0) {
      ctx.save();
      ctx.globalAlpha = state.grainOpacity;
      ctx.globalCompositeOperation = 'overlay';
      ctx.drawImage(state.grainImg, 0, 0, w, h);
      ctx.restore();
    }
    const vg = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.36, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    vg.addColorStop(0.0, 'rgba(0,0,0,0)');
    vg.addColorStop(1.0, 'rgba(18,12,8,0.28)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, w, h);
  }

  function drawCaptions(text) {
    if (!state.burnCaptions || !text) return;
    const w = state.width;
    const h = state.height;
    const size = Math.round(Math.min(w, h) * 0.030);
    const font = `600 ${size}px "Nirmala UI", system-ui, sans-serif`;
    const lines = wrapTeluguText(text, w * 0.80, font).slice(0, 2);
    const boxH = lines.length * size * 1.45 + 28;
    const y0 = h - boxH - h * 0.045;
    ctx.save();
    ctx.fillStyle = 'rgba(12, 16, 22, 0.68)';
    ctx.beginPath();
    ctx.roundRect(w * 0.08, y0, w * 0.84, boxH, 16);
    ctx.fill();
    ctx.fillStyle = '#fff5e2';
    ctx.font = font;
    ctx.textAlign = 'center';
    lines.forEach((ln, idx) => ctx.fillText(ln, w * 0.5, y0 + 24 + (idx + 0.75) * size * 1.35));
    ctx.restore();
  }

  window.renderBeatFrame = (beat, prevBeat, localFrame, totalFrames, fps, prevTotalFrames) => {
    const w = state.width;
    const h = state.height;
    const globalT = Number(beat.start_sec || 0) + localFrame / fps;

    // 1. Transition base
    const dissolveFrames = Math.max(1, Math.round(0.35 * fps));
    if (beat.transition === 'DISSOLVE_350MS' && prevBeat && localFrame < dissolveFrames) {
      drawBeatBase(prevBeat, Math.max(0, (prevTotalFrames || 1) - 1), prevTotalFrames || 1, fps);
      const alpha = cosineEase((localFrame + 1) / dissolveFrames);
      ctx.save();
      ctx.globalAlpha = alpha;
      drawBeatBase(beat, localFrame, totalFrames, fps);
      ctx.restore();
    } else {
      drawBeatBase(beat, localFrame, totalFrames, fps);
    }

    // 2. Live deterministic particle atmosphere
    drawParticles(beat.particle_overlay, globalT, beat.beat_id);

    // 3. Static 6% warm paper-grain cohesion + gentle vignette
    drawGrainAndVignette();

    // 4. Optional Telugu caption bar
    drawCaptions(beat.spoken_cue);

    // 5. FADE_IN from warm dark parchment
    if (beat.transition === 'FADE_IN') {
      const fadeFrames = Math.max(6, Math.round(0.6 * fps));
      if (localFrame < fadeFrames) {
        const cover = 1.0 - cosineEase(localFrame / fadeFrames);
        ctx.fillStyle = `rgba(18, 14, 12, ${cover})`;
        ctx.fillRect(0, 0, w, h);
      }
    }
  };

  function drawRoyalCardBackdrop(tSec, w, h, centerX, centerY, bgHex) {
    // Rich obsidian-indigo radial warmth that blends seamlessly with eeZstories gold & crimson
    ctx.fillStyle = bgHex || '#121418';
    ctx.fillRect(0, 0, w, h);

    const glow = ctx.createRadialGradient(centerX, centerY, Math.min(w, h) * 0.04, centerX, centerY, Math.max(w, h) * 0.72);
    glow.addColorStop(0.0, 'rgba(130, 74, 28, 0.42)');
    glow.addColorStop(0.32, 'rgba(54, 34, 58, 0.36)');
    glow.addColorStop(0.70, 'rgba(20, 22, 34, 0.20)');
    glow.addColorStop(1.0, 'rgba(10, 11, 16, 0.55)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    // Subtle slow-rotating golden lotus mandala halo behind focal emblem
    const maxR = Math.min(w, h) * 0.42;
    ctx.save();
    ctx.translate(centerX, centerY);
    ctx.rotate(tSec * 0.08);
    const petalCount = 16;
    for (let i = 0; i < petalCount; i++) {
      ctx.save();
      ctx.rotate((i / petalCount) * Math.PI * 2);
      ctx.strokeStyle = i % 2 === 0 ? 'rgba(245, 194, 88, 0.14)' : 'rgba(222, 92, 72, 0.10)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(0, -maxR * 0.32);
      ctx.quadraticCurveTo(maxR * 0.12, -maxR * 0.62, 0, -maxR * 0.88);
      ctx.quadraticCurveTo(-maxR * 0.12, -maxR * 0.62, 0, -maxR * 0.32);
      ctx.stroke();
      ctx.restore();
    }
    ctx.strokeStyle = 'rgba(245, 194, 88, 0.16)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, maxR * 0.54, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([10, 14]);
    ctx.beginPath();
    ctx.arc(0, 0, maxR * 0.94, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Subtle Indian-inspired corner filigree frame lines
    const m = Math.round(Math.min(w, h) * 0.042);
    const arm = Math.round(Math.min(w, h) * 0.085);
    ctx.save();
    ctx.strokeStyle = 'rgba(245, 194, 88, 0.34)';
    ctx.lineWidth = 2;
    const corners = [
      [m, m, 1, 1],
      [w - m, m, -1, 1],
      [m, h - m, 1, -1],
      [w - m, h - m, -1, -1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx, cy + sy * arm);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + sx * arm, cy);
      ctx.stroke();
      ctx.fillStyle = 'rgba(245, 194, 88, 0.58)';
      ctx.beginPath();
      ctx.arc(cx + sx * 12, cy + sy * 12, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawBellIcon(cx, cy, r, swingRad, color) {
    ctx.save();
    ctx.translate(cx, cy - r * 0.45);
    ctx.rotate(swingRad);
    ctx.translate(0, r * 0.45);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, -r * 0.65, r * 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.52);
    ctx.bezierCurveTo(r * 0.52, -r * 0.52, r * 0.58, r * 0.12, r * 0.72, r * 0.36);
    ctx.lineTo(-r * 0.72, r * 0.36);
    ctx.bezierCurveTo(-r * 0.58, r * 0.12, -r * 0.52, -r * 0.52, 0, -r * 0.52);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, r * 0.48, r * 0.18, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawSubscribeBurst(cx, cy, elapsed, seedKey) {
    if (elapsed <= 0 || elapsed > 1.8) return;
    const u = elapsed / 1.8;
    const rand = mulberry32(hashStr(seedKey));
    const colors = ['#f5c258', '#eb5e4a', '#fff2cc', '#4ac98b', '#f2a44c'];
    ctx.save();
    for (let i = 0; i < 34; i++) {
      const ang = rand() * Math.PI * 2;
      const spd = 120 + rand() * 340;
      const dist = spd * (1 - Math.pow(1 - u, 2.4));
      const x = cx + Math.cos(ang) * dist;
      const y = cy + Math.sin(ang) * dist + u * u * 70;
      const alpha = Math.max(0, 1 - Math.pow(u, 1.5));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang + u * 5);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = colors[i % colors.length];
      ctx.beginPath();
      if (i % 2 === 0) {
        ctx.ellipse(0, 0, 8 + rand() * 6, 4 + rand() * 3, 0, 0, Math.PI * 2);
      } else {
        ctx.arc(0, 0, 3.5 + rand() * 4.5, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  function drawLogoFitted(cx, cy, maxH, maxW, scale) {
    if (state.logoImg) {
      const iw = state.logoImg.width;
      const ih = state.logoImg.height;
      const ratio = iw / Math.max(1, ih);
      let dh = maxH * scale;
      let dw = dh * ratio;
      if (dw > maxW * scale) {
        dw = maxW * scale;
        dh = dw / ratio;
      }
      ctx.drawImage(state.logoImg, cx - dw * 0.5, cy - dh * 0.5, dw, dh);
      return { x: cx - dw * 0.5, y: cy - dh * 0.5, w: dw, h: dh };
    }
    ctx.fillStyle = '#f5c258';
    ctx.font = `700 ${Math.round(maxH * 0.28)}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('eeZstories', cx, cy + maxH * 0.08);
    return { x: cx - maxW * 0.4, y: cy - maxH * 0.2, w: maxW * 0.8, h: maxH * 0.4 };
  }

  window.renderBrandingCardFrame = (cfg, localFrame, totalFrames, fps) => {
    const w = state.width;
    const h = state.height;
    const tSec = localFrame / fps;
    const durSec = totalFrames / fps;
    const isVertical = h > w;

    // Two-column theatrical hero on 16:9, stacked centered on 9:16
    const logoCx = isVertical ? w * 0.5 : w * 0.30;
    const logoCy = isVertical ? h * 0.30 : h * 0.48;
    drawRoyalCardBackdrop(tSec, w, h, logoCx, logoCy, cfg.background_hex || '#121418');
    drawParticles('STAR_TWINKLE', tSec * 0.9, 'branding_stars');
    drawParticles('DUST_MOTES', tSec * 0.7, 'branding_motes');

    // Staggered entrance animations
    const logoIn = cosineEase(Math.min(1, tSec / 0.65));
    const textIn = cosineEase(Math.max(0, Math.min(1, (tSec - 0.22) / 0.65)));
    const btnIn = cosineEase(Math.max(0, Math.min(1, (tSec - 0.52) / 0.55)));
    const clickTime = Math.min(durSec * 0.48, 2.35);
    const clicked = tSec >= clickTime;
    const clickElapsed = Math.max(0, tSec - clickTime);

    // Warm radiant disk glow behind the eeZstories emblem
    const logoHalo = ctx.createRadialGradient(logoCx, logoCy, 20, logoCx, logoCy, Math.min(w, h) * 0.30);
    logoHalo.addColorStop(0.0, 'rgba(255, 212, 118, 0.28)');
    logoHalo.addColorStop(0.55, 'rgba(218, 92, 58, 0.12)');
    logoHalo.addColorStop(1.0, 'rgba(218, 92, 58, 0.0)');
    ctx.fillStyle = logoHalo;
    ctx.beginPath();
    ctx.arc(logoCx, logoCy, Math.min(w, h) * 0.30, 0, Math.PI * 2);
    ctx.fill();

    // Floating logo emblem with subtle breathe
    const breathe = 1.0 + 0.025 * Math.sin(tSec * 2.1);
    const logoScale = (0.86 + 0.14 * logoIn) * breathe;
    const logoBob = Math.sin(tSec * 1.9) * 6;
    ctx.save();
    ctx.globalAlpha = logoIn;
    ctx.shadowColor = 'rgba(245, 194, 88, 0.35)';
    ctx.shadowBlur = 32;
    drawLogoFitted(logoCx, logoCy + logoBob, isVertical ? h * 0.36 : h * 0.62, isVertical ? w * 0.58 : w * 0.34, logoScale);
    ctx.restore();

    // Subtle shimmer ribbon sweeping diagonally across the logo region (1.0s -> 2.1s)
    if (tSec > 0.85 && tSec < 2.15) {
      const su = (tSec - 0.85) / 1.3;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.18 * Math.sin(su * Math.PI);
      const sx = logoCx - 260 + su * 520;
      const sg = ctx.createLinearGradient(sx - 60, logoCy - 200, sx + 60, logoCy + 200);
      sg.addColorStop(0, 'rgba(255,230,150,0)');
      sg.addColorStop(0.5, 'rgba(255,230,150,1)');
      sg.addColorStop(1, 'rgba(255,230,150,0)');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(logoCx, logoCy, Math.min(w, h) * 0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Right column (16:9) or lower block (9:16): Polite warm Indian subscribe invitation (English only)
    const tx = isVertical ? w * 0.5 : w * 0.66;
    const maxTextW = isVertical ? w * 0.84 : w * 0.44;
    const align = isVertical ? 'center' : 'left';
    const anchorX = isVertical ? tx : w * 0.48;
    const baseY = isVertical ? h * 0.56 : h * 0.31;

    ctx.save();
    ctx.globalAlpha = textIn;
    const slideY = (1 - textIn) * 26;
    ctx.translate(0, slideY);

    // Eyebrow pill ("NAMASTE · WELCOME TO")
    const eyeText = cfg.eyebrow || 'NAMASTE  ·  WELCOME TO';
    const eyeSize = Math.round(Math.min(w, h) * 0.022);
    ctx.font = `700 ${eyeSize}px "Segoe UI", system-ui, sans-serif`;
    const eyeW = ctx.measureText(eyeText).width + 44;
    const eyeH = eyeSize * 1.95;
    const eyeX = isVertical ? (anchorX - eyeW * 0.5) : anchorX;
    ctx.fillStyle = 'rgba(245, 194, 88, 0.14)';
    ctx.strokeStyle = 'rgba(245, 194, 88, 0.68)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(eyeX, baseY - eyeH * 0.5, eyeW, eyeH, eyeH * 0.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#f8d27a';
    ctx.textAlign = 'center';
    ctx.fillText(eyeText, eyeX + eyeW * 0.5, baseY + eyeSize * 0.34);

    // Main Headline
    const headText = cfg.headline || 'Please Subscribe & Join Our Story Family';
    const headSize = Math.round(Math.min(w, h) * 0.056);
    const headFont = `700 ${headSize}px "Segoe UI", system-ui, sans-serif`;
    const headLines = wrapTeluguText(headText, maxTextW, headFont).slice(0, 2);
    ctx.font = headFont;
    ctx.fillStyle = '#fff6e5';
    ctx.textAlign = align;
    const headStartY = baseY + eyeH * 0.95 + headSize * 0.72;
    headLines.forEach((ln, idx) => ctx.fillText(ln, anchorX, headStartY + idx * headSize * 1.18));

    // Decorative gold divider
    const divY = headStartY + (headLines.length - 1) * headSize * 1.18 + headSize * 0.52;
    const divW = Math.min(220, maxTextW * 0.35);
    const divX = isVertical ? (anchorX - divW * 0.5) : anchorX;
    const divGrad = ctx.createLinearGradient(divX, divY, divX + divW, divY);
    divGrad.addColorStop(0.0, '#f5c258');
    divGrad.addColorStop(1.0, 'rgba(245, 194, 88, 0.0)');
    ctx.fillStyle = divGrad;
    ctx.fillRect(divX, divY, divW, 4);

    // Warm polite Indian subline
    const subText = cfg.subline || 'If you enjoyed this, kindly like, share & subscribe for more timeless epics!';
    const subSize = Math.round(Math.min(w, h) * 0.027);
    const subFont = `400 ${subSize}px "Segoe UI", system-ui, sans-serif`;
    const subLines = wrapTeluguText(subText, maxTextW, subFont).slice(0, 2);
    ctx.font = subFont;
    ctx.fillStyle = 'rgba(242, 232, 214, 0.92)';
    ctx.textAlign = align;
    const subStartY = divY + subSize * 1.55;
    subLines.forEach((ln, idx) => ctx.fillText(ln, anchorX, subStartY + idx * subSize * 1.4));
    ctx.restore();

    // Animated YouTube SUBSCRIBE pill button + ringing golden bell + tap confetti burst!
    const btnW = Math.round(Math.min(w, h) * 0.39);
    const btnH = Math.round(Math.min(w, h) * 0.088);
    const btnCx = isVertical ? w * 0.5 : (anchorX + btnW * 0.5);
    const btnCy = isVertical ? (h * 0.80) : (subStartY + Math.max(1, subLines.length) * subSize * 1.4 + btnH * 0.88);
    const tapPop = clicked && clickElapsed < 0.25 ? (1.0 - 0.07 * Math.sin((clickElapsed / 0.25) * Math.PI)) : 1.0;
    const pulse = !clicked ? (1.0 + 0.028 * Math.sin(tSec * 5.2)) : 1.0;
    const bScale = (0.85 + 0.15 * btnIn) * pulse * tapPop;

    drawSubscribeBurst(btnCx, btnCy, clickElapsed, 'sub_burst_ep1');

    ctx.save();
    ctx.globalAlpha = btnIn;
    ctx.translate(btnCx, btnCy);
    ctx.scale(bScale, bScale);

    // Button shadow glow
    ctx.shadowColor = clicked ? 'rgba(54, 190, 126, 0.45)' : 'rgba(229, 57, 53, 0.52)';
    ctx.shadowBlur = 28;
    ctx.fillStyle = clicked ? '#1e7e55' : '#d93025';
    ctx.beginPath();
    ctx.roundRect(-btnW * 0.5, -btnH * 0.5, btnW, btnH, btnH * 0.5);
    ctx.fill();
    ctx.shadowBlur = 0;

    // Subtle crisp gold border rim
    ctx.strokeStyle = clicked ? '#7ae0b0' : '#ffd57e';
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Bell icon swinging joyfully after click (generous gap from label)
    const bellSwing = clicked ? Math.sin(clickElapsed * 18) * Math.exp(-clickElapsed * 2.4) * 0.42 : Math.sin(tSec * 3.0) * 0.10;
    drawBellIcon(-btnW * 0.355, 0, btnH * 0.26, bellSwing, clicked ? '#fff5cf' : '#fff6e5');

    // Label
    const lbl = clicked ? `${cfg.cta_done_label || 'SUBSCRIBED'}  ✓` : (cfg.cta_label || 'SUBSCRIBE');
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 ${Math.round(btnH * 0.33)}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(lbl, btnW * 0.07, btnH * 0.12);
    ctx.restore();

    // Footer series ribbon
    if (cfg.footer) {
      ctx.save();
      ctx.globalAlpha = textIn * 0.80;
      ctx.fillStyle = '#e7be6a';
      ctx.font = `600 ${Math.round(Math.min(w, h) * 0.018)}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(cfg.footer, w * 0.5, h * 0.925);
      ctx.restore();
    }

    // Subtle golden 5s progress hairline along bottom edge
    const prog = totalFrames > 1 ? localFrame / (totalFrames - 1) : 1;
    ctx.fillStyle = 'rgba(245, 194, 88, 0.20)';
    ctx.fillRect(0, h - 6, w, 6);
    const pg = ctx.createLinearGradient(0, 0, w * prog, 0);
    pg.addColorStop(0, '#c85038');
    pg.addColorStop(1, '#f5c258');
    ctx.fillStyle = pg;
    ctx.fillRect(0, h - 6, w * prog, 6);

    // Smooth theatrical fade-in / fade-out from #121418
    const fadeIn = Math.min(1, cosineEase(tSec / 0.50));
    const fadeOut = Math.min(1, cosineEase((durSec - tSec) / 0.50));
    const cover = 1.0 - Math.max(0, Math.min(1, fadeIn * fadeOut));
    if (cover > 0.002) {
      ctx.fillStyle = `rgba(18, 20, 24, ${cover})`;
      ctx.fillRect(0, 0, w, h);
    }
  };

  function drawEndScreenSlot(x, y, sw, sh, label, title, sub, iconType, tSec, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha;
    // Soft translucent glass panel with subtle gold hairline (clean safe zone for YouTube Studio overlays)
    ctx.fillStyle = 'rgba(24, 27, 38, 0.72)';
    ctx.strokeStyle = 'rgba(245, 194, 88, 0.58)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.roundRect(x, y, sw, sh, 20);
    ctx.fill();
    ctx.stroke();

    // Inner subtle dashed safe-area frame
    ctx.strokeStyle = 'rgba(245, 194, 88, 0.22)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([8, 8]);
    ctx.beginPath();
    ctx.roundRect(x + 12, y + 12, sw - 24, sh - 24, 14);
    ctx.stroke();
    ctx.setLineDash([]);

    // Top badge
    ctx.fillStyle = '#f5c258';
    ctx.font = `700 ${Math.round(sh * 0.068)}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(label, x + sw * 0.5, y + sh * 0.21);

    // Center icon (play circle or playlist lines)
    const icy = y + sh * 0.50;
    const pulse = 1.0 + 0.04 * Math.sin(tSec * 2.8);
    ctx.save();
    ctx.translate(x + sw * 0.5, icy);
    ctx.scale(pulse, pulse);
    ctx.fillStyle = 'rgba(245, 194, 88, 0.16)';
    ctx.strokeStyle = '#f5c258';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, sh * 0.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fff5e0';
    if (iconType === 'play') {
      const pr = sh * 0.062;
      ctx.beginPath();
      ctx.moveTo(-pr * 0.45, -pr * 0.85);
      ctx.lineTo(pr * 0.95, 0);
      ctx.lineTo(-pr * 0.45, pr * 0.85);
      ctx.closePath();
      ctx.fill();
    } else {
      const bw = sh * 0.12;
      for (let i = -1; i <= 1; i++) {
        ctx.fillRect(-bw * 0.55, i * (sh * 0.048) - 2.5, bw * (i === 1 ? 0.72 : 1.0), 5);
      }
    }
    ctx.restore();

    // Title & subtitle
    ctx.fillStyle = '#fff6e5';
    ctx.font = `700 ${Math.round(sh * 0.088)}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(title, x + sw * 0.5, y + sh * 0.77);
    if (sub) {
      ctx.fillStyle = 'rgba(232, 220, 198, 0.86)';
      ctx.font = `400 ${Math.round(sh * 0.058)}px "Segoe UI", system-ui, sans-serif`;
      ctx.fillText(sub, x + sw * 0.5, y + sh * 0.88);
    }
    ctx.restore();
  }

  window.renderOutroFrame = (cfg, localFrame, totalFrames, fps) => {
    const w = state.width;
    const h = state.height;
    const tSec = localFrame / fps;
    const durSec = totalFrames / fps;
    const isVertical = h > w;

    drawRoyalCardBackdrop(tSec, w, h, w * 0.5, h * 0.48, cfg.background_hex || '#121418');
    drawParticles('STAR_TWINKLE', tSec * 0.8, 'outro_stars');
    drawParticles('PETALS_DRIFT', tSec * 0.55, 'outro_petals');

    const enter = cosineEase(Math.min(1, tSec / 0.70));
    const slotIn = cosineEase(Math.max(0, Math.min(1, (tSec - 0.30) / 0.65)));

    // Header banner
    ctx.save();
    ctx.globalAlpha = enter;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff6e5';
    ctx.font = `700 ${Math.round(Math.min(w, h) * 0.056)}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(cfg.header || 'Thank You for Watching!', w * 0.5, h * 0.145);

    ctx.fillStyle = '#f2cf7c';
    ctx.font = `500 ${Math.round(Math.min(w, h) * 0.025)}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillText(
      cfg.subline || 'Namaste  ·  Join the eeZstories family for more timeless epics',
      w * 0.5,
      h * 0.205
    );
    ctx.restore();

    if (!isVertical) {
      // YouTube End Screen 3-column layout: Left 16:9 Watch Next | Center Subscribe Circle + Logo | Right 16:9 Playlist
      const slotW = Math.round(w * 0.295); // 566 px @ 1920
      const slotH = Math.round(slotW * (9 / 16)); // 318 px (exact 16:9!)
      const slotY = Math.round(h * 0.36);

      drawEndScreenSlot(
        Math.round(w * 0.055), slotY, slotW, slotH,
        cfg.watch_next_label || 'WATCH NEXT',
        cfg.watch_next_title || 'Bala Kanda · Episode 02',
        cfg.watch_next_sub || 'Divine Payasam & Birth of Rama',
        'play', tSec, slotIn
      );

      drawEndScreenSlot(
        Math.round(w * 0.945 - slotW), slotY, slotW, slotH,
        cfg.playlist_label || 'FULL SERIES PLAYLIST',
        cfg.playlist_title || 'Ramayana for Kids',
        cfg.playlist_sub || 'Achcha Telugu Ramayanamu',
        'playlist', tSec, slotIn
      );

      // Center Subscribe circle + transparent eeZstories logo
      const ccx = w * 0.5;
      const ccy = h * 0.49;
      const ringR = Math.min(w, h) * 0.155;
      ctx.save();
      ctx.globalAlpha = enter;
      const ringPulse = 1.0 + 0.025 * Math.sin(tSec * 2.6);
      ctx.translate(ccx, ccy);
      ctx.scale(ringPulse, ringPulse);
      ctx.fillStyle = 'rgba(18, 20, 24, 0.72)';
      ctx.strokeStyle = 'rgba(245, 194, 88, 0.78)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, 0, ringR, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Rotating dashed outer halo
      ctx.save();
      ctx.rotate(-tSec * 0.28);
      ctx.strokeStyle = 'rgba(235, 94, 74, 0.52)';
      ctx.lineWidth = 2.4;
      ctx.setLineDash([12, 16]);
      ctx.beginPath();
      ctx.arc(0, 0, ringR + 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = enter;
      drawLogoFitted(ccx, ccy, ringR * 1.48, ringR * 1.48, 1.0);
      ctx.restore();

      // Center Subscribe pill below circle
      const subY = ccy + ringR + 48;
      const pw = 230, ph = 52;
      ctx.save();
      ctx.globalAlpha = slotIn;
      ctx.fillStyle = '#d93025';
      ctx.strokeStyle = '#ffd57e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(ccx - pw * 0.5, subY - ph * 0.5, pw, ph, ph * 0.5);
      ctx.fill();
      ctx.stroke();
      drawBellIcon(ccx - 74, subY, 13, Math.sin(tSec * 3.8) * 0.16, '#fff6e5');
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 22px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(cfg.subscribe_label || 'SUBSCRIBE', ccx + 14, subY + 8);
      ctx.restore();
    } else {
      // Vertical 9:16 clean stacked outro
      ctx.save();
      ctx.globalAlpha = enter;
      drawLogoFitted(w * 0.5, h * 0.48, h * 0.36, w * 0.62, 1.0 + 0.03 * Math.sin(tSec * 2));
      ctx.restore();
    }

    if (cfg.tagline) {
      ctx.save();
      ctx.globalAlpha = enter;
      ctx.fillStyle = '#f2cf7c';
      ctx.font = `500 ${Math.round(Math.min(w, h) * 0.025)}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(cfg.tagline, w * 0.5, h * 0.905);
      ctx.restore();
    }

    // Smooth fade-in and gentle ending fade-out matched to audio
    const fadeIn = Math.min(1, cosineEase(tSec / 0.60));
    const fadeOut = Math.min(1, cosineEase((durSec - tSec) / 0.90));
    const cover = 1.0 - Math.max(0, Math.min(1, fadeIn * fadeOut));
    if (cover > 0.002) {
      ctx.fillStyle = `rgba(18, 20, 24, ${cover})`;
      ctx.fillRect(0, 0, w, h);
    }
  };
})();
