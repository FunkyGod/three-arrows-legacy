(function () {
  'use strict';
  var D = window.GAME_DATA;
  var E = window.LYEngine;
  if (!D || !E) {
    document.body.innerHTML = '<div style="color:#EFE6D3;padding:40px;text-align:center;font-family:serif">数据加载失败，请确认 game-data.js 与 engine.js 已加载。</div>';
    return;
  }
  var story = D.story, meta = story.meta, assets = D.assets;
  var nodes = {}, events = [], endingNodes = [];
  story.nodes.forEach(function (n) { nodes[n.id] = n; if (n.type === 'event') events.push(n); else if (n.type === 'ending') endingNodes.push(n); });
  events.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
  var totalEvents = events.length;
  var charsById = {}, charsByName = {};
  story.characters.forEach(function (c) { charsById[c.id] = c; charsByName[c.name] = c; });
  var acts = meta.acts || [], chapters = story.chapters || [], docTypes = meta.docTypes || [];
  var docTypeMap = {}; docTypes.forEach(function (d) { docTypeMap[d.id] = d; });

  var LS_SAVE = 'ly_save_v1', LS_SLOTS = 'ly_slots_v1', LS_ENDINGS = 'ly_endings_v1', LS_SETTINGS = 'ly_settings_v1', LS_TAUNTS = 'ly_taunts_v1';
  var settings = { timer: true, hint: true, sound: true, haptics: true, music: true, volume: 80, motion: true, size: 0 };
  var audioUnlocked = false;
  var unlocked = [];
  var collectedTaunts = {};
  var state = null, currentNode = null, pendingRecord = null, interludeNext = null, lockedChoice = false;
  var screenName = 'cover', sheetOpen = false, currentEndingData = null, timerState = null, toastTimer = null, audioCtx = null, preloaded = {};
  var pendingNotices = [];

  var ICON_CHARS = { troops: '兵', supplies: '粮', favor: '望', dread: '忌' };
  var POV_LEADER = { likeyong: 'likeyong', licunxu: 'licunxu', lisiyuan: 'lisiyuan', licongke: 'licongke', liconghou: 'liconghou' };
  var ENDING_GLYPH = { e1: '玄', e2: '虎', e3: '驿', e4: '曲', e5: '诏', e6: '印', e7: '雁', e8: '狼' };
  var CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

  function $(id) { return document.getElementById(id); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function quoteHtml(s) {
    var out = esc(s);
    out = out.replace(/“([^”]*)”/g, '<span class="q">“$1”</span>');
    return out.replace(/\n/g, '<br>');
  }
  function stripChronicle(s) { return String(s || '').replace(/^史臣曰[：:]\s*/, ''); }
  function readJSON(key, fallback) { try { var raw = localStorage.getItem(key); if (!raw) return fallback; var v = JSON.parse(raw); return v == null ? fallback : v; } catch (e) { return fallback; } }
  function writeJSON(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} }
  function removeKey(key) { try { localStorage.removeItem(key); } catch (e) {} }

  function actInfo(id) { return acts.find(function (a) { return a.id === id; }) || null; }
  function chapterInfo(id) { return chapters.find(function (c) { return c.id === id; }) || null; }
  function sceneForChapter(ch) { return assets.scenes['ch' + pad(ch)] || assets.scenes.ch01 || assets.coverBg; }
  function chapterFirstOrder(ch) { var list = events.filter(function (n) { return n.chapter === ch; }); return list.length ? list[0].order : 999; }

  /* ---------- 声音 ---------- */
  function ensureAudio() {
    if (window.LYMusic) { try { window.LYMusic.init(); } catch (e) {} }
    if (!settings.sound) return null;
    if (!audioCtx) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { audioCtx = new AC(); } catch (e) { return null; }
    }
    if (audioCtx.state === 'suspended') { try { audioCtx.resume(); } catch (e) {} }
    return audioCtx;
  }
  function tone(freq, dur, type, gain, delay, endFreq) {
    var ctx = ensureAudio(); if (!ctx) return;
    try {
      var t0 = ctx.currentTime + (delay || 0), o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t0);
      if (endFreq) o.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
      g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(gain || 0.05, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g); g.connect(ctx.destination); o.start(t0); o.stop(t0 + dur + 0.03);
    } catch (e) {}
  }
  function noiseBurst(dur, gain) {
    var ctx = ensureAudio(); if (!ctx) return;
    try {
      var len = Math.floor(ctx.sampleRate * dur), buf = ctx.createBuffer(1, len, ctx.sampleRate), data = buf.getChannelData(0);
      for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      var src = ctx.createBufferSource(); src.buffer = buf;
      var g = ctx.createGain(); g.gain.value = gain || 0.03;
      var f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900;
      src.connect(f); f.connect(g); g.connect(ctx.destination); src.start();
    } catch (e) {}
  }
  function sfx(name) {
    if (!settings.sound) return;
    if (name === 'drum') { tone(96, 0.22, 'sine', 0.18, 0, 42); noiseBurst(0.12, 0.04); }
    else if (name === 'tick') { tone(1050, 0.03, 'square', 0.02); }
    else if (name === 'page') { noiseBurst(0.08, 0.03); }
    else if (name === 'stamp') { tone(70, 0.4, 'sine', 0.2, 0, 40); noiseBurst(0.05, 0.05); }
    else if (name === 'ending') { tone(70, 0.7, 'sine', 0.2, 0, 36); tone(142, 0.45, 'triangle', 0.05, 0.06, 70); }
    else if (name === 'turn') { noiseBurst(0.16, 0.05); tone(180, 0.16, 'triangle', 0.045, 0, 90); }
  }
  function vibrate(ms) { if (!settings.haptics || !navigator.vibrate) return; try { navigator.vibrate(ms); } catch (e) {} }
  function toast(msg) {
    var el = $('toast'); if (!el) return; el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  /* ---------- 战火 FX 与激烈配乐 ---------- */
  var fxCanvas = null, fxCtx = null, fxParticles = [], fxTheme = 'none', fxRaf = 0, fxLast = 0, fxReduced = false, fxW = 390, fxH = 844, fxDirty = false;
  function initFx() {
    fxCanvas = $('fx-canvas'); if (!fxCanvas) return;
    fxCtx = fxCanvas.getContext('2d');
    applyMotionSetting();
    fxResize();
    window.addEventListener('resize', fxResize);
  }
  function applyMotionSetting() {
    var systemReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    fxReduced = !settings.motion || !!systemReduced;
    document.documentElement.classList.toggle('reduce-motion', fxReduced);
    if (fxReduced) {
      cancelAnimationFrame(fxRaf); fxRaf = 0; fxParticles = [];
      if (fxCtx) fxCtx.clearRect(0, 0, fxW, fxH);
    } else if (fxCtx && !fxRaf) { fxLast = 0; fxRaf = requestAnimationFrame(fxLoop); }
  }
  function fxResize() {
    if (!fxCanvas) return;
    var r = $('device').getBoundingClientRect(); fxW = Math.max(1, r.width); fxH = Math.max(1, r.height);
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    fxCanvas.width = Math.round(fxW * dpr); fxCanvas.height = Math.round(fxH * dpr);
    if (fxCtx) fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fxDirty = true;
  }
  var FX_THEME = {
    snow: { count: 46, mode: 'fall', colors: ['#EFE6D3', '#DCCBA8', '#FFFFFF'] },
    ash: { count: 44, mode: 'ash', colors: ['#8f8a7d', '#b7ad98', '#5A5E5A', '#DCCBA8'] },
    dust: { count: 36, mode: 'dust', colors: ['#C9A45C', '#8f8a7d', '#DCCBA8'] },
    embers: { count: 46, mode: 'rise', colors: ['#C9A45C', '#E1C17F', '#A82A1F', '#ff9d4d'] },
    fire: { count: 72, mode: 'rise', colors: ['#A82A1F', '#ff7a33', '#E1C17F', '#ffb347', '#ffd98a'] },
  };
  function fxNewParticle(theme, initial) {
    var cfg = FX_THEME[theme] || FX_THEME.embers, col = cfg.colors[Math.floor(Math.random() * cfg.colors.length)];
    var p = { color: col, x: Math.random() * fxW, y: 0, vx: 0, vy: 0, r: 1 + Math.random() * 1.6, a: 0.35 + Math.random() * 0.5, life: 0, age: 0, flicker: Math.random() * 6, spin: (Math.random() - 0.5) * 0.8 };
    if (cfg.mode === 'fall' || cfg.mode === 'ash') {
      p.x = Math.random() * fxW; p.y = initial ? Math.random() * fxH : -12; p.vx = (cfg.mode === 'ash' ? -8 - Math.random() * 22 : -10 + Math.random() * 20); p.vy = 16 + Math.random() * 44; p.r = cfg.mode === 'ash' ? 1 + Math.random() * 2.2 : 0.8 + Math.random() * 1.8; p.life = 8 + Math.random() * 7;
    } else if (cfg.mode === 'dust') {
      p.x = initial ? Math.random() * fxW : -14; p.y = Math.random() * fxH; p.vx = 22 + Math.random() * 46; p.vy = -4 + Math.random() * 10; p.life = 6 + Math.random() * 6; p.a = 0.18 + Math.random() * 0.28;
    } else {
      p.x = Math.random() * fxW; p.y = initial ? Math.random() * fxH : fxH + 10 + Math.random() * 30; p.vx = -16 + Math.random() * 32; p.vy = -(26 + Math.random() * 72); p.r = theme === 'fire' ? 1.1 + Math.random() * 2.2 : 0.9 + Math.random() * 1.8; p.life = 5 + Math.random() * 6; p.a = theme === 'fire' ? 0.55 + Math.random() * 0.45 : 0.35 + Math.random() * 0.45;
    }
    return p;
  }
  function setFxTheme(theme) {
    fxTheme = theme || 'none';
    if (fxReduced) { if (fxCtx && fxCanvas) fxCtx.clearRect(0, 0, fxW, fxH); return; }
    var cfg = FX_THEME[fxTheme];
    if (!cfg) { fxParticles = fxParticles.filter(function (p) { return p.burst; }); fxDirty = true; return; }
    var next = [];
    for (var i = 0; i < cfg.count; i++) next.push(fxNewParticle(fxTheme, true));
    fxParticles.forEach(function (p) { if (p.burst) next.push(p); });
    fxParticles = next; fxDirty = true;
  }
  function fxBurst(kind) {
    if (fxReduced) return;
    var cols = kind === 'red' ? ['#A82A1F', '#ff5a36', '#E1C17F', '#ffd98a'] : kind === 'fire' ? ['#A82A1F', '#ff7a33', '#E1C17F', '#ffd98a'] : ['#C9A45C', '#E1C17F', '#F7EBD3', '#ffcf7a'];
    var n = kind === 'red' ? 36 : 30;
    var cx = fxW * 0.5, cy = fxH * 0.34;
    for (var i = 0; i < n; i++) {
      var ang = Math.random() * Math.PI * 2, sp = 60 + Math.random() * 260;
      fxParticles.push({ burst: true, color: cols[Math.floor(Math.random() * cols.length)], x: cx + (Math.random() - 0.5) * 60, y: cy + (Math.random() - 0.5) * 40, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp * 0.7 - 40, r: 1 + Math.random() * 2.4, a: 0.9, life: 0.45 + Math.random() * 0.55, age: 0, flicker: 0 });
    }
    fxDirty = true;
  }
  function fxLoop(ts) {
    fxRaf = requestAnimationFrame(fxLoop);
    if (!fxCtx) return;
    if (document.hidden) { fxLast = ts; return; }
    var dt = Math.min(0.05, (ts - (fxLast || ts)) / 1000); fxLast = ts;
    var cfg = FX_THEME[fxTheme];
    if (cfg) {
      var steady = 0; for (var q = 0; q < fxParticles.length; q++) if (!fxParticles[q].burst) steady++;
      for (var a = 0; a < Math.min(3, cfg.count - steady); a++) fxParticles.push(fxNewParticle(fxTheme, false));
    }
    if (fxParticles.length === 0) { if (fxDirty) { fxCtx.clearRect(0, 0, fxW, fxH); fxDirty = false; } return; }
    fxCtx.clearRect(0, 0, fxW, fxH);
    var lighter = cfg && cfg.mode === 'rise';
    if (lighter) fxCtx.globalCompositeOperation = 'lighter';
    var kept = [];
    for (var i = 0; i < fxParticles.length; i++) {
      var p = fxParticles[i]; p.age += dt;
      if (p.burst) {
        p.vy += 260 * dt; p.vx *= 0.98; p.x += p.vx * dt; p.y += p.vy * dt;
        var k = 1 - p.age / p.life; if (k <= 0) continue;
        fxCtx.globalAlpha = Math.max(0, k) * p.a; fxCtx.fillStyle = p.color;
        fxCtx.beginPath(); fxCtx.arc(p.x, p.y, p.r * (0.5 + k * 0.8), 0, 6.283); fxCtx.fill();
        kept.push(p); continue;
      }
      p.flicker += dt * 6;
      if (cfg && cfg.mode === 'rise') {
        p.vx += Math.sin(p.flicker + p.y * 0.02) * 12 * dt; p.x += p.vx * dt * 0.55; p.y += p.vy * dt;
        if (p.y < -18 || p.age > p.life) p = fxNewParticle(fxTheme, false);
      } else if (cfg && (cfg.mode === 'fall' || cfg.mode === 'ash')) {
        p.x += (p.vx + Math.sin(p.flicker * 0.7 + p.y * 0.01) * 16) * dt; p.y += p.vy * dt;
        if (p.y > fxH + 14 || p.age > p.life) p = fxNewParticle(fxTheme, false);
      } else if (cfg && cfg.mode === 'dust') {
        p.x += p.vx * dt; p.y += p.vy * dt; if (p.x > fxW + 20 || p.age > p.life) p = fxNewParticle(fxTheme, false);
      }
      if (p.x < -24) p.x = fxW + 18; else if (p.x > fxW + 24) p.x = -18;
      var alpha = p.a; if (lighter) alpha *= 0.72 + 0.28 * Math.sin(p.flicker);
      fxCtx.globalAlpha = Math.max(0, Math.min(1, alpha)); fxCtx.fillStyle = p.color;
      if (cfg && cfg.mode === 'dust') fxCtx.fillRect(p.x, p.y, p.r * 5.5, p.r * 0.7);
      else { fxCtx.beginPath(); fxCtx.arc(p.x, p.y, p.r, 0, 6.283); fxCtx.fill(); }
      kept.push(p);
    }
    fxCtx.globalAlpha = 1; fxCtx.globalCompositeOperation = 'source-over';
    fxParticles = kept; fxDirty = !!cfg || kept.length > 0;
  }
  function fxSlash(red) {
    if (fxReduced) return;
    var el = $('fx-slash'); if (!el) return;
    el.classList.remove('go', 'red'); void el.offsetWidth; if (red) el.classList.add('red'); el.classList.add('go');
    setTimeout(function () { el.classList.remove('go', 'red'); }, 520);
  }
  function fxShake(hard) {
    if (fxReduced) return;
    var el = $('device'); if (!el) return;
    el.classList.remove('shake', 'shake-hard'); void el.offsetWidth; el.classList.add(hard ? 'shake-hard' : 'shake');
    setTimeout(function () { el.classList.remove('shake', 'shake-hard'); }, 560);
  }
  function updateVignette() {
    var v = $('fx-vignette'); if (!v) return;
    var hot = false;
    if (screenName === 'game' && state) hot = state.stats.dread >= 70 || state.stats.troops <= 20 || state.stats.supplies <= 10;
    else if (screenName === 'interlude') hot = true;
    else if (screenName === 'ending' && state) hot = state.endingId === 'e1' || state.endingId === 'e8';
    v.classList.toggle('hot', hot);
  }
  function updateFxForScreen() {
    var theme = 'none';
    if (screenName === 'game' && currentNode) {
      var map = { 1: 'snow', 2: 'embers', 3: 'ash', 4: 'snow', 5: 'ash', 6: 'embers', 7: 'embers', 8: 'ash', 9: 'dust', 10: 'fire' };
      theme = map[currentNode.chapter] || 'embers';
    } else if (screenName === 'cover') theme = 'embers';
    else if (screenName === 'chapters') theme = 'ash';
    else if (screenName === 'interlude') theme = 'embers';
    else if (screenName === 'ending') theme = state && (state.endingId === 'e1' || state.endingId === 'e8') ? 'fire' : 'embers';
    setFxTheme(theme);
    if (window.LYMusic && audioUnlocked && settings.music) { try { window.LYMusic.setAmbience(theme); } catch (e) {} }
  }
  function unlockAudio() {
    if (audioUnlocked) return; audioUnlocked = true;
    ensureAudio();
    if (window.LYMusic) { try { window.LYMusic.setEnabled(settings.music); } catch (e) {} }
    syncMusic();
    if (window.LYMusic && settings.music) { try { window.LYMusic.setAmbience(fxTheme); } catch (e) {} }
  }
  function musicConfig() {
    if (screenName === 'game' && currentNode) return { scene: 'game', opts: { act: currentNode.act, chapter: currentNode.chapter } };
    if (screenName === 'interlude') return { scene: 'interlude', opts: { act: currentNode ? currentNode.act : 1 } };
    if (screenName === 'ending') return { scene: 'ending', opts: { act: 5 } };
    return { scene: screenName, opts: {} };
  }
  function syncMusic() {
    if (!window.LYMusic || !audioUnlocked) return;
    if (!settings.music) { try { window.LYMusic.setEnabled(false); } catch (e) {} return; }
    try { window.LYMusic.setVolume(settings.volume / 100); window.LYMusic.setEnabled(true); var cfg = musicConfig(); window.LYMusic.setScene(cfg.scene, cfg.opts); } catch (e) {}
  }

  /* ---------- 头像 ---------- */
  function leaderForChar(c) {
    if (!c) return null;
    if (POV_LEADER[c.id]) return assets.leaders[POV_LEADER[c.id]];
    if (assets.leaders[c.id]) return assets.leaders[c.id];
    return null;
  }
  function speakerAvatar(name) {
    if (assets.speakerPortrait && assets.speakerPortrait[name]) return assets.speakerPortrait[name];
    var baseName = String(name).replace(/（[^）]*）/g, '').trim();
    if (assets.speakerPortrait && assets.speakerPortrait[baseName]) return assets.speakerPortrait[baseName];
    var c = charsByName[baseName];
    if (c) { var l = leaderForChar(c); if (l && l[0]) return l[0]; }
    return '';
  }
  function avatarHtml(name, cls) {
    var src = speakerAvatar(name);
    if (String(name).replace(/（[^）]*）/g, '') === '李克用' && currentNode && currentNode.order <= 3) src = assets.youthEmblem;
    if (src) return '<span class="' + (cls || 'dlg-face') + '"><img src="' + src + '" alt="' + esc(name) + '" loading="lazy"></span>';
    var first = String(name || '？').charAt(0);
    return '<span class="' + (cls || 'dlg-face') + '"><span class="seal-glyph">' + esc(first) + '</span></span>';
  }

  /* ---------- 存档 ---------- */
  function loadSettings() {
    var s = readJSON(LS_SETTINGS, null);
    if (s && typeof s === 'object') {
      settings.timer = s.timer !== false; settings.hint = s.hint !== false; settings.sound = s.sound !== false;
      settings.haptics = s.haptics !== false; settings.music = s.music !== false; settings.size = s.size === 1 ? 1 : 0;
      settings.motion = s.motion !== false;
      if (typeof s.volume === 'number' && isFinite(s.volume)) settings.volume = Math.max(0, Math.min(100, s.volume));
    }
    unlocked = readJSON(LS_ENDINGS, []);
    if (!Array.isArray(unlocked)) unlocked = [];
    unlocked = unlocked.filter(function (id) { return nodes[id] && nodes[id].type === 'ending'; });
    collectedTaunts = readJSON(LS_TAUNTS, {}) || {};
    applyFontSize();
  }
  function saveSettings() { writeJSON(LS_SETTINGS, settings); }
  function applyFontSize() { document.documentElement.style.setProperty('--body', settings.size === 1 ? '17.5px' : '15.5px'); }
  function saveState() { if (!state || !state.started) return; state.savedAt = Date.now(); writeJSON(LS_SAVE, state); }
  function loadSave() {
    var s = readJSON(LS_SAVE, null);
    if (!s || typeof s !== 'object') return null;
    var n = nodes[s.nodeId];
    if (!n || n.type !== 'event') return null;
    if (!s.stats || typeof s.stats.troops !== 'number') return null;
    if (!Array.isArray(s.flags)) s.flags = [];
    if (!Array.isArray(s.history)) s.history = [];
    if (typeof s.alignment !== 'number') s.alignment = 50;
    if (!s.shuffle || typeof s.shuffle !== 'object') s.shuffle = {};
    return s;
  }
  function refreshCover() {
    var hook = $('cover-motto');
    if (hook) hook.textContent = meta.hook || '';
    $('cover-bg').src = assets.coverBg;
    $('cover-person').src = assets.coverPerson;
    var save = loadSave();
    var cont = $('btn-resume');
    if (save) {
      cont.classList.remove('hidden');
      var nn = nodes[save.nodeId], chn = chapterInfo(nn.chapter), an = actInfo(nn.act);
      $('resume-sub').textContent = (an ? an.title : '') + ' · ' + (chn ? chn.title : '') + ' · 第 ' + (nn.order || 1) + ' / ' + totalEvents + ' 卡';
      $('btn-start').querySelector('.wood-main').innerHTML = '重开一局<small>覆盖旧档，从神武川重来</small>';
    } else {
      cont.classList.add('hidden');
      $('btn-start').querySelector('.wood-main').innerHTML = '落笔入卷<small>从神武川的一目开始</small>';
    }
    $('gallery-count').textContent = unlocked.length + '/8';
  }

  /* ---------- 屏幕 ---------- */
  function showScreen(name) {
    ['cover', 'chapters', 'game', 'interlude', 'ending'].forEach(function (s) {
      var el = $('screen-' + s); if (el) el.classList.toggle('active', s === name);
    });
    screenName = name;
    if (name !== 'game') stopTimer();
    updateVignette(); updateFxForScreen(); syncMusic();
  }

  /* ---------- HUD ---------- */
  function buildHud() {
    var box = $('hud');
    box.innerHTML = ['troops', 'supplies', 'favor', 'dread'].map(function (key) {
      var sm = meta.statMeta[key] || {};
      return '<div class="tally" data-key="' + key + '"><span class="seal">' + ICON_CHARS[key] + '</span>' +
        '<div class="t-body"><div class="value"><span class="t-val number">0</span><small>' + esc(sm.label || '') + '</small></div>' +
        '<div class="ticks"><i style="width:0%"></i></div></div></div>';
    }).join('');
  }
  function updateHud(deltas) {
    if (!state) return;
    ['troops', 'supplies', 'favor', 'dread'].forEach(function (key) {
      var el = document.querySelector('.tally[data-key="' + key + '"]'); if (!el) return;
      var v = Math.max(0, Math.min(100, state.stats[key]));
      el.querySelector('.t-val').textContent = v;
      el.querySelector('.ticks i').style.width = v + '%';
      el.classList.toggle('low', v <= 20);
      el.classList.toggle('danger', key === 'dread' && v >= 70);
      if (deltas && deltas[key]) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
    });
    updateVignette();
  }
  function flashDeltas(deltas) {
    if (!deltas) return;
    var layer = $('delta-layer');
    E.ALL_KEYS.forEach(function (key) {
      var v = deltas[key]; if (!v) return;
      var label = key === 'alignment' ? '史笔' : ((meta.statMeta[key] && meta.statMeta[key].label) || E.LABELS[key]);
      var div = document.createElement('div');
      div.className = 'delta-item ' + (v > 0 ? 'up' : 'down') + (key === 'alignment' ? ' align' : '');
      div.textContent = label + ' ' + (v > 0 ? '+' : '') + v;
      layer.appendChild(div);
      setTimeout(function () { if (div.parentNode) div.parentNode.removeChild(div); }, 1700);
    });
  }

  /* ---------- 计时器 ---------- */
  function stopTimer() {
    if (timerState && timerState.int) clearInterval(timerState.int);
    timerState = null;
    var el = $('btn-timer'); if (el) el.classList.add('hidden');
  }
  function pauseTimer() {
    if (!timerState || timerState.paused) return;
    timerState.remaining = Math.max(0, timerState.remaining - (performance.now() - timerState.last));
    timerState.last = performance.now(); timerState.paused = true;
  }
  function resumeTimer() {
    if (!timerState || !timerState.paused) return;
    timerState.paused = false; timerState.last = performance.now();
  }
  function startTimer(node) {
    stopTimer();
    var el = $('btn-timer');
    if (!node.timer || !settings.timer) { if (el) el.classList.add('hidden'); return; }
    var total = node.timer.seconds * 1000;
    var r = 14, C = 2 * Math.PI * r;
    var prog = $('timer-progress'); prog.style.strokeDasharray = C.toFixed(2); prog.style.strokeDashoffset = '0';
    el.classList.remove('hidden', 'warn');
    $('timer-num').textContent = String(node.timer.seconds);
    timerState = { node: node, total: total, remaining: total, last: performance.now(), timeoutOption: node.timer.timeoutOption,
      paused: sheetOpen || document.hidden, timedOut: false, lastSec: node.timer.seconds, int: null, C: C };
    timerState.int = setInterval(function () {
      if (!timerState) return;
      var now = performance.now();
      if (!timerState.paused && !sheetOpen && !document.hidden) timerState.remaining = Math.max(0, timerState.remaining - (now - timerState.last));
      timerState.last = now;
      var rem = timerState.remaining, frac = Math.max(0, Math.min(1, rem / timerState.total));
      prog.style.strokeDashoffset = (C * (1 - frac)).toFixed(2);
      var sec = Math.ceil(rem / 1000);
      if (sec !== timerState.lastSec) { timerState.lastSec = sec; if (sec <= 3 && sec > 0) sfx('tick'); }
      $('timer-num').textContent = String(Math.max(0, sec));
      el.classList.toggle('warn', rem <= 3000 && rem > 0);
      if (rem <= 0 && !timerState.timedOut && !sheetOpen && !document.hidden) {
        timerState.timedOut = true;
        var optId = timerState.timeoutOption; stopTimer();
        if (currentNode && !lockedChoice && !pendingRecord) chooseOption(optId, true);
      }
    }, 80);
  }

  /* ---------- 预加载 ---------- */
  function preloadPath(p) { if (!p || preloaded[p]) return; preloaded[p] = true; var im = new Image(); im.src = p; }
  function preloadNode(node) {
    if (!node) return;
    preloadPath(sceneForChapter(node.chapter));
    (node.options || []).forEach(function (o) {
      if (o.next && o.next.indexOf('@') !== 0 && nodes[o.next] && nodes[o.next].type === 'event') preloadPath(sceneForChapter(nodes[o.next].chapter));
    });
  }

  /* ---------- 渲染事件卡 ---------- */
  function getShuffledOptions(node) {
    if (!state.shuffle[node.id]) {
      var ids = node.options.map(function (o) { return o.id; });
      for (var i = ids.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = ids[i]; ids[i] = ids[j]; ids[j] = t; }
      state.shuffle[node.id] = ids;
    }
    var map = {}; node.options.forEach(function (o) { map[o.id] = o; });
    return state.shuffle[node.id].map(function (id) { return map[id]; }).filter(Boolean);
  }
  function renderCardArt(node) {
    var art = assets.cardArt && assets.cardArt[node.id];
    if (!art) return '';
    return '<figure class="card-art"><img src="' + art + '" alt="' + esc(node.title) + ' 事件图牍" loading="lazy"><figcaption><span class="stamp small">图</span>事件图牍 · 创作演绎</figcaption></figure>';
  }
  function renderDialogues(node) {
    if (!node.dialogues || !node.dialogues.length) return '';
    var lines = node.dialogues.map(function (d) {
      return '<div class="dlg-line">' + avatarHtml(d.speaker) +
        '<div class="dlg-text"><b>' + esc(d.speaker) + '</b><span class="dlg-quote">“' + esc(d.line) + '”</span></div></div>';
    }).join('');
    return '<div class="dialogues" aria-label="人物对白"><div class="dlg-head"><b>对白</b><span>创作演绎 · 非史书原文</span></div>' + lines + '</div>';
  }
  function renderNode(nodeId) {
    var node = nodes[nodeId];
    if (!node) { toast('剧情节点缺失：' + nodeId); return; }
    if (node.type === 'ending') { finishEnding(node.id, null); return; }
    stopTimer(); lockedChoice = false; pendingRecord = null;
    currentNode = node; state.nodeId = node.id;
    delete state.pending; delete state.interlude;
    state.maxOrder = Math.max(state.maxOrder || 0, node.order || 0);
    var act = actInfo(node.act), ch = chapterInfo(node.chapter);
    $('hud-act').textContent = '第' + CN[node.act] + '幕 · ' + (act ? act.title : '');
    $('hud-chapter').textContent = (ch ? '第' + CN[ch.id] + '章 · ' + ch.title : '') + ' · ' + pad(node.order || 1) + '/' + totalEvents;
    showScreen('game');
    $('scene-img').src = sceneForChapter(node.chapter);
    $('scene-caption').innerHTML = '<b>' + esc(node.year || '') + '</b>' + esc(node.place || '');
    var povName = node.povName || (charsById[node.pov] && charsById[node.pov].name) || '李克用';
    var povTitle = node.povTitle || '';
    var povLeader = node.pov === 'likeyong' && node.order <= 3 ? [assets.youthEmblem] : (POV_LEADER[node.pov] ? assets.leaders[POV_LEADER[node.pov]] : null);
    $('pov-chip').innerHTML = (povLeader ? '<img src="' + povLeader[0] + '" alt="' + esc(povName) + '">' : '<span class="seal-glyph">' + esc(povName.charAt(0)) + '</span>') +
      '<span>' + esc(povName) + '<small>' + esc(povTitle) + '</small></span>';
    updateHud(null);

    var doc = docTypeMap[node.docType] || { label: node.docType };
    var opts = getShuffledOptions(node);
    var letters = ['A', 'B', 'C', 'D'];
    var noticeHtml = pendingNotices.length ? pendingNotices.map(function (m) { return '<div class="whisper"><b>幕间结算</b>' + esc(m) + '</div>'; }).join('') : '';
    pendingNotices = [];
    var optHtml = opts.map(function (o, i) {
      var hint = '';
      if (settings.hint && o.misleading && o.hint) hint = o.hint;
      return '<button class="arrow-choice" type="button" data-id="' + esc(o.id) + '">' +
        '<span class="stamp">' + letters[i] + '</span><span class="opt-label">' + esc(o.label) + '</span></button>';
    }).join('');
    var whisper = '';
    if (settings.hint) {
      var mis = node.options.find(function (o) { return o.misleading && o.hint; });
      if (mis) whisper = '<p class="whisper"><b>低语</b>' + esc(mis.hint) + '</p>';
    }

    var html = noticeHtml +
      '<div class="letterheading"><div class="docmark"><b>' + esc(doc.label || '') + '</b>' + esc(node.docTitle || '') + '</div>' +
      '<span class="stamp">' + esc(node.docStamp || '唐') + '</span></div>' +
      '<h1>' + esc(node.title) + '</h1>' +
      '<div class="cardmeta"><span>' + esc(node.year || '') + '</span><span>·</span><span>' + esc(node.place || '') + '</span>' +
      '<span style="margin-left:auto" class="number">' + pad(node.order || 1) + ' / ' + totalEvents + '</span></div>' +
      '<div class="seam"></div>' +
      '<p class="cardbody">' + quoteHtml(node.body) + '</p>' +
      renderCardArt(node) +
      renderDialogues(node) +
      '<div class="choices" id="choices">' + optHtml + '</div>' +
      whisper +
      '<div class="story-tools"><button type="button" id="btn-card-note">考 · 本卡史实背景</button><span class="count">' + esc(node.id) + ' / POV ' + esc(povName) + '</span></div>';

    var paper = $('doc');
    paper.innerHTML = html;
    paper.classList.remove('enter'); void paper.offsetWidth; paper.classList.add('enter');
    paper.querySelectorAll('.arrow-choice').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (lockedChoice) return; btn.classList.add('tapped'); chooseOption(btn.getAttribute('data-id'), false);
      });
    });
    var noteBtn = $('btn-card-note');
    if (noteBtn) noteBtn.addEventListener('click', function () { openCardNote(node); });

    var page = $('game-page'); if (page) page.scrollTop = 0;
    saveState();
    startTimer(node);
    preloadNode(node);
    sfx('page');
  }

  function chooseOption(optionId, timedOut) {
    if (lockedChoice || !currentNode) return;
    var opt = E.getOption(currentNode, optionId);
    if (!opt) { toast('选项缺失'); return; }
    lockedChoice = true; stopTimer();
    var node = currentNode;
    var rec = E.applyOption(state, node, optionId, { timedOut: !!timedOut });
    pendingRecord = { node: node, rec: rec };
    state.pending = { nodeId: node.id, optionId: rec.optionId, timedOut: !!rec.timedOut };
    if (rec.taunt) { collectedTaunts[rec.optionId] = { t: rec.tauntType || '', s: rec.taunt || '' }; writeJSON(LS_TAUNTS, collectedTaunts); }
    saveState();
    updateHud(rec.deltas); flashDeltas(rec.deltas);
    sfx(rec.optionType === 'correct' ? 'stamp' : 'drum');
    if (window.LYMusic && audioUnlocked && settings.music) {
      try { window.LYMusic.stinger(rec.optionType === 'correct' ? 'correct' : (rec.misleading ? 'misleading' : 'wrong')); } catch (e) {}
    }
    var wrongPick = rec.optionType !== 'correct';
    fxBurst(rec.optionType === 'correct' ? 'gold' : (rec.optionType === 'misleading' ? 'red' : 'fire'));
    fxSlash(wrongPick); fxShake(wrongPick);
    vibrate(timedOut ? 26 : (wrongPick ? 22 : 14));
    renderFeedback(node, rec);
  }

  function deltaChipsHtml(deltas) {
    var arr = E.summarizeEffects(deltas);
    if (!arr.length) return '<span class="delta-chip">数值未变</span>';
    return arr.map(function (d) {
      var cls = (d.value > 0 ? 'up' : 'down') + (d.key === 'alignment' ? ' align' : '');
      var label = d.key === 'alignment' ? '史笔' : ((meta.statMeta[d.key] && meta.statMeta[d.key].label) || d.label);
      return '<span class="delta-chip ' + cls + '">' + esc(label) + ' ' + (d.value > 0 ? '+' : '') + d.value + '</span>';
    }).join('');
  }

  function renderFeedback(node, rec) {
    var idx = node.options.findIndex(function (o) { return o.id === rec.optionId; });
    var tauntHtml = '';
    if (rec.taunt) {
      var m = /^([^：:]{1,14})[：:]\s*([\s\S]+)$/.exec(rec.taunt);
      var speaker = m ? m[1] : '史臣';
      var body = m ? m[2] : rec.taunt;
      tauntHtml = '<div class="taunt-box"><div class="taunt-head"><span class="stamp">嘲</span><span>乱世嘲讽批注 · ' + esc(rec.tauntType || '') + '</span></div>' +
        '<p><span class="taunt-speaker">' + esc(speaker) + '</span>' + esc(body) + '</p></div>';
    }
    var revealHtml = (rec.misleading && rec.reveal) ? '<div class="reveal-box"><b>验 · 识破' + (rec.misleadType ? ' · ' + esc(rec.misleadType) : '') + '</b>' + esc(rec.reveal) + '</div>' : '';
    var html =
      '<div class="feedback">' +
        '<div class="feedback-top"><span class="stamp red">落笔</span><span class="feedback-choice">' + esc(rec.label) + '</span>' +
        (rec.timedOut ? '<span class="feedback-timeout">逾时 · 默认落子</span>' : '') + '</div>' +
        (rec.performance ? '<div class="perf-line"><b>落笔</b>' + quoteHtml(rec.performance) + '</div>' : '') +
        '<div class="delta-chips">' + deltaChipsHtml(rec.deltas) + '</div>' +
        '<p class="consequence">' + quoteHtml(rec.consequence) + '</p>' +
        revealHtml + tauntHtml +
        (rec.historyNote ? '<details class="ka"><summary><span class="stamp">考</span>史实小注<span class="ka-hint">点开对照史书</span></summary><p>' + esc(rec.historyNote) + '</p></details>' : '') +
        (rec.chronicle ? '<div class="chronicle-box"><span class="chronicle-tag">史臣曰</span><span>' + esc(stripChronicle(rec.chronicle)) + '</span></div>' : '') +
        '<button class="wood big btn-continue" id="btn-continue" type="button"><span class="stamp">继</span>' +
        '<span class="wood-main">' + (isLastNext(rec.next) ? '尘埃落定<small>看这一世的结局</small>' : '继续落笔<small>翻到下一页文书</small>') + '</span><span class="tail">→</span></button>' +
      '</div>';
    var paper = $('doc'); paper.innerHTML = html;
    paper.classList.remove('enter'); void paper.offsetWidth; paper.classList.add('enter');
    var page = $('game-page'); if (page) page.scrollTop = 0;
    var btn = $('btn-continue');
    if (btn) btn.addEventListener('click', continueAfterFeedback);
  }
  function isLastNext(next) { return typeof next === 'string' && (next.indexOf('@resolve:') === 0 || (nodes[next] && nodes[next].type === 'ending')); }

  function continueAfterFeedback() {
    if (!pendingRecord) return;
    var node = pendingRecord.node, rec = pendingRecord.rec;
    pendingRecord = null; delete state.pending;
    var next = rec.next, cpMessages = [];
    if (typeof next === 'string' && next.indexOf('@resolve:') === 0) {
      var cpId = next.slice('@resolve:'.length);
      var cp = E.resolveCheckpoint(state, cpId, meta, nodes);
      cpMessages = (cp.messages || []).slice();
      if (cp.endingId) { finishEnding(cp.endingId, cp.early || null, { messages: cpMessages, cpId: cpId }); return; }
      next = cp.nextId;
      if (next === null || next === undefined) { finishEnding(E.resolveEnding(state, meta), null, { messages: cpMessages, cpId: cpId }); return; }
    }
    if (!next) { finishEnding(E.resolveEnding(state, meta), null, {}); return; }
    var nextNode = nodes[next];
    if (!nextNode) { toast('下一节点缺失：' + next); return; }
    if (nextNode.type === 'ending') { finishEnding(nextNode.id, null, { messages: cpMessages }); return; }
    if (nextNode.act !== node.act) { showInterlude(node.act, nextNode, cpMessages); return; }
    if (cpMessages.length) pendingNotices = cpMessages;
    renderNode(next);
  }

  /* ---------- 幕间 ---------- */
  function showInterlude(prevAct, nextNode, messages) {
    lockedChoice = true;
    var act = actInfo(nextNode.act);
    if (!act) { renderNode(nextNode.id); return; }
    $('interlude-bg').src = sceneForChapter(nextNode.act * 2 - 1);
    $('interlude-kicker').textContent = '第 ' + CN[nextNode.act].split('').join(' ') + ' 幕';
    $('interlude-title').textContent = act.title;
    $('interlude-subtitle').textContent = '「' + (act.subtitle || '') + '」';
    $('interlude-years').textContent = act.years || '';
    var povNames = (act.povs || [act.pov]).map(function (id) { return (charsById[id] && charsById[id].name) || id; });
    $('interlude-motif').textContent = '文书母题 · ' + (act.docMotif || '') + '　｜　视角 · ' + povNames.join(' / ');
    $('interlude-msg').innerHTML = (messages && messages.length) ? messages.map(function (m) { return '<b>幕间结算 · </b>' + esc(m); }).join('<br>') : '';
    $('interlude-next-name').textContent = '第' + CN[nextNode.act] + '幕 · ' + (act.title || '');
    interludeNext = nextNode.id;
    state.interlude = { prevAct: prevAct, nextNodeId: nextNode.id, messages: (messages || []).slice() };
    saveState();
    showScreen('interlude');
    sfx('turn');
  }

  /* ---------- 结局 ---------- */
  function alignNote(v) {
    if (v >= 85) return '几乎重走史实：你是史书里的那面唐旗。';
    if (v >= 60) return '半在史中，半在己手。';
    if (v >= 40) return '史书开始不认得你。';
    return '这是一条史书里没有的路。';
  }
  function alignClass(v) { return v >= 85 ? '正史朱印' : v >= 60 ? '半入史册' : v >= 40 ? '异说残卷' : '野史孤本'; }

  function finishEnding(endingId, early, extra) {
    var ending = nodes[endingId];
    if (!ending || ending.type !== 'ending') { ending = nodes.e1; endingId = 'e1'; }
    stopTimer(); lockedChoice = true; pendingNotices = [];
    state.endingId = endingId; state.earlyEnding = early || null;
    delete state.pending; delete state.interlude;
    if (unlocked.indexOf(endingId) === -1) { unlocked.push(endingId); writeJSON(LS_ENDINGS, unlocked); }
    removeKey(LS_SAVE);

    var earlyText = '', earlyLabel = '';
    if (early) {
      var key = (early.cpId || '') + ':' + (early.reason || '');
      var info = (meta.rules && meta.rules.e8Reasons && meta.rules.e8Reasons[key]) || null;
      earlyLabel = early.label || (info && info.label) || '';
      earlyText = early.text || (info && info.text) || (ending.failureTexts && ending.failureTexts[key]) || '';
    }
    var extraMsg = (extra && extra.messages && extra.messages.length) ? extra.messages.join('；') : '';
    $('ending-art').src = assets.endingScenes[endingId] || sceneForChapter(10);
    var align = Math.round(Math.max(0, Math.min(100, state.alignment)));
    var keys = E.keyChoices(state, endingId, meta);
    var stats = { troops: state.stats.troops, supplies: state.stats.supplies, favor: state.stats.favor, dread: state.stats.dread };
    currentEndingData = { ending: ending, early: early || null, earlyLabel: earlyLabel, earlyText: earlyText, align: align, stats: stats, keys: keys, endingId: endingId };

    var epi = (ending.epilogueDialogues || []).map(function (d) {
      return '<span class="dl"><b>' + esc(d.speaker) + '</b>“' + esc(d.line) + '”</span>';
    }).join('');
    var actionsHtml =
      '<div class="end-actions">' +
        '<button class="wood big" id="btn-share-card" type="button"><span class="stamp">印</span><span class="wood-main">生成结局名片<small>保存 / 分享这一纸结局</small></span><span class="tail">→</span></button>' +
        '<button class="wood" id="btn-replay" type="button"><span class="stamp">重</span><span class="wood-main">再走一遭<small>重开一局，刷另一种结局</small></span><span class="tail">→</span></button>' +
        '<div class="link-row end-subactions">' +
          '<button type="button" id="btn-ending-gallery">结局图鉴</button><i>·</i>' +
          '<button type="button" id="btn-ending-history">回看史书</button><i>·</i>' +
          '<button type="button" id="btn-ending-family">世系</button><i>·</i>' +
          '<button type="button" id="btn-ending-home">回到封面</button>' +
        '</div>' +
      '</div>';

    $('ending-sheet').innerHTML =
      '<div class="end-rubbing">' +
        '<div class="end-topline"><span class="end-tag">' + esc(ending.tag || '结局') + '</span><span class="end-code">' + esc(ending.code || endingId.toUpperCase()) + ' · 结局 ' + unlocked.length + '/8</span></div>' +
        (earlyText || extraMsg ? '<div class="end-early">' + (early ? '<b>提前败局' + (earlyLabel ? ' · ' + esc(earlyLabel) : '') + '</b>' + esc(earlyText) : '') + (extraMsg ? (early ? '<br>' : '') + '<b>幕间结算</b>' + esc(extraMsg) : '') + '</div>' : '') +
        '<div class="end-head"><div><h1 class="end-title">' + esc(ending.title) + '</h1><div class="end-sub">' + esc(ending.subtitle || '') + '</div>' +
        '<div class="end-yearplace">' + esc(ending.year || '') + '　·　' + esc(ending.place || '') + '</div></div>' +
        '<div class="end-seal" aria-hidden="true">' + esc(ENDING_GLYPH[endingId] || ending.title.charAt(0)) + '</div></div>' +
        '<p class="end-body">' + quoteHtml(ending.body) + '</p>' +
        '<div class="end-chron"><b>史臣曰</b><span>' + esc(stripChronicle(ending.chronicle)) + '</span></div>' +
        (epi ? '<div class="end-dialogues"><b>余韵对白 · 创作演绎</b>' + epi + '</div>' : '') +
        '<div class="end-align"><div class="head"><span>历史契合度</span><b>' + align + '%</b></div><div class="bar"><i id="align-fill" style="width:0%"></i></div>' +
        '<div class="note" id="align-note">' + esc(alignNote(align)) + ' · ' + esc(alignClass(align)) + '</div></div>' +
        '<div class="end-stats">' +
          '<div class="end-stat"><span>兵势</span><b>' + stats.troops + '</b></div>' +
          '<div class="end-stat"><span>钱粮</span><b>' + stats.supplies + '</b></div>' +
          '<div class="end-stat"><span>唐望</span><b>' + stats.favor + '</b></div>' +
          '<div class="end-stat"><span>猜忌</span><b>' + stats.dread + '</b></div>' +
          '<div class="end-stat"><span>史笔</span><b>' + align + '</b></div>' +
        '</div>' +
        '<div class="end-keys"><b>关键抉择</b>' + (keys.length ? keys.map(function (k) { return '<div class="key">· ' + esc(k.nodeTitle) + ' — ' + esc(k.label) + '</div>'; }).join('') : '<div class="key">这一局，你什么也没留下。</div>') + '</div>' +
        '<div class="end-share">“' + esc(ending.shareLine || '') + '”</div>' +
        actionsHtml +
      '</div>';

    showScreen('ending');
    $('ending-scroll').scrollTop = 0;
    setTimeout(function () { var f = $('align-fill'); if (f) f.style.width = align + '%'; }, 160);
    if (window.LYMusic && audioUnlocked && settings.music) { try { window.LYMusic.stinger('ending'); } catch (e) {} }
    fxBurst(endingId === 'e1' || endingId === 'e8' ? 'fire' : 'gold'); fxShake(false);
    sfx('ending'); vibrate([18, 50, 30]);
    refreshCover();
    bindEndingActions();
  }
  function bindEndingActions() {
    var share = $('btn-share-card'); if (share) share.addEventListener('click', function () { ensureAudio(); openShareModal(); });
    var replay = $('btn-replay'); if (replay) replay.addEventListener('click', function () { ensureAudio(); newGame(true); });
    var g = $('btn-ending-gallery'); if (g) g.addEventListener('click', openGallery);
    var h = $('btn-ending-history'); if (h) h.addEventListener('click', openHistory);
    var f = $('btn-ending-family'); if (f) f.addEventListener('click', openFamily);
    var home = $('btn-ending-home'); if (home) home.addEventListener('click', function () { refreshCover(); showScreen('cover'); });
  }

  /* ---------- 附页 sheet ---------- */
  function openSheet(title, html, onBind) {
    $('sheet-title').textContent = title;
    $('sheet-body').innerHTML = html;
    $('overlay').classList.remove('hidden');
    $('sheet').scrollTop = 0;
    sheetOpen = true; pauseTimer();
    if (window.LYMusic && audioUnlocked && settings.music) { try { window.LYMusic.duck(true); } catch (e) {} }
    if (onBind) onBind($('sheet-body'));
  }
  function closeSheet() {
    if (!sheetOpen) return;
    $('overlay').classList.add('hidden'); sheetOpen = false; resumeTimer();
    if (window.LYMusic && audioUnlocked && settings.music) { try { window.LYMusic.duck(false); } catch (e) {} }
  }
  function confirmSheet(title, text, yesLabel, onYes) {
    openSheet(title, '<p class="kai">' + esc(text) + '</p><div class="sheet-actions">' +
      '<button class="wood" id="confirm-yes" type="button"><span class="stamp">定</span><span class="wood-main">' + esc(yesLabel || '确定') + '</span><span class="tail">→</span></button>' +
      '<button class="wood ghost" id="confirm-no" type="button"><span class="wood-main">再想想</span></button></div>',
      function (body) {
        $('confirm-yes').addEventListener('click', function () { closeSheet(); onYes(); });
        $('confirm-no').addEventListener('click', closeSheet);
      });
  }

  /* ---------- 史书 / 本卡背景 ---------- */
  function openHistory() {
    var html;
    if (!state || !state.history || !state.history.length) html = '<div class="empty-note">史书尚未落笔。<br>你的每一个抉择，都会写在这里。</div>';
    else {
      html = state.history.map(function (h, i) {
        var typeLabel = h.optionType === 'correct' ? '顺史落笔' : h.optionType === 'misleading' ? '误导' : '错笔';
        return '<div class="hist-item"><div class="hi-head number">' + pad(i + 1) + ' · ' + esc(h.nodeTitle) + (h.timedOut ? '（逾时）' : '') + '</div>' +
          '<div class="hi-opt">▸ ' + esc(h.label) + ' <span class="micro" style="color:#8a775a">[' + typeLabel + ']</span></div>' +
          '<div class="hi-conseq">' + esc(h.consequence || '') + '</div>' +
          (h.taunt ? '<div class="hi-taunt">' + esc(h.taunt) + '</div>' : '') +
          (h.chronicle ? '<div class="hi-notes">' + esc(h.chronicle) + '</div>' : '') + '</div>';
      }).join('');
    }
    openSheet('史书 · 你的落笔', html);
  }
  function openCardNote(node) {
    var ch = chapterInfo(node.chapter), act = actInfo(node.act);
    var mainOption = node.options && node.options.find(function (o) { return o.optionType === 'correct'; });
    var html = '<h3>' + esc(node.title) + ' · 本卡史实</h3><p class="kai">' + esc(mainOption ? mainOption.historyNote : '') + '</p>' +
      '<p class="source">' + esc(ch ? (ch.keyNodes || '') : '') + '</p>' +
      '<p class="kai">' + esc(ch && ch.summary ? '本章脉络：' + ch.summary : '') + '</p>' +
      '<h3>叙事边界</h3><p class="kai">正史骨架取《旧五代史》《新五代史》《资治通鉴》《辽史》。心理、对白、场景与“史臣曰”为创作演绎；“三矢遗命”出自《新五代史·伶官传序》所称“世言”，“十三太保”为后世演义说法，李存孝车裂细节等异说已在各卡“史实小注”中标注。</p>' +
      '<p class="kai">本章主角：' + esc((act && act.povs || []).map(function (id) { return charsById[id] ? charsById[id].name : id; }).join(' → ')) + '　｜　对白与选项均非史书原文。</p>';
    openSheet((ch ? ch.title : node.title) + ' · 史实背景', html);
  }

  /* ---------- 人物 / 世系 ---------- */
  function personButton(c, small) {
    var l = leaderForChar(c);
    var img = (l && l[0]) ? '<img src="' + l[0] + '" alt="' + esc(c.name) + '" loading="lazy">' : '<span class="seal-glyph">' + esc(c.name.charAt(0)) + '</span>';
    var role = String(c.role || '').split('，')[0];
    return '<button class="fam-person" type="button" data-char="' + esc(c.id) + '">' + img + '<span><b>' + esc(c.name) + '</b><small>' + esc(role) + '</small></span></button>';
  }
  function openFamily() {
    var root = charsById.likeyong;
    var sons = ['licunxu', 'consort-kongji'].map(function (id) { return charsById[id]; }).filter(Boolean);
    sons = [charsById.licunxu].filter(Boolean);
    var adoptedIds = ['lisiyuan', 'licunxiao', 'lisizhao', 'licunshen', 'licunjin', 'licunxin'];
    var adopted = adoptedIds.map(function (id) { return charsById[id]; }).filter(Boolean);
    var nextGen = ['liconghou', 'licongke', 'licongrong', 'shijingtang'].map(function (id) { return charsById[id]; }).filter(Boolean);
    var others = story.characters.filter(function (c) {
      return c.id !== 'likeyong' && c.id !== 'licunxu' && adoptedIds.indexOf(c.id) === -1 && ['liconghou', 'licongke', 'licongrong', 'shijingtang'].indexOf(c.id) === -1 && ['shichen', 'laozu', 'lishaiji'].indexOf(c.id) === -1;
    });
    var html =
      '<div class="family-tree">' +
        '<div class="fam-ancestor">先祖 · 朱邪执宜 → 李国昌（朱邪赤心，唐赐姓李）</div>' +
        '<div class="fam-root">' + (leaderForChar(root) ? '<img src="' + leaderForChar(root)[0] + '" alt="李克用">' : '') + '<span><b>李克用</b><small>沙陀李氏 · 晋王（856–908）· 独眼龙</small></span></div>' +
        '<div class="fam-stem"></div>' +
        '<div class="fam-branches">' +
          '<div class="fam-branch"><h4>亲子 <i>河东晋王世家</i></h4><div class="fam-list">' + sons.map(function (c) { return personButton(c); }).join('') +
            '<button class="fam-person" type="button" data-char="licunxu"><span class="seal-glyph">唐</span><span><b>后唐四帝</b><small>庄宗→明宗→闵帝→末帝</small></span></button></div>' +
            '<div class="fam-emp"><b>庄宗 李存勖</b><i>→</i><b>明宗 李嗣源</b><i>→</i><b>闵帝 李从厚</b><i>→</i><b>末帝 李从珂</b></div>' +
            '<p class="fam-note">后唐“四帝三姓”：李存勖（亲子）· 李嗣源（养子，本名邠佶烈）· 李从厚（明宗亲子）· 李从珂（明宗养子，本姓王）。</p></div>' +
          '<div class="fam-branch"><h4>义儿 / 养子 <i>义儿军（演义称“十三太保”）</i></h4><div class="fam-list">' + adopted.map(function (c) { return personButton(c); }).join('') + '</div>' +
            '<p class="fam-note">正史《新五代史·义儿传》立传九人，加明宗李嗣源共十位可考义儿；“十三太保”为后世小说、戏曲与民间说部的说法。</p></div>' +
          '<div class="fam-branch"><h4>后辈与姻亲 <i>934–936</i></h4><div class="fam-list">' + nextGen.map(function (c) { return personButton(c); }).join('') + '</div></div>' +
        '</div>' +
      '</div>' +
      '<h3>群像 · 对手与臣僚</h3><div class="person-grid">' + others.map(function (c) { return personButton(c); }).join('') + '</div>' +
      '<p class="fam-note" style="margin-top:10px">点击任一名牍，可看人物小传、台词与史实边界。</p>';
    openSheet('世系 · 李氏名牍', html, function (body) {
      body.querySelectorAll('[data-char]').forEach(function (b) { b.addEventListener('click', function () { openCharacter(b.getAttribute('data-char')); }); });
    });
  }
  function openCharacter(id) {
    var c = charsById[id]; if (!c) return;
    var l = leaderForChar(c);
    var html = '<div class="person-hero">' +
      (l && l[0] ? '<img class="portrait" src="' + l[0] + '" alt="' + esc(c.name) + '">' : '') +
      '<div class="ph-meta"><h3>' + esc(c.name) + '</h3>' +
      (c.alias ? '<div class="alias">' + esc(c.alias) + '</div>' : '') +
      '<div class="role">' + esc(c.role || '') + '</div></div></div>' +
      '<p>' + esc(c.summary || '') + '</p>' +
      (c.lines && c.lines.length ? '<div class="person-quote"><b class="micro">剧中台词 · 创作演绎</b>' + c.lines.slice(0, 4).map(function (l) { return '<span>“' + esc(l) + '”</span>'; }).join('') + '</div>' : '') +
      '<p class="source">人物面貌、服装与颜色为概念设定，非考古复原；史实边界以《史实调研》为准。</p>' +
      '<div class="sheet-actions"><button class="wood ghost" id="btn-back-family" type="button"><span class="stamp">系</span><span class="wood-main">返回世系名牍</span><span class="tail">→</span></button></div>';
    openSheet(c.name + ' · 人物名牍', html, function (body) {
      var b = $('btn-back-family'); if (b) b.addEventListener('click', openFamily);
    });
  }

  /* ---------- 残卷 ---------- */
  function openChronicle() {
    var timeline = chapters.map(function (ch) {
      var a = actInfo(ch.act);
      return '<div class="time-entry"><h3>' + esc('第' + CN[ch.id] + '章 · ' + ch.title) + '<span>' + esc(ch.years || '') + '</span></h3>' +
        '<p>' + esc(ch.summary || '') + '</p><p>' + esc(ch.keyNodes || '') + '</p></div>';
    }).join('');
    var hist = (state && state.history && state.history.length) ? state.history.slice().reverse().map(function (h) {
      return '<div class="hist-item"><div class="hi-head">' + esc(h.nodeTitle) + '</div><div class="hi-opt">▸ ' + esc(h.label) + '</div><div class="hi-conseq">' + esc(h.consequence || '') + '</div></div>';
    }).join('') : '<div class="empty-note">尚未落笔。走完一局后，你的选择会留在这里。</div>';
    var collected = Object.keys(collectedTaunts).map(function (k) {
      return '<div class="taunt-lib-item"><b>' + esc(collectedTaunts[k].t || '嘲讽') + '</b>' + esc(collectedTaunts[k].s) + '</div>';
    }).join('');
    var lib = (meta.tauntLibrary || []);
    var libByType = {};
    lib.forEach(function (t) { (libByType[t.type] = libByType[t.type] || []).push(t); });
    var libHtml = Object.keys(libByType).map(function (type) {
      return '<div class="taunt-lib-type">' + esc(type) + '</div>' + libByType[type].map(function (t) {
        return '<div class="taunt-lib-item"><b>' + esc(t.id + ' · ' + t.speaker) + '</b>' + esc(t.line) + '</div>';
      }).join('');
    }).join('');
    var html =
      '<div class="link-row" style="justify-content:flex-start;margin-bottom:6px"><button type="button" data-tab="year" class="on">编年十章</button><i>·</i><button type="button" data-tab="mine">你的落笔</button><i>·</i><button type="button" data-tab="taunt">嘲讽录</button></div>' +
      '<div id="chron-tab-year"><div class="timeline">' + timeline + '</div></div>' +
      '<div id="chron-tab-mine" class="hidden">' + hist + '</div>' +
      '<div id="chron-tab-taunt" class="hidden"><p class="kai">已收集的乱世嘲讽批注：</p>' + (collected || '<div class="empty-note">尚未被嘲讽。选错一次，就会多一条。</div>') +
        '<details class="fold"><summary><span class="stamp">库</span>乱世嘲讽批注库（36 条）<span class="arrow">›</span></summary><div class="fold-body">' + libHtml + '</div></details></div>';
    openSheet('残卷 · 编年与落笔', html, function (body) {
      body.querySelectorAll('[data-tab]').forEach(function (b) {
        b.addEventListener('click', function () {
          ['year', 'mine', 'taunt'].forEach(function (t) { var el = $('chron-tab-' + t); if (el) el.classList.toggle('hidden', t !== b.getAttribute('data-tab')); });
          body.querySelectorAll('[data-tab]').forEach(function (x) { x.classList.toggle('on', x === b); });
        });
      });
    });
  }

  /* ---------- 结局图鉴 ---------- */
  function openGallery() {
    var order = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8'];
    var html = '<div class="seal-wall">' + order.map(function (id) {
      var e = nodes[id]; if (!e) return '';
      var got = unlocked.indexOf(id) !== -1;
      return '<button class="seal-tile ' + (got ? 'unlocked' : 'locked') + '" type="button" data-ending="' + id + '">' +
        (got ? '' : '<span class="lock-tag">未解锁</span>') +
        '<span class="glyph">' + (got ? esc(ENDING_GLYPH[id] || e.title.charAt(0)) : '？') + '</span>' +
        '<strong>' + (got ? esc(e.code + ' · ' + e.title) : '？？？') + '</strong>' +
        '<small>' + (got ? esc(e.subtitle || '') : '尚未抵达的结局') + '</small></button>';
    }).join('') + '</div>' +
      '<p class="empty-note">已解锁 ' + unlocked.length + ' / 8 · 点击已解锁的印面可重读该结局</p>';
    openSheet('结局图鉴 · 印谱', html, function (body) {
      body.querySelectorAll('[data-ending]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.getAttribute('data-ending');
          if (unlocked.indexOf(id) === -1) { toast('这一页还未落印'); return; }
          var e = nodes[id];
          openSheet(e.code + ' · ' + e.title, '<div class="end-rubbing" style="margin:0;min-height:0">' +
            '<div class="end-topline"><span class="end-tag">' + esc(e.tag || '结局') + '</span><span class="end-code">' + esc(e.code) + '</span></div>' +
            '<h1 class="end-title">' + esc(e.title) + '</h1><div class="end-sub">' + esc(e.subtitle || '') + '</div>' +
            '<div class="end-yearplace">' + esc(e.year || '') + ' · ' + esc(e.place || '') + '</div>' +
            '<p class="end-body">' + quoteHtml(e.body) + '</p>' +
            '<div class="end-chron"><b>史臣曰</b><span>' + esc(stripChronicle(e.chronicle)) + '</span></div>' +
            ((e.epilogueDialogues || []).length ? '<div class="end-dialogues"><b>余韵对白 · 创作演绎</b>' + e.epilogueDialogues.map(function (d) { return '<span class="dl"><b>' + esc(d.speaker) + '</b>“' + esc(d.line) + '”</span>'; }).join('') + '</div>' : '') +
            '<p class="kai" style="font-size:11.5px;color:#7a684c">触发条件：' + esc(e.triggerCondition || '') + '</p></div>');
        });
      });
    });
  }

  /* ---------- 藏档 ---------- */
  function slotSummary(s) {
    var n = nodes[s.nodeId]; if (!n) return { label: '未完成', sub: '' };
    var a = actInfo(n.act), c = chapterInfo(n.chapter);
    return { label: '第' + CN[n.act] + '幕 · ' + (a ? a.title : '') + ' · ' + (c ? c.title : ''), sub: '第 ' + (n.order || 1) + ' / ' + totalEvents + ' 卡 · ' + n.year + ' · ' + n.place };
  }
  function openSaves() {
    var slots = readJSON(LS_SLOTS, [null, null, null]);
    if (!Array.isArray(slots) || slots.length < 3) slots = [slots[0] || null, slots[1] || null, slots[2] || null];
    var html = '<p class="kai">三卷藏档：可随时存入当前进度，或开启旧卷。自动存档始终保留最近一页，直到结局。</p>';
    for (var i = 0; i < 3; i++) {
      var s = slots[i];
      if (s && s.state && nodes[s.state.nodeId]) {
        var sum = slotSummary(s.state);
        html += '<div class="slot"><div class="slot-head"><b>卷 ' + CN[i + 1] + ' · ' + esc(sum.label) + '</b><span>' + esc(new Date(s.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })) + '</span></div>' +
          '<p>' + esc(sum.sub) + '</p><div class="slot-stats">兵势 ' + s.state.stats.troops + ' · 钱粮 ' + s.state.stats.supplies + ' · 唐望 ' + s.state.stats.favor + ' · 猜忌 ' + s.state.stats.dread + '</div>' +
          '<div class="slot-actions"><button type="button" data-load="' + i + '">打开此卷</button><button type="button" data-save="' + i + '">覆盖为当前</button><button type="button" class="danger" data-del="' + i + '">焚卷</button></div></div>';
      } else {
        html += '<div class="slot"><div class="slot-head"><b>卷 ' + CN[i + 1] + ' · 空卷</b><span>未存</span></div><p>尚未存入进度。</p>' +
          '<div class="slot-actions"><button type="button" data-save="' + i + '"' + (state && state.started ? '' : ' disabled') + '>存入当前</button></div></div>';
      }
    }
    openSheet('藏档 · 三卷木匣', html, function (body) {
      body.querySelectorAll('[data-save]').forEach(function (b) {
        b.addEventListener('click', function () {
          if (!state || !state.started) { toast('尚未开局'); return; }
          var idx = +b.getAttribute('data-save');
          var cur = readJSON(LS_SLOTS, [null, null, null]);
          if (!Array.isArray(cur) || cur.length < 3) cur = [cur[0] || null, cur[1] || null, cur[2] || null];
          cur[idx] = { at: Date.now(), state: JSON.parse(JSON.stringify(state)) };
          writeJSON(LS_SLOTS, cur); toast('已存入卷 ' + CN[idx + 1]); openSaves();
        });
      });
      body.querySelectorAll('[data-load]').forEach(function (b) {
        b.addEventListener('click', function () {
          var idx = +b.getAttribute('data-load');
          var cur = readJSON(LS_SLOTS, [null, null, null]);
          if (!cur[idx]) return;
          confirmSheet('打开卷 ' + CN[idx + 1] + '？', '当前自动进度会被这卷覆盖（已存的卷不受影响）。', '打开此卷', function () {
            state = cur[idx].state;
            if (!Array.isArray(state.flags)) state.flags = [];
            if (!Array.isArray(state.history)) state.history = [];
            if (!state.shuffle) state.shuffle = {};
            closeSheet(); saveState(); resumeFromState();
          });
        });
      });
      body.querySelectorAll('[data-del]').forEach(function (b) {
        b.addEventListener('click', function () {
          var idx = +b.getAttribute('data-del');
          confirmSheet('焚卷？', '卷 ' + CN[idx + 1] + ' 的内容将被清除，不可恢复。', '焚卷', function () {
            var cur = readJSON(LS_SLOTS, [null, null, null]); cur[idx] = null; writeJSON(LS_SLOTS, cur); openSaves();
          });
        });
      });
    });
  }

  /* ---------- 设置 / 史实说明 ---------- */
  function settingRow(key, title, desc) {
    return '<div class="order-row"><div class="or-main"><label>' + title + '</label><small>' + desc + '</small></div>' +
      '<button class="token ' + (settings[key] ? 'on' : '') + '" type="button" data-setting="' + key + '">' + (settings[key] ? '开' : '关') + '</button></div>';
  }
  function openSettings() {
    var html =
      settingRow('music', '激烈配乐', '战鼓、琵琶、号角与铜锣实时合成；随幕次、落笔正误与冲突强度变化。') +
      '<div class="order-row"><div class="or-main"><label for="music-volume">配乐音量 <output id="volume-value">' + settings.volume + '%</output></label><input id="music-volume" type="range" min="0" max="100" step="5" value="' + settings.volume + '" aria-label="配乐音量"></div></div>' +
      settingRow('motion', '战火动态效果', '火星、震屏与斩光；关闭后以静态画面阅读。系统减弱动态设置优先。') +
      settingRow('timer', '限时抉择', '限时卡 8–10 秒；逾时自动按该卡默认项落子。关闭后不限时。') +
      settingRow('hint', '掌书记低语', '选前显示误导项的“低语”提示；关闭后只凭文书判断。') +
      settingRow('sound', '鼓点与纸页音效', '合成鼓点、纸页、落印与倒计时提示音，无外部音频文件。') +
      settingRow('haptics', '震动反馈', '落笔与结局时轻微震动（需设备支持）。') +
      '<div class="order-row"><div class="or-main"><label>正文字号</label><small>标准 15.5px / 大字 17.5px</small></div>' +
      '<div class="scale"><button type="button" data-size="0" class="' + (settings.size === 0 ? 'active' : '') + '">标准</button><button type="button" data-size="1" class="' + (settings.size === 1 ? 'active' : '') + '">大字</button></div></div>' +
      '<div class="sheet-actions">' +
        '<button class="wood ghost" id="btn-clear-save" type="button"><span class="stamp">清</span><span class="wood-main">清除自动存档<small>已存的藏档卷不受影响</small></span><span class="tail">→</span></button>' +
        '<button class="wood ghost" id="btn-reset-gallery" type="button"><span class="stamp">印</span><span class="wood-main">重置结局图鉴<small>清空已解锁的 8 个结局</small></span><span class="tail">→</span></button>' +
        '<button class="wood ghost" id="btn-open-about" type="button"><span class="stamp">考</span><span class="wood-main">史实说明与叙事边界</span><span class="tail">→</span></button>' +
      '</div>' +
      '<p class="kai" style="font-size:11px;color:#7a684c;margin-top:10px">进度、图鉴与嘲讽录只保存在本机浏览器；清除浏览器数据会一并清空。</p>';
    openSheet('设置 · 暂停', html, function (body) {
      body.querySelector('#music-volume').addEventListener('input', function (e) {
        settings.volume = Number(e.target.value); saveSettings();
        body.querySelector('#volume-value').textContent = settings.volume + '%';
        if (window.LYMusic) window.LYMusic.setVolume(settings.volume / 100);
      });
      body.querySelectorAll('[data-setting]').forEach(function (b) {
        b.addEventListener('click', function () {
          var k = b.getAttribute('data-setting'); settings[k] = !settings[k]; saveSettings();
          b.classList.toggle('on', settings[k]); b.textContent = settings[k] ? '开' : '关';
          if (k === 'motion') { applyMotionSetting(); updateFxForScreen(); }
          if (k === 'timer' && screenName === 'game' && currentNode && !lockedChoice && !pendingRecord) { if (settings.timer) startTimer(currentNode); else stopTimer(); }
          if (k === 'hint' && screenName === 'game' && currentNode && !lockedChoice && !pendingRecord) renderNode(currentNode.id);
          if (k === 'music') {
            if (settings.music && !audioUnlocked) unlockAudio();
            if (window.LYMusic) { try { window.LYMusic.setEnabled(settings.music); } catch (e) {} }
            if (settings.music) { syncMusic(); try { window.LYMusic.stinger('turn'); } catch (e) {} } else { try { window.LYMusic.duck(false); } catch (e) {} }
          }
        });
      });
      body.querySelectorAll('[data-size]').forEach(function (b) {
        b.addEventListener('click', function () {
          settings.size = +b.getAttribute('data-size'); saveSettings(); applyFontSize();
          body.querySelectorAll('[data-size]').forEach(function (x) { x.classList.toggle('active', x === b); });
          if (screenName === 'game' && currentNode && !pendingRecord && !lockedChoice) renderNode(currentNode.id);
        });
      });
      $('btn-clear-save').addEventListener('click', function () {
        confirmSheet('清除自动存档？', '清除后将从封面重新开始；已存的藏档卷与结局图鉴不受影响。', '清除存档', function () {
          removeKey(LS_SAVE); refreshCover(); toast('自动存档已清除');
        });
      });
      $('btn-reset-gallery').addEventListener('click', function () {
        confirmSheet('重置结局图鉴？', '已解锁的结局印记会被清空，不影响当前游戏进度。', '重置图鉴', function () {
          unlocked = []; writeJSON(LS_ENDINGS, unlocked); refreshCover(); toast('结局图鉴已重置');
        });
      });
      $('btn-open-about').addEventListener('click', openAbout);
    });
  }
  function openAbout() {
    var html =
      '<p class="source"><b>历史骨架</b>：唐末至五代（856–936），取自《旧五代史》《新五代史》《资治通鉴》《辽史》。从李克用神武川出身、赐姓、鸦军、河东、十三太保/义儿军、三矢遗命，到李存勖灭梁建后唐、伶官之乱、明宗小康、潞王起兵、石敬瑭割燕云十六州、玄武楼自焚。</p>' +
      '<p class="kai"><b>世言与演义</b>：“三矢遗命”出自《新五代史·伶官传序》所称“世言”，《旧五代史·武皇纪》与《通鉴》未明确记载赐三矢；“十三太保”为后世小说、戏曲与民间说部排名，《新五代史·义儿传》立传九人，加明宗李嗣源共十位可考义儿；李存孝“五马分尸”等为演义夸张，正史为粮尽出降后车裂。凡异说均在每选项“史实小注”中标注。</p>' +
      '<p class="kai"><b>创作演绎</b>：人物对白、心理活动、场景与“史臣曰”均为本作原创拟古，不是史书原文；人物面貌、服装与颜色为概念设定，非考古复原。</p>' +
      '<p><b>玩法</b>：第一人称 POV 随家族四代切换（李克用 → 李存勖 → 李嗣源 → 李从厚/李从珂）。60 张事件卡、200 个选项（正确 60 · 误导 60 · 错误 80）、8 个结局。四项显性资源：兵势、钱粮、唐望、猜忌；隐藏“历史契合度”。</p>' +
      '<p class="kai">正确项沿史实线走完李氏兴衰；误导项表面诱人、实为陷阱；错误项由“乱世嘲讽批注”点破在五代站不住脚之处。嘲讽是代人说出的冷语，不参与数值与结局判定。</p>' +
      '<p class="kai">本作单机离线运行，无账号、无服务端；进度、图鉴、嘲讽录只存本机浏览器。资料与策划文档见项目 docs/ 目录。</p>';
    openSheet('史实说明 · v' + meta.version, html);
  }

  /* ---------- 结局名片 ---------- */
  function loadImage(src) {
    return new Promise(function (resolve) {
      if (!src) return resolve(null);
      var img = new Image(), done = false;
      function fin(v) { if (!done) { done = true; resolve(v); } }
      img.onload = function () { fin(img); }; img.onerror = function () { fin(null); };
      setTimeout(function () { fin(null); }, 4200); img.src = src;
    });
  }
  function drawCover(ctx, img, x, y, w, h) {
    var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    var s = Math.max(w / iw, h / ih), sw = w / s, sh = h / s;
    ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
  }
  function wrapLines(ctx, text, maxWidth, maxLines) {
    var lines = [], cur = '', chars = String(text || '').split('');
    for (var i = 0; i < chars.length; i++) {
      if (chars[i] === '\n') { lines.push(cur); cur = ''; continue; }
      var test = cur + chars[i];
      if (ctx.measureText(test).width > maxWidth && cur) {
        lines.push(cur); cur = chars[i];
        if (lines.length === maxLines) { lines[maxLines - 1] = lines[maxLines - 1].slice(0, -1) + '…'; return lines; }
      } else cur = test;
    }
    if (cur) lines.push(cur);
    if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = lines[maxLines - 1].slice(0, -1) + '…'; }
    return lines;
  }
  function makeCardCanvas() {
    var info = currentEndingData; if (!info) return Promise.resolve(null);
    var W = 750, H = 1334, c = document.createElement('canvas'); c.width = W; c.height = H;
    var ctx = c.getContext('2d'); if (!ctx) return Promise.resolve(null);
    var SERIF = 'LYSong,"Noto Serif SC","Source Han Serif SC","Songti SC","STSong","SimSun",serif';
    var KAI = '"KaiTi","STKaiti","FangSong","STFangsong",LYSong,serif';
    var GEO = 'Georgia,"Times New Roman",serif';
    // paper base
    ctx.fillStyle = '#EFE6D3'; ctx.fillRect(0, 0, W, H);
    var seed = 20260101;
    function rnd() { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; }
    for (var i = 0; i < 160; i++) {
      var yy = rnd() * H; ctx.strokeStyle = 'rgba(90,70,45,' + (0.03 + rnd() * 0.035).toFixed(3) + ')'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(rnd() * W * 0.3, yy); ctx.lineTo(W * (0.6 + rnd() * 0.4), yy + (rnd() - 0.5) * 4); ctx.stroke();
    }
    ctx.strokeStyle = '#191612'; ctx.lineWidth = 3; ctx.strokeRect(22, 22, W - 44, H - 44);
    ctx.strokeStyle = 'rgba(201,164,92,.85)'; ctx.lineWidth = 1.5; ctx.strokeRect(32, 32, W - 64, H - 64);
    ctx.strokeStyle = 'rgba(168,42,31,.5)'; ctx.lineWidth = 1; ctx.strokeRect(40, 40, W - 80, H - 80);
    var imgX = 50, imgY = 50, imgW = 650, imgH = 430;
    var drawPromise = (location.protocol === 'file:') ? Promise.resolve(null) : loadImage(assets.endingScenes[info.endingId] || '');
    return drawPromise.then(function (img) {
      ctx.save(); ctx.beginPath(); ctx.rect(imgX, imgY, imgW, imgH); ctx.clip();
      var drew = false;
      if (img) { try { drawCover(ctx, img, imgX, imgY, imgW, imgH); drew = true; } catch (e) { drew = false; } }
      if (!drew) {
        var g = ctx.createLinearGradient(imgX, imgY, imgX + imgW, imgY + imgH);
        g.addColorStop(0, '#1b1d20'); g.addColorStop(1, '#3A3F3F'); ctx.fillStyle = g; ctx.fillRect(imgX, imgY, imgW, imgH);
        ctx.fillStyle = 'rgba(239,230,211,.1)'; ctx.font = '700 180px ' + SERIF; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(endingTitleChar(info.ending), imgX + imgW / 2, imgY + imgH / 2);
      }
      var ov = ctx.createLinearGradient(0, imgY + imgH - 210, 0, imgY + imgH);
      ov.addColorStop(0, 'rgba(12,13,15,0)'); ov.addColorStop(1, 'rgba(12,13,15,.94)'); ctx.fillStyle = ov; ctx.fillRect(imgX, imgY + imgH - 210, imgW, 210);
      ctx.restore();
      ctx.strokeStyle = '#C9A45C'; ctx.lineWidth = 2; ctx.strokeRect(imgX, imgY, imgW, imgH);
      // on image: tag, title, subtitle
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#A82A1F'; ctx.fillRect(imgX + 20, imgY + imgH - 146, 132, 34);
      ctx.fillStyle = '#F7EBD3'; ctx.font = '600 20px ' + SERIF; ctx.fillText(info.ending.tag || '结局', imgX + 32, imgY + imgH - 128);
      ctx.fillStyle = '#F6E9CE'; ctx.font = '800 60px ' + SERIF; ctx.fillText(info.ending.title, imgX + 22, imgY + imgH - 72);
      ctx.fillStyle = '#D8B87A'; ctx.font = '500 24px ' + KAI; ctx.fillText(info.ending.subtitle || '', imgX + 24, imgY + imgH - 24);
      // eyebrow
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#3B332A'; ctx.font = '500 18px ' + SERIF; ctx.fillText('三矢遗命 · 五代十国李克用家族 结局名片', 52, 520);
      ctx.textAlign = 'right'; ctx.fillStyle = '#A82A1F'; ctx.font = '600 18px ' + SERIF; ctx.fillText((info.ending.code || '') + ' · ' + info.align + '% 契合', 698, 520);
      ctx.textAlign = 'left'; ctx.strokeStyle = 'rgba(90,70,45,.45)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(52, 536); ctx.lineTo(698, 536); ctx.stroke();
      // chronicle
      ctx.fillStyle = '#A82A1F'; ctx.font = '700 18px ' + SERIF; ctx.fillText('史臣曰', 52, 574);
      ctx.fillStyle = '#2B241C'; ctx.font = '400 22px ' + KAI;
      wrapLines(ctx, stripChronicle(info.ending.chronicle), 578, 4).forEach(function (l, k) { ctx.fillText(l, 128, 574 + k * 32); });
      // early text (E8)
      var baseY = 720;
      if (info.earlyText) {
        ctx.fillStyle = '#7C1E17'; ctx.font = '600 17px ' + SERIF; ctx.fillText('提前败局' + (info.earlyLabel ? ' · ' + info.earlyLabel : ''), 52, baseY - 24);
        ctx.fillStyle = '#3A2A22'; ctx.font = '400 20px ' + KAI;
        wrapLines(ctx, info.earlyText, 640, 2).forEach(function (l, k) { ctx.fillText(l, 52, baseY + k * 28); });
        baseY += 70;
      } else {
        ctx.fillStyle = '#2B241C'; ctx.font = '400 21px ' + SERIF;
        wrapLines(ctx, info.ending.body || '', 646, 3).forEach(function (l, k) { ctx.fillText(l, 52, baseY - 18 + k * 30); });
        baseY += 100;
      }
      // stats row
      var sy = Math.max(baseY, 840), sw = 134, gap = 10;
      var arr = [['兵势', info.stats.troops], ['钱粮', info.stats.supplies], ['唐望', info.stats.favor], ['猜忌', info.stats.dread], ['史笔', info.align]];
      arr.forEach(function (it, k) {
        var x = 52 + k * (sw + gap);
        ctx.fillStyle = 'rgba(255,250,238,.55)'; ctx.fillRect(x, sy, sw, 74);
        ctx.strokeStyle = 'rgba(90,70,45,.36)'; ctx.lineWidth = 1; ctx.strokeRect(x, sy, sw, 74);
        ctx.textAlign = 'center'; ctx.fillStyle = '#6B5B45'; ctx.font = '400 17px ' + SERIF; ctx.fillText(it[0], x + sw / 2, sy + 25);
        ctx.fillStyle = '#1B1916'; ctx.font = '700 31px ' + GEO; ctx.fillText(String(it[1]), x + sw / 2, sy + 60);
      });
      ctx.textAlign = 'left';
      // alignment bar
      var ay = sy + 112;
      ctx.fillStyle = '#6B5B45'; ctx.font = '400 19px ' + SERIF; ctx.fillText('历史契合度', 52, ay);
      ctx.fillStyle = '#A82A1F'; ctx.font = '700 44px ' + GEO; ctx.fillText(info.align + '%', 52, ay + 50);
      ctx.fillStyle = 'rgba(27,25,22,.14)'; ctx.fillRect(250, ay + 16, 448, 11);
      ctx.fillStyle = '#C9A45C'; ctx.fillRect(250, ay + 16, 448 * Math.max(0, Math.min(1, info.align / 100)), 11);
      ctx.fillStyle = '#6B5B45'; ctx.font = '400 17px ' + KAI; ctx.fillText(alignNote(info.align) + ' · ' + alignClass(info.align), 250, ay + 52);
      // key choices
      var ky = ay + 98;
      ctx.fillStyle = '#6B5B45'; ctx.font = '600 16px ' + SERIF; ctx.fillText('关键抉择', 52, ky); ky += 28;
      info.keys.slice(0, 3).forEach(function (k) {
        ctx.fillStyle = '#2B241C'; ctx.font = '400 20px ' + SERIF;
        var t = '· ' + k.nodeTitle + ' — ' + k.label;
        if (ctx.measureText(t).width > 646) { while (ctx.measureText(t + '…').width > 646 && t.length > 1) t = t.slice(0, -1); t += '…'; }
        ctx.fillText(t, 52, ky); ky += 29;
      });
      // share line
      ctx.fillStyle = '#7A5A3A'; ctx.font = 'italic 400 20px ' + KAI;
      wrapLines(ctx, '「' + (info.ending.shareLine || '') + '」', 600, 2).forEach(function (l, k) { ctx.fillText(l, 52, ky + 14 + k * 30); });
      // footer
      ctx.strokeStyle = 'rgba(90,70,45,.4)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(52, 1238); ctx.lineTo(698, 1238); ctx.stroke();
      ctx.fillStyle = '#6B5B45'; ctx.font = '400 18px ' + KAI; ctx.fillText('你的选择，就是史书的一页。', 52, 1272);
      ctx.fillStyle = '#8A7A60'; ctx.font = '400 14px ' + KAI; ctx.fillText((info.ending.year || '') + ' · ' + (info.ending.place || ''), 52, 1298);
      // seal
      ctx.save(); ctx.translate(640, 1270); ctx.rotate(-0.06);
      ctx.fillStyle = '#A82A1F'; ctx.fillRect(-34, -34, 68, 68);
      ctx.strokeStyle = 'rgba(247,235,211,.35)'; ctx.lineWidth = 2; ctx.strokeRect(-29, -29, 58, 58);
      ctx.fillStyle = '#F7EBD3'; ctx.font = '700 32px ' + SERIF; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(ENDING_GLYPH[info.endingId] || endingTitleChar(info.ending), 0, 2);
      ctx.restore();
      return c;
    });
  }
  function endingTitleChar(e) { return String((e && e.title) || '唐').charAt(0); }
  function endingShareText() {
    if (!currentEndingData) return '';
    var e = currentEndingData.ending, d = currentEndingData;
    var s = '我在《三矢遗命·五代十国李克用家族》走到 ' + e.code + '「' + e.title + ' · ' + (e.subtitle || '') + '」，历史契合度 ' + d.align + '%。' + (e.shareLine || '');
    if (d.earlyText) s += '（提前败局·' + d.earlyLabel + '）';
    return s + ' #三矢遗命 #五代十国李克用家族';
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return fallbackCopy(text); });
    return Promise.resolve(fallbackCopy(text));
  }
  function fallbackCopy(text) {
    try { var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.focus(); ta.select(); var ok = document.execCommand('copy'); document.body.removeChild(ta); return ok; } catch (e) { return false; }
  }
  function openShareModal() {
    if (!currentEndingData) return;
    openSheet('结局名片 · 拓印', '<div class="empty-note">正在研墨拓印…</div>');
    makeCardCanvas().then(function (canvas) {
      if (!canvas || !sheetOpen) { if (sheetOpen) $('sheet-body').innerHTML = '<div class="empty-note">名片生成失败，请重试。</div>'; return; }
      var url;
      try { url = canvas.toDataURL('image/png'); } catch (e) { $('sheet-body').innerHTML = '<div class="empty-note">当前浏览器限制导出图片，请通过本地服务器打开页面后再试。</div>'; return; }
      var safeTitle = (currentEndingData.ending.title || '结局').replace(/[\\/:*?"<>|]/g, '');
      $('sheet-body').innerHTML =
        '<img class="share-preview" src="' + url + '" alt="结局名片">' +
        '<div class="share-actions">' +
          '<button class="wood" id="btn-save-card" type="button"><span class="stamp">存</span><span class="wood-main">保存结局名片<small>PNG · 750×1334</small></span><span class="tail">→</span></button>' +
          '<button class="wood ghost" id="btn-share-native" type="button"><span class="wood-main">分享给朋友</span></button>' +
          '<button class="wood ghost" id="btn-copy-share" type="button"><span class="wood-main">复制分享文案</span></button>' +
        '</div><p class="kai" style="font-size:11px;color:#7a684c;margin-top:8px">也可以长按图片保存到相册。</p>';
      $('btn-save-card').addEventListener('click', function () {
        try { canvas.toBlob(function (blob) { if (!blob) { toast('保存失败，请长按图片保存'); return; } var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '三矢遗命_' + safeTitle + '_结局名片.png'; document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800); toast('结局名片已保存'); }, 'image/png'); } catch (e) { toast('保存失败，请长按图片保存'); }
      });
      $('btn-copy-share').addEventListener('click', function () { copyText(endingShareText()).then(function (ok) { toast(ok ? '分享文案已复制' : '复制失败，请手动长按复制'); }); });
      $('btn-share-native').addEventListener('click', function () {
        if (!navigator.share) { toast('当前设备不支持系统分享，请保存图片后发送'); return; }
        canvas.toBlob(function (blob) {
          if (!blob) { toast('无法生成图片'); return; }
          try {
            var file = new File([blob], '三矢遗命_' + safeTitle + '_结局名片.png', { type: 'image/png' });
            if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: '三矢遗命·结局名片', text: endingShareText() }).catch(function () {});
            else navigator.share({ title: '三矢遗命·结局名片', text: endingShareText() }).catch(function () {});
          } catch (e) { toast('当前设备不支持分享，请保存图片'); }
        }, 'image/png');
      });
    });
  }

  /* ---------- 五幕十章沙盘 ---------- */
  function fortSvg(v) {
    var roof = ['#DCCBA8', '#C9A45C', '#E4D6B8', '#BFA678', '#D3BE95'][v % 5];
    var wall = ['#5A5E5A', '#4A4E4E', '#5F6460', '#3F4444', '#575B58'][v % 5];
    var side = ['#3A3F3F', '#2E3334', '#414646', '#2B3031', '#363B3B'][v % 5];
    var base = '#8d7c5f';
    var flag = v % 3 === 0 ? '#A82A1F' : '#C9A45C';
    return '<svg viewBox="0 0 140 118" aria-hidden="true">' +
      '<ellipse cx="70" cy="103" rx="52" ry="10" fill="rgba(0,0,0,.42)"/>' +
      '<polygon points="12,82 72,104 128,66 68,46" fill="' + base + '"/>' +
      '<polygon points="12,68 72,90 72,104 12,82" fill="' + wall + '"/>' +
      '<polygon points="72,90 128,52 128,66 72,104" fill="' + side + '"/>' +
      '<polygon points="8,68 58,34 132,52 72,90" fill="' + roof + '"/>' +
      '<polygon points="24,52 44,58 44,82 24,76" fill="' + wall + '"/>' +
      '<polygon points="44,58 62,20 88,54 72,90 44,82" fill="' + side + '"/>' +
      '<polygon points="34,45 54,51 54,74 34,68" fill="#DCCBA8"/>' +
      '<rect x="62" y="58" width="12" height="20" fill="#1b1d20" transform="skewY(-24)"/>' +
      '<line x1="102" y1="52" x2="102" y2="16" stroke="#C9A45C" stroke-width="1.6"/>' +
      '<polygon points="102,16 122,22 104,30" fill="' + flag + '"/>' +
      '<line x1="70" y1="104" x2="70" y2="100" stroke="#C9A45C" stroke-width="1"/>' +
      '</svg>';
  }
  function renderChapters() {
    var box = $('sandtable'); if (!box) return;
    var hasState = !!(state && state.started);
    var maxOrder = hasState ? (state.maxOrder || (nodes[state.nodeId] ? nodes[state.nodeId].order : 0)) : 0;
    var curCh = (hasState && nodes[state.nodeId]) ? nodes[state.nodeId].chapter : 1;
    var html = '';
    acts.forEach(function (a, ai) {
      var chs = (a.chapters || []).map(function (id) { return chapterInfo(id); }).filter(Boolean);
      var povNames = (a.povs || [a.pov]).map(function (id) { return (charsById[id] && charsById[id].name) || id; });
      html += '<div class="act-block"><div class="act-head"><span class="act-idx">' + CN[a.id] + '</span>' +
        '<div><h2>' + esc(a.title) + '</h2><small>' + esc(a.years) + ' · ' + esc(a.subtitle || '') + '</small></div>' +
        '<span class="pov-pill">' + esc(povNames.join(' / ')) + '</span></div><div class="forts">';
      chs.forEach(function (ch, ci) {
        var variant = (ai * 2 + ci);
        var first = chapterFirstOrder(ch.id);
        var st = 'locked', stLabel = '未至';
        if (curCh === ch.id) { st = 'current'; stLabel = hasState ? '当前文书' : '启卷'; }
        else if (hasState && ch.id < curCh) { st = 'done'; stLabel = '已过'; }
        else if (hasState && maxOrder >= first) { st = 'done'; stLabel = '已过'; }
        html += '<button class="fort ' + st + '" type="button" data-ch="' + ch.id + '">' +
          '<span class="fort-stage">' + fortSvg(variant) + '</span>' +
          '<span class="fort-flag">第 ' + CN[ch.id] + ' 章</span>' +
          '<span class="fort-idx">CHAPTER ' + pad(ch.id) + '</span>' +
          '<strong>' + esc(ch.title) + '</strong>' +
          '<small>' + esc(ch.years || '') + '</small>' +
          '<span class="fort-state">' + stLabel + '</span></button>';
      });
      html += '</div></div>';
    });
    box.innerHTML = html;
    box.querySelectorAll('.fort').forEach(function (b) {
      b.addEventListener('click', function () { openChapterInfo(+b.getAttribute('data-ch')); });
    });
    $('btn-chapters-continue').style.display = hasState ? '' : 'none';
    if (hasState) {
      var nn = nodes[state.nodeId], ch = chapterInfo(nn.chapter), an = actInfo(nn.act);
      $('chapters-continue-sub').textContent = '第' + CN[nn.act] + '幕 · ' + (ch ? ch.title : '') + ' · 第 ' + nn.order + '/' + totalEvents + ' 卡（' + (an ? an.title : '') + '）';
    }
  }
  function openChapterInfo(chId) {
    var ch = chapterInfo(chId), a = actInfo(ch.act); if (!ch) return;
    var cur = (state && state.started) ? nodes[state.nodeId] : null;
    var isCur = cur && cur.chapter === chId;
    var fresh = !cur && chId === 1;
    var unlockedCh = cur && (chId < cur.chapter || (cur.chapter === chId));
    var povNames = (a.povs || [a.pov]).map(function (id) { return (charsById[id] && charsById[id].name) || id; });
    var html = '<p class="source"><b>' + esc(ch.years || '') + '　' + esc(ch.summary || '') + '</b></p>' +
      '<p class="kai">' + esc(ch.keyNodes || '') + '</p>' +
      '<p class="kai">视角：' + esc(ch.povLabel || povNames.join(' / ')) + '　｜　所属：第' + CN[a.id] + '幕 · ' + esc(a.title) + '（' + esc(a.years) + '）</p>' +
      (isCur ? '<div class="sheet-actions"><button class="wood" id="btn-go-cur" type="button"><span class="stamp">笔</span><span class="wood-main">回到当前文书<small>' + esc(cur.title) + '</small></span><span class="tail">→</span></button></div>'
        : fresh ? '<div class="sheet-actions"><button class="wood" id="btn-go-start" type="button"><span class="stamp">笔</span><span class="wood-main">从本章落笔<small>神武川的一目</small></span><span class="tail">→</span></button></div>'
        : '<p class="kai" style="color:#7a684c;margin-top:8px">' + (unlockedCh ? '这一章已过。要重走，请从当前进度继续或结局后重开一局。' : '尚未抵达。先走完前面的文书。') + '</p>');
    openSheet('第' + CN[ch.id] + '章 · ' + ch.title, html, function (body) {
      var b = $('btn-go-cur'); if (b) b.addEventListener('click', function () { closeSheet(); renderNode(state.nodeId); });
      var b2 = $('btn-go-start'); if (b2) b2.addEventListener('click', function () { closeSheet(); newGame(true); });
    });
  }

  /* ---------- 开局 / 续读 / 重开 ---------- */
  function newGame(skipConfirm) {
    function go() {
      stopTimer(); state = E.createInitialState(meta); pendingRecord = null; lockedChoice = false; currentEndingData = null; pendingNotices = []; closeSheet();
      saveState(); sfx('page'); renderNode(state.nodeId);
    }
    if (!skipConfirm && loadSave()) confirmSheet('重开一局？', '当前自动存档会被覆盖，从神武川的一目重新开始；已存的藏档卷不受影响。', '重新开始', go);
    else go();
  }
  function resumeFromState() {
    pendingRecord = null; lockedChoice = false; closeSheet();
    if (state.pending) { resumePendingFeedback(); return; }
    if (state.interlude && nodes[state.interlude.nextNodeId]) {
      var nx = nodes[state.interlude.nextNodeId]; lockedChoice = true;
      showInterlude(state.interlude.prevAct, nx, state.interlude.messages || []); return;
    }
    renderNode(state.nodeId);
  }
  function resumePendingFeedback() {
    var p = state.pending; var node = p && nodes[p.nodeId];
    if (!node || node.type !== 'event') { delete state.pending; renderNode(state.nodeId); return; }
    var rec = null;
    for (var i = state.history.length - 1; i >= 0; i--) { var h = state.history[i]; if (h.nodeId === p.nodeId && h.optionId === p.optionId) { rec = h; break; } }
    if (!rec) { delete state.pending; renderNode(p.nodeId); return; }
    stopTimer(); currentNode = node; lockedChoice = true; pendingRecord = { node: node, rec: rec };
    var act = actInfo(node.act), ch = chapterInfo(node.chapter);
    $('hud-act').textContent = '第' + CN[node.act] + '幕 · ' + (act ? act.title : '');
    $('hud-chapter').textContent = (ch ? '第' + CN[ch.id] + '章 · ' + ch.title : '') + ' · ' + pad(node.order || 1) + '/' + totalEvents;
    showScreen('game');
    $('scene-img').src = sceneForChapter(node.chapter);
    $('scene-caption').innerHTML = '<b>' + esc(node.year || '') + '</b>' + esc(node.place || '');
    var povName = node.povName || '李克用', povTitle = node.povTitle || '';
    var povLeader = node.pov === 'likeyong' && node.order <= 3 ? [assets.youthEmblem] : (POV_LEADER[node.pov] ? assets.leaders[POV_LEADER[node.pov]] : null);
    $('pov-chip').innerHTML = (povLeader ? '<img src="' + povLeader[0] + '" alt="' + esc(povName) + '">' : '<span class="seal-glyph">' + esc(povName.charAt(0)) + '</span>') + '<span>' + esc(povName) + '<small>' + esc(povTitle) + '</small></span>';
    updateHud(null); renderFeedback(node, rec);
  }
  function continueGame() {
    var s = loadSave();
    if (!s) { toast('没有可续读的存档'); refreshCover(); return; }
    state = s; if (!state.shuffle) state.shuffle = {};
    closeSheet(); showLoadingBrief(); sfx('page');
    setTimeout(function () { resumeFromState(); }, 180);
  }
  function showLoadingBrief() { var el = $('loading'); if (!el) return; el.classList.remove('hidden'); setTimeout(function () { el.classList.add('hidden'); }, 230); }

  /* ---------- 事件绑定 ---------- */
  function bindEvents() {
    $('btn-start').addEventListener('click', function () { ensureAudio(); newGame(false); });
    $('btn-resume').addEventListener('click', function () { ensureAudio(); continueGame(); });
    $('btn-chapters-continue').addEventListener('click', function () { if (state) { showScreen('game'); renderNode(state.nodeId); } });
    document.querySelectorAll('.cover-links [data-link]').forEach(function (b) {
      b.addEventListener('click', function () {
        ensureAudio();
        var k = b.getAttribute('data-link');
        if (k === 'chapters') { renderChapters(); showScreen('chapters'); }
        else if (k === 'family') openFamily();
        else if (k === 'chronicle') openChronicle();
        else if (k === 'gallery') openGallery();
        else if (k === 'saves') openSaves();
        else if (k === 'about') openAbout();
      });
    });
    $('chapters-back').addEventListener('click', function () { refreshCover(); showScreen('cover'); });
    $('chapters-settings').addEventListener('click', openSettings);
    $('game-back').addEventListener('click', function () { if (state) saveState(); renderChapters(); showScreen('chapters'); });
    $('btn-history').addEventListener('click', openHistory);
    $('btn-settings').addEventListener('click', openSettings);
    $('btn-interlude').addEventListener('click', function () {
      if (!interludeNext) return; var id = interludeNext; interludeNext = null;
      if (state) { delete state.interlude; state.nodeId = id; saveState(); }
      lockedChoice = false; sfx('page'); renderNode(id);
    });
    $('sheet-close').addEventListener('click', closeSheet);
    $('overlay').addEventListener('click', function (e) { if (e.target === $('overlay')) closeSheet(); });
    document.addEventListener('pointerdown', function () { unlockAudio(); }, { passive: true });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { pauseTimer(); if (window.LYMusic) { try { window.LYMusic.pause(); } catch (e) {} } }
      else { resumeTimer(); if (window.LYMusic && audioUnlocked && settings.music) { try { window.LYMusic.resume(); } catch (e) {} } }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && sheetOpen) { closeSheet(); return; }
      if (sheetOpen) return;
      if (screenName === 'interlude' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); $('btn-interlude').click(); return; }
      if (screenName === 'game' && currentNode) {
        if (pendingRecord && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); continueAfterFeedback(); return; }
        if (!lockedChoice && !pendingRecord) {
          var opts = Array.prototype.slice.call(document.querySelectorAll('#choices .arrow-choice'));
          var idx = -1, key = e.key.toLowerCase();
          if (key >= '1' && key <= '4') idx = parseInt(key, 10) - 1;
          if (key >= 'a' && key <= 'd') idx = key.charCodeAt(0) - 97;
          if (idx === -1 && (key === 'enter' || key === ' ')) idx = 0;
          if (idx >= 0 && opts[idx]) { e.preventDefault(); opts[idx].click(); }
        }
      }
    });
  }

  function init() {
    loadSettings(); initFx(); buildHud(); bindEvents(); refreshCover(); showScreen('cover');
    window.__LY__ = {
      get state() { return state; }, nodes: nodes, events: events, meta: meta, assets: assets,
      newGame: newGame, renderNode: renderNode, chooseOption: chooseOption, continueAfterFeedback: continueAfterFeedback,
      resumeFromState: resumeFromState, finishEnding: finishEnding, renderChapters: renderChapters, showScreen: showScreen,
      openHistory: openHistory, openFamily: openFamily, openCharacter: openCharacter, openChronicle: openChronicle,
      openGallery: openGallery, openSaves: openSaves, openSettings: openSettings, openAbout: openAbout,
      openShareModal: openShareModal, openCardNote: openCardNote, closeSheet: closeSheet, loadSave: loadSave,
      makeCardCanvas: makeCardCanvas, endingShareText: endingShareText, renderFeedback: renderFeedback,
      music: function () { return window.LYMusic ? window.LYMusic.getState() : null; }, fxTheme: function () { return fxTheme; },
      audioUnlocked: function () { return audioUnlocked; },
    };
  }
  init();
})();
