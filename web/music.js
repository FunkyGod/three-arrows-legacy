/* Intense procedural war-score for 《三矢遗命》 — Web Audio, zero external files */
(function (root) {
  'use strict';
  var ctx = null, master = null, comp = null, reverb = null, revOut = null, noiseBuf = null, pluckBufs = {}, pluckFreqs = {};
  var enabled = true, running = false, scene = 'cover', act = 1, intensity = 1, tempo = 132, step = 0, nextTime = 0, timer = null;
  var ducked = false, intensityBoostUntil = 0, startGate = 0, volume = 0.8;

  // D minor / 羽调 pentatonic with a dark leading tone for 变宫 color
  var SCALE = [146.83, 174.61, 196.00, 220.00, 261.63, 293.66, 349.23, 392.00, 440.00, 523.25, 587.33, 698.46];
  var BASS = [36.71, 49.00, 55.00, 73.42, 82.41]; // D1 A1 A1? (D1 36.7 is sub; use D2 73.42, F2 87.31, G2 98, A2 110, C3 130.81)
  var ROOT = [73.42, 77.78, 87.31, 98.00, 110.00, 130.81];

  function init() {
    if (ctx) return ctx;
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain(); master.gain.value = 0.0001;
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 16; comp.ratio.value = 7; comp.attack.value = 0.004; comp.release.value = 0.2;
    master.connect(comp); comp.connect(ctx.destination);
    // Hall reverb (generated impulse)
    var len = Math.floor(ctx.sampleRate * 1.7), ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (var c = 0; c < 2; c++) {
      var d = ir.getChannelData(c);
      for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    reverb = ctx.createConvolver(); reverb.buffer = ir;
    revOut = ctx.createGain(); revOut.gain.value = 0.42;
    reverb.connect(revOut); revOut.connect(master);
    // noise buffer
    var nlen = Math.floor(ctx.sampleRate * 1.4); noiseBuf = ctx.createBuffer(1, nlen, ctx.sampleRate);
    var nd = noiseBuf.getChannelData(0);
    for (var j = 0; j < nlen; j++) nd[j] = Math.random() * 2 - 1;
    // Karplus-Strong plucked-string buffers for the scale
    SCALE.forEach(function (f, idx) {
      var sr = ctx.sampleRate, dur = 0.85, n = Math.floor(sr * dur), buf = ctx.createBuffer(1, n, sr), out = buf.getChannelData(0);
      var period = Math.max(2, Math.round(sr / f)), ring = new Float32Array(period), seed = 0.2 + idx * 0.07;
      for (var k = 0; k < period; k++) { seed = (seed * 16807) % 2147483647; ring[k] = (seed / 2147483647) * 2 - 1; }
      var rIdx = 0;
      for (var m = 0; m < n; m++) {
        var cur = ring[rIdx], nxt = ring[(rIdx + 1) % period];
        out[m] = cur * Math.min(1, m / 36) * Math.exp(-m / (sr * 0.34));
        ring[rIdx] = 0.4975 * (cur + nxt); rIdx = (rIdx + 1) % period;
      }
      pluckBufs[idx] = buf; pluckFreqs[idx] = f;
    });
    return ctx;
  }

  function route(node, wet) {
    node.connect(master);
    if (wet > 0 && reverb) { var g = ctx.createGain(); g.gain.value = wet; node.connect(g); g.connect(reverb); }
  }
  function envGain(g, t, att, peak, dur, rel) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + att);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + (rel || 0.05));
  }

  /* ---------- instruments ---------- */
  function bigDrum(t, f, dur, gain, wet) {
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(f * 2.2, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(26, f * 0.5), t + dur);
    envGain(g, t, 0.004, gain, dur * 1.5, 0.12);
    o.connect(g); route(g, wet == null ? 0.32 : wet);
    o.start(t); o.stop(t + dur * 1.8);
    // skin slap noise
    var s = ctx.createBufferSource(); s.buffer = noiseBuf;
    var bf = ctx.createBiquadFilter(); bf.type = 'lowpass'; bf.frequency.setValueAtTime(1400, t); bf.frequency.exponentialRampToValueAtTime(260, t + 0.1);
    var ng = ctx.createGain(); ng.gain.setValueAtTime(gain * 0.55, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
    s.connect(bf); bf.connect(ng); route(ng, 0.18);
    s.start(t); s.stop(t + 0.13);
  }
  function midDrum(t, f, gain, wet) {
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(f * 1.7, t); o.frequency.exponentialRampToValueAtTime(f * 0.75, t + 0.1);
    envGain(g, t, 0.003, gain, 0.14, 0.06);
    o.connect(g); route(g, wet == null ? 0.26 : wet); o.start(t); o.stop(t + 0.24);
  }
  function rim(t, gain) {
    var s = ctx.createBufferSource(); s.buffer = noiseBuf;
    var bf = ctx.createBiquadFilter(); bf.type = 'bandpass'; bf.frequency.value = 2400; bf.Q.value = 5;
    var g = ctx.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
    s.connect(bf); bf.connect(g); route(g, 0.2); s.start(t); s.stop(t + 0.06);
  }
  function gong(t, gain, pitch) {
    var base = pitch || 92;
    var partials = [1, 1.47, 2.03, 2.56, 3.19, 4.07];
    partials.forEach(function (p, i) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = i % 2 ? 'triangle' : 'sine'; o.frequency.setValueAtTime(base * p * (1 + (Math.random() - 0.5) * 0.012), t);
      g.gain.setValueAtTime((i === 0 ? gain : gain * 0.45 / (i + 1)), t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1 + i * 0.12);
      o.connect(g); route(g, 0.45); o.start(t); o.stop(t + 2.5);
    });
    // crash noise wash
    var s = ctx.createBufferSource(); s.buffer = noiseBuf;
    var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3200;
    var ng = ctx.createGain(); ng.gain.setValueAtTime(gain * 0.45, t); ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
    s.connect(hp); hp.connect(ng); route(ng, 0.4); s.start(t); s.stop(t + 0.7);
  }
  function pluck(t, idx, gain, dur, wet) {
    var buf = pluckBufs[((idx % 12) + 12) % 12]; if (!buf) return;
    var s = ctx.createBufferSource(); s.buffer = buf;
    s.playbackRate.value = 0.985 + Math.random() * 0.03;
    var g = ctx.createGain(); g.gain.setValueAtTime(gain, t);
    if (dur && dur < 0.85) g.gain.setValueAtTime(gain, t + dur); g.gain.exponentialRampToValueAtTime(0.0001, t + Math.min(0.85, dur + 0.12));
    var hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 160;
    s.connect(hp); hp.connect(g); route(g, wet == null ? 0.3 : wet);
    s.start(t); s.stop(t + 0.9);
  }
  function bassNote(t, freq, dur, gain) {
    var o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
    o.type = 'sawtooth'; o2.type = 'square'; o.frequency.setValueAtTime(freq, t); o2.frequency.setValueAtTime(freq * 0.5, t);
    lp.type = 'lowpass'; lp.frequency.setValueAtTime(420, t); lp.frequency.exponentialRampToValueAtTime(180, t + dur); lp.Q.value = 2.5;
    envGain(g, t, 0.008, gain, dur, 0.06);
    o.connect(lp); o2.connect(lp); lp.connect(g); route(g, 0.08);
    o.start(t); o2.start(t); o.stop(t + dur + 0.12); o2.stop(t + dur + 0.12);
  }
  function horn(t, freq, dur, gain) {
    var o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter();
    o.type = 'sawtooth'; o2.type = 'sawtooth'; o.frequency.setValueAtTime(freq, t); o2.frequency.setValueAtTime(freq * 1.006, t);
    lp.type = 'lowpass'; lp.frequency.setValueAtTime(260, t); lp.frequency.linearRampToValueAtTime(950, t + dur * 0.45); lp.frequency.linearRampToValueAtTime(420, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(gain, t + dur * 0.32); g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.1);
    o.connect(lp); o2.connect(lp); lp.connect(g); route(g, 0.42);
    o.start(t); o2.start(t); o.stop(t + dur + 0.15); o2.stop(t + dur + 0.15);
  }
  function riser(t, dur, gain) {
    var s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    var bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2;
    bp.frequency.setValueAtTime(180, t); bp.frequency.exponentialRampToValueAtTime(4200, t + dur);
    var g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.92); g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.12);
    s.connect(bp); bp.connect(g); route(g, 0.35); s.start(t); s.stop(t + dur + 0.2);
  }
  function impact(t, gain) {
    bigDrum(t, 62, 0.42, gain * 1.15, 0.35);
    midDrum(t, 110, gain * 0.5, 0.25);
    gong(t, gain * 0.55, 76);
    riser(t, 0.22, gain * 0.2);
  }

  /* ---------- scheduler ---------- */
  function moodSettings() {
    var it = intensity, bpm = 138;
    if (scene === 'cover') { bpm = 116; it = 1.9; }
    else if (scene === 'chapters') { bpm = 124; it = 1.9; }
    else if (scene === 'interlude') { bpm = 124; it = 2.5; }
    else if (scene === 'ending') { bpm = 104; it = 2.1; }
    else if (scene === 'game') {
      bpm = [0, 132, 142, 150, 146, 154][act] || 142;
      it = [0, 1.9, 2.5, 3, 2.8, 3][act] || 2.4;
      if (act === 4) it = (typeof moodChapter === 'number' && moodChapter >= 8) ? 2.3 : 2.9;
    }
    return { bpm: bpm, it: it };
  }
  var moodChapter = 1;

  function scheduleBar(t) {
    var ms = moodSettings(), it = ms.it;
    if (Date.now() < intensityBoostUntil) it = Math.min(3.4, it + 0.8);
    // 16 steps per bar; step duration from tempo
    var stepDur = 60 / tempo / 4;
    // drums pattern (16 steps per bar)
    var big = [];
    if (it >= 2.8) big = [0, 3, 4, 6, 8, 9, 11, 14, 15];
    else if (it >= 2) big = [0, 3, 6, 8, 11, 14];
    else if (it >= 1) big = [0, 6, 8, 14];
    else big = [0, 10];
    var tom = [];
    if (it >= 2) tom = [2, 5, 7, 10, 13];
    else if (it >= 1) tom = [2, 10];
    var rimOn = it >= 2 ? [1, 3, 5, 7, 9, 11, 13, 15] : it >= 1 ? [5, 13] : [9];
    // bass roots cycle by bar
    var barIdx = Math.floor(step / 16);
    var root = ROOT[barIdx % ROOT.length];
    for (var i = 0; i < 16; i++) {
      var ts = t + i * stepDur;
      var sIdx = (step + i) % 16;
      if (big.indexOf(i) !== -1) {
        var isAccent = (i === 0 || i === 8);
        bigDrum(ts, isAccent ? 66 : 78, 0.26, isAccent ? 0.78 : 0.52, 0.3);
        if (it >= 2.8 && (i === 3 || i === 11)) bigDrum(ts + stepDur * 0.5, 70, 0.2, 0.42, 0.25);
      }
      if (tom.indexOf(i) !== -1) midDrum(ts, 108 + (i % 3) * 12, it >= 2.8 ? 0.4 : 0.28, 0.24);
      if (rimOn.indexOf(i) !== -1) rim(ts, it >= 2.8 ? 0.24 : 0.16);
      // plucked-string ostinato (pipa / 琵琶): fast driving motif
      if (it >= 2.6) {
        if (sIdx % 2 === 0 || sIdx === 5 || sIdx === 11) {
          var motif = [0, 3, 5, 4, 7, 5, 3, 2, 0, 3, 6, 5, 4, 3, 2, 1];
          var nIdx = motif[(sIdx + barIdx * 3) % 16];
          pluck(ts, nIdx + (barIdx % 2 ? 2 : 0), 0.26, stepDur * 1.6, 0.28);
        }
      } else if (it >= 1.6) {
        if (i % 2 === 0) {
          var motif2 = [0, 4, 3, 5, 7, 4, 2, 5];
          pluck(ts, motif2[(i / 2 + barIdx) % 8], 0.22, stepDur * 3, 0.3);
        }
      } else if (i % 4 === 0) {
        var motif3 = [7, 5, 4, 2];
        pluck(ts, motif3[(i / 4 + barIdx) % 4], 0.16, stepDur * 6, 0.38);
      }
      // bass ostinato
      if (it >= 1.2 && (i === 0 || i === 6 || i === 8 || (it >= 2.4 && (i === 3 || i === 11 || i === 14)))) {
        bassNote(ts, root, stepDur * (i === 0 || i === 8 ? 2.6 : 1.4), 0.42);
      }
    }
    // horn swell every 4 bars at higher intensity
    if (it >= 2 && (barIdx % 4 === 0)) horn(t, 110, stepDur * 32, 0.2);
    if (it >= 2.6 && (barIdx % 4 === 2)) horn(t, 164.81, stepDur * 14, 0.14);
    // gong / crash at bar starts
    if (barIdx % 2 === 0) gong(t, it >= 2.4 ? 0.3 : 0.16, it >= 2.4 ? 98 : 120);
    if (it >= 2.6 && barIdx % 4 === 3) riser(t + stepDur * 8, stepDur * 8, 0.16);
  }

  function tick() {
    if (!running || !ctx) return;
    var ms = moodSettings(); tempo = ms.bpm;
    var ahead = ctx.currentTime + 0.28;
    if (nextTime < ctx.currentTime - 0.4) nextTime = ctx.currentTime + 0.05;
    while (nextTime < ahead) {
      if (step % 16 === 0) scheduleBar(nextTime);
      nextTime += 60 / tempo / 4;
      step++;
    }
  }

  function applyGain() {
    if (!master || !ctx) return;
    var target = enabled ? Math.max(0.0001, (ducked ? 0.2 : 0.62) * volume) : 0.0001;
    try { master.gain.cancelScheduledValues(ctx.currentTime); master.gain.setTargetAtTime(target, ctx.currentTime, 0.25); } catch (e) { master.gain.value = target; }
  }
  function startLoop() {
    if (running || !ctx) return;
    running = true; nextTime = ctx.currentTime + 0.08;
    timer = setInterval(tick, 25);
  }
  function stopLoop() { if (timer) clearInterval(timer); timer = null; running = false; }

  /* ---------- ambience (wind / fire / snow / ash / dust) ---------- */
  var amb = null, ambTheme = 'none';
  function stopAmb() {
    if (!amb) return;
    try { if (amb.src) amb.src.stop(); if (amb.lfo) amb.lfo.stop(); } catch (e) {}
    amb = null; ambTheme = 'none';
  }
  function setAmbience(theme) {
    if (!ctx || !enabled) return;
    theme = theme || 'none';
    if (theme === ambTheme) return;
    stopAmb(); ambTheme = theme;
    if (theme === 'none') return;
    try {
      var s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
      var f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.Q.value = 0.8;
      var f2 = ctx.createBiquadFilter(); f2.type = 'lowpass';
      var g = ctx.createGain(); g.gain.value = 0.0001;
      var lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 0.09;
      var lg = ctx.createGain();
      if (theme === 'fire') { f1.type = 'bandpass'; f1.frequency.value = 780; f1.Q.value = 1.4; f2.type = 'lowpass'; f2.frequency.value = 2600; g.gain.value = 0.045; lfo.frequency.value = 0.37; lg.gain.value = 0.022; }
      else if (theme === 'snow') { f1.type = 'highpass'; f1.frequency.value = 1500; f1.Q.value = 0.4; f2.type = 'lowpass'; f2.frequency.value = 4800; g.gain.value = 0.024; lfo.frequency.value = 0.06; lg.gain.value = 0.012; }
      else if (theme === 'dust') { f1.type = 'bandpass'; f1.frequency.value = 420; f1.Q.value = 0.6; f2.type = 'lowpass'; f2.frequency.value = 1300; g.gain.value = 0.035; lfo.frequency.value = 0.13; lg.gain.value = 0.018; }
      else if (theme === 'ash') { f1.type = 'bandpass'; f1.frequency.value = 620; f1.Q.value = 0.7; f2.type = 'lowpass'; f2.frequency.value = 2000; g.gain.value = 0.03; lfo.frequency.value = 0.1; lg.gain.value = 0.016; }
      else { f1.type = 'bandpass'; f1.frequency.value = 520; f1.Q.value = 0.7; f2.type = 'lowpass'; f2.frequency.value = 2200; g.gain.value = 0.03; lfo.frequency.value = 0.15; lg.gain.value = 0.016; }
      s.connect(f1); f1.connect(f2); f2.connect(g); g.connect(master);
      lfo.connect(lg); lg.connect(g.gain);
      s.start(); lfo.start();
      amb = { src: s, lfo: lfo, gain: g };
    } catch (e) { amb = null; }
  }

  /* ---------- public API ---------- */
  var API = {
    init: init,
    setVolume: function (v) { if (typeof v === 'number' && isFinite(v)) volume = Math.max(0, Math.min(1, v)); applyGain(); },
    setEnabled: function (v) {
      enabled = !!v;
      if (enabled) { if (ctx && ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} } if (ctx) startLoop(); } else { stopLoop(); stopAmb(); }
      applyGain();
    },
    start: function (sc, opts) {
      init();
      if (!ctx) return;
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
      scene = sc || 'cover';
      if (opts) { if (opts.act) act = opts.act; if (opts.chapter) moodChapter = opts.chapter; }
      if (enabled) { startLoop(); }
      applyGain();
      if (ctx.currentTime - startGate > 0.25) { startGate = ctx.currentTime; if (scene === 'interlude' || scene === 'ending') { try { gong(ctx.currentTime + 0.02, 0.3, 86); } catch (e) {} } }
    },
    setScene: function (sc, opts) {
      init(); if (!ctx) return;
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
      var changed = scene !== sc;
      scene = sc || scene;
      if (opts) { if (opts.act) act = opts.act; if (opts.chapter) moodChapter = opts.chapter; }
      if (enabled && !running) startLoop();
      applyGain();
      if (changed && (sc === 'interlude' || sc === 'ending') && ctx.currentTime - startGate > 0.25) { startGate = ctx.currentTime; try { gong(ctx.currentTime + 0.02, 0.32, 86); if (sc === 'interlude') riser(ctx.currentTime, 0.5, 0.16); } catch (e) {} }
    },
    stinger: function (kind) {
      init(); if (!ctx || !enabled) return;
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
      var t = ctx.currentTime + 0.01;
      intensityBoostUntil = Date.now() + 2600;
      try {
        if (kind === 'correct') { bigDrum(t, 64, 0.34, 0.85, 0.3); gong(t + 0.04, 0.34, 110); pluck(t + 0.02, 8, 0.3, 0.4, 0.4); pluck(t + 0.1, 10, 0.24, 0.4, 0.4); }
        else if (kind === 'wrong' || kind === 'misleading') {
          impact(t, 0.85);
          horn(t + 0.02, 82.4, 0.75, 0.26); // low dissonant blare
          midDrum(t + 0.12, 92, 0.5, 0.3); midDrum(t + 0.22, 86, 0.5, 0.3); midDrum(t + 0.32, 80, 0.55, 0.32);
          pluck(t + 0.02, 1, 0.34, 0.5, 0.5); pluck(t + 0.08, 6, 0.26, 0.5, 0.5);
        } else if (kind === 'stamp') { bigDrum(t, 60, 0.4, 0.95, 0.36); gong(t, 0.4, 82); }
        else if (kind === 'turn') { gong(t, 0.3, 88); riser(t, 0.45, 0.18); }
        else if (kind === 'ending') { impact(t, 0.8); horn(t + 0.05, 73.42, 1.6, 0.24); gong(t + 0.1, 0.36, 72); }
      } catch (e) {}
    },
    setAmbience: setAmbience,
    stopAmbience: stopAmb,
    duck: function (on) { ducked = !!on; applyGain(); },
    pause: function () { if (ctx && ctx.state === 'running') { try { ctx.suspend(); } catch (e) {} } },
    resume: function () { if (ctx && ctx.state === 'suspended' && enabled) { try { ctx.resume(); } catch (e) {} } },
    stopAll: function () { stopLoop(); applyGain(); },
    getState: function () { return { ctxState: ctx ? ctx.state : 'none', enabled: enabled, running: running, scene: scene, act: act, step: step, tempo: tempo, intensity: moodSettings().it, volume: volume }; },
  };
  root.LYMusic = API;
})(typeof self !== 'undefined' ? self : this);
