/* Spin the Wheel — a shared wheel for Free4Talk rooms.
 *
 * Model: the OWNER (who opened the app) holds the authoritative state.
 * Guests send ACT requests; the owner applies them and broadcasts STATE.
 * The owner alone picks spin results, so every screen lands on the same slice.
 */
(function () {
  'use strict';

  var F4T = window.F4T;

  var MAX_OPTIONS = 24;
  var MAX_LABEL = 28;
  var MAX_HISTORY = 12;
  var SPIN_MS = 5200;
  var COLORS = [
    '#ff4d79', '#ffc23d', '#2ed69a', '#38bdf8', '#9d5cff', '#ff8a3d',
    '#f43fb4', '#4f6bff', '#a3e635', '#14b8a6', '#fb7185', '#facc15',
  ];
  var FONT = "ui-rounded, 'SF Pro Rounded', 'Nunito', 'Segoe UI', system-ui, sans-serif";

  var PRESETS = [
    { name: 'Conversation topics', items: ['Travel', 'Food', 'Movies', 'Music', 'Childhood', 'Dream job', 'Hobbies', 'Weekend plans', 'Favorite place', 'A funny story'] },
    { name: 'Truth or dare', items: ['Truth', 'Dare', 'Truth', 'Dare', 'Free pass'] },
    { name: 'Yes / No', items: ['Yes', 'No', 'Maybe', 'Ask again'] },
    { name: 'Dice 1–6', items: ['1', '2', '3', '4', '5', '6'] },
    { name: 'Speaking challenge', items: ['Talk for 1 minute', 'Use 3 new words', 'Describe your room', 'Tell a short story', 'Ask everyone a question', 'Explain your job', 'Teach us a word', 'Give a hot take'] },
    { name: 'Would you rather', items: ['Fly or be invisible?', 'Beach or mountains?', 'Past or future?', 'Cats or dogs?', 'Summer or winter?', 'Read or watch?'] },
  ];

  // ---------- state ----------
  var me = { id: '', role: '' };
  var participants = [];
  var displayMode = 'NORMAL';
  var started = false;
  var hostGone = false;
  var gotState = false;
  var knownIds = {};

  var state = null; // authoritative (owner) or last received (guest)
  var revealedSeq = 0; // results with seq > revealedSeq are hidden until the wheel stops
  var spinningUntil = 0;
  var pendingPeopleSync = false;

  var displayRot = 0;
  var anim = null;

  function uid() {
    var a = new Uint32Array(2);
    crypto.getRandomValues(a);
    return a[0].toString(36) + a[1].toString(36);
  }

  function randInt(n) {
    var a = new Uint32Array(1);
    crypto.getRandomValues(a);
    return a[0] % n;
  }

  function cleanLabel(s) {
    if (typeof s !== 'string') return '';
    return s.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL);
  }

  function isOwner() {
    return me.role === 'OWNER';
  }

  function ownerId() {
    var o = participants.filter(function (p) { return p.role === 'OWNER'; })[0];
    return o ? o.id : '';
  }

  function store(key, val) {
    try {
      localStorage.setItem('spinwheel.' + key, JSON.stringify(val));
    } catch (e) { /* storage may be blocked */ }
  }

  function load(key, fallback) {
    try {
      var v = localStorage.getItem('spinwheel.' + key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function freshState() {
    var last = load('last', null);
    var items = Array.isArray(last) && last.length ? last : PRESETS[0].items;
    return {
      sid: uid(),
      mode: 'custom',
      options: items.map(cleanLabel).filter(Boolean).slice(0, MAX_OPTIONS).map(function (l) {
        return { id: uid(), label: l };
      }),
      people: [],
      excluded: [],
      locked: false,
      rotation: 0,
      spin: { seq: 0, winner: null, by: '' },
      history: [],
    };
  }

  function segments(s) {
    s = s || state;
    if (!s) return [];
    if (s.mode === 'people') {
      return s.people.map(function (pid) { return { kind: 'person', pid: pid }; });
    }
    return s.options.map(function (o) { return { kind: 'text', id: o.id, label: o.label }; });
  }

  // ---------- owner logic ----------
  function broadcast() {
    var to = participants.map(function (p) { return p.id; }).filter(function (id) { return id !== me.id; });
    if (to.length) F4T.send(to, { t: 'STATE', s: state });
  }

  function sendStateTo(id) {
    if (id && id !== me.id) F4T.send(id, { t: 'STATE', s: state });
  }

  function syncPeople() {
    if (!isOwner() || !state) return;
    if (Date.now() < spinningUntil) {
      pendingPeopleSync = true;
      return;
    }
    pendingPeopleSync = false;
    var ids = participants.map(function (p) { return p.id; });
    state.excluded = state.excluded.filter(function (id) { return ids.indexOf(id) >= 0; });
    var next = ids.filter(function (id) { return state.excluded.indexOf(id) < 0; });
    if (next.join('|') !== state.people.join('|')) {
      state.people = next;
      return true;
    }
    return false;
  }

  function persistOptions() {
    store('last', state.options.map(function (o) { return o.label; }));
  }

  // Apply an action (from me or a guest). Returns true if state changed.
  function applyAction(from, act) {
    if (!act || typeof act !== 'object') return false;
    var fromOwner = from === me.id;
    if (state.locked && !fromOwner) return false;
    var spinning = Date.now() < spinningUntil;

    switch (act.a) {
      case 'spin': {
        var segs = segments();
        if (spinning || segs.length < 2) return false;
        var n = segs.length;
        var idx = randInt(n);
        var slice = 360 / n;
        var pos = idx * slice + slice * (0.15 + Math.random() * 0.7); // where on the wheel the pointer lands
        var cur = state.rotation;
        var want = (((360 - pos) - cur) % 360 + 360) % 360;
        state.rotation = cur + (5 + randInt(3)) * 360 + want;
        var seg = segs[idx];
        var winner = seg.kind === 'person' ? { kind: 'person', pid: seg.pid } : { kind: 'text', id: seg.id, label: seg.label };
        state.spin = { seq: state.spin.seq + 1, winner: winner, by: from };
        state.history.unshift({ seq: state.spin.seq, winner: winner });
        state.history = state.history.slice(0, MAX_HISTORY);
        spinningUntil = Date.now() + SPIN_MS;
        setTimeout(function () {
          if (pendingPeopleSync && syncPeople()) {
            broadcast();
            render();
          }
        }, SPIN_MS + 50);
        return true;
      }
      case 'add': {
        var label = cleanLabel(act.label);
        if (spinning || !label || state.options.length >= MAX_OPTIONS) return false;
        state.options.push({ id: uid(), label: label });
        persistOptions();
        return true;
      }
      case 'remove': {
        if (spinning) return false;
        var before = state.options.length;
        state.options = state.options.filter(function (o) { return o.id !== act.id; });
        persistOptions();
        return state.options.length !== before;
      }
      case 'clear': {
        if (spinning || !state.options.length) return false;
        state.options = [];
        persistOptions();
        return true;
      }
      case 'load': {
        if (spinning || !Array.isArray(act.items)) return false;
        var items = act.items.map(cleanLabel).filter(Boolean).slice(0, MAX_OPTIONS);
        if (!items.length) return false;
        state.options = items.map(function (l) { return { id: uid(), label: l }; });
        state.mode = 'custom';
        persistOptions();
        return true;
      }
      case 'mode': {
        if (spinning || (act.mode !== 'custom' && act.mode !== 'people') || act.mode === state.mode) return false;
        state.mode = act.mode;
        return true;
      }
      case 'exclude': {
        if (spinning || typeof act.pid !== 'string' || state.excluded.indexOf(act.pid) >= 0) return false;
        state.excluded.push(act.pid);
        state.people = state.people.filter(function (id) { return id !== act.pid; });
        return true;
      }
      case 'resetPeople': {
        if (spinning) return false;
        state.excluded = [];
        syncPeople();
        return true;
      }
      case 'lock': {
        if (!fromOwner) return false;
        state.locked = !!act.on;
        return true;
      }
      default:
        return false;
    }
  }

  // ---------- actions from UI ----------
  function act(action) {
    if (!state) return;
    if (isOwner()) {
      var prevSeq = state.spin.seq;
      if (applyAction(me.id, action)) {
        broadcast();
        if (state.spin.seq !== prevSeq) startSpinAnimation(state.rotation, SPIN_MS);
        render();
      }
    } else {
      if (state.locked || hostGone) return;
      F4T.send(ownerId(), { t: 'ACT', act: action });
    }
  }

  // ---------- guest: receive state ----------
  function validState(s) {
    return (
      s && typeof s === 'object' && typeof s.sid === 'string' &&
      (s.mode === 'custom' || s.mode === 'people') &&
      Array.isArray(s.options) && Array.isArray(s.people) && Array.isArray(s.history) &&
      Array.isArray(s.excluded) && typeof s.rotation === 'number' && isFinite(s.rotation) &&
      s.spin && typeof s.spin.seq === 'number'
    );
  }

  function sanitizeState(s) {
    return {
      sid: s.sid.slice(0, 40),
      mode: s.mode,
      options: s.options.slice(0, MAX_OPTIONS).map(function (o) {
        return { id: String((o && o.id) || '').slice(0, 40), label: cleanLabel(o && o.label) };
      }),
      people: s.people.filter(function (x) { return typeof x === 'string'; }).slice(0, 64),
      excluded: s.excluded.filter(function (x) { return typeof x === 'string'; }).slice(0, 64),
      locked: !!s.locked,
      rotation: s.rotation,
      spin: { seq: s.spin.seq, winner: cleanWinner(s.spin.winner), by: typeof s.spin.by === 'string' ? s.spin.by : '' },
      history: s.history.slice(0, MAX_HISTORY).map(function (h) {
        return { seq: (h && h.seq) || 0, winner: cleanWinner(h && h.winner) };
      }),
    };
  }

  function cleanWinner(w) {
    if (!w || typeof w !== 'object') return null;
    if (w.kind === 'person' && typeof w.pid === 'string') return { kind: 'person', pid: w.pid };
    if (w.kind === 'text') return { kind: 'text', id: String(w.id || ''), label: cleanLabel(w.label) };
    return null;
  }

  function receiveState(raw) {
    if (!validState(raw)) return;
    var s = sanitizeState(raw);
    var newSession = !state || state.sid !== s.sid || !gotState;
    var isNewSpin = !newSession && s.spin.seq > state.spin.seq;
    state = s;
    gotState = true;
    hostGone = false;
    if (newSession) {
      revealedSeq = s.spin.seq;
      anim = null;
      displayRot = s.rotation;
      spinningUntil = 0;
    } else if (isNewSpin) {
      spinningUntil = Date.now() + SPIN_MS;
      startSpinAnimation(s.rotation, SPIN_MS);
    } else if (!anim) {
      displayRot = s.rotation;
    }
    render();
  }

  // ---------- messaging ----------
  F4T.on('message', function (msg) {
    var d = msg.data;
    if (!d || typeof d !== 'object' || !started) return;
    if (isOwner()) {
      if (d.t === 'HELLO') sendStateTo(msg.from);
      else if (d.t === 'ACT') {
        var prevSeq = state.spin.seq;
        if (applyAction(msg.from, d.act)) {
          broadcast();
          if (state.spin.seq !== prevSeq) startSpinAnimation(state.rotation, SPIN_MS);
          render();
        }
      }
    } else if (d.t === 'STATE' && msg.from === ownerId()) {
      receiveState(d.s);
    }
  });

  F4T.on('me', function (data) {
    if (!data) return;
    me = { id: String(data.id || ''), role: data.role };
    if (started) render();
  });

  F4T.on('participants', function (list) {
    participants = list.filter(function (p) { return p && typeof p.id === 'string'; });
    if (!started) return;
    onParticipantsChanged();
  });

  F4T.on('displayMode', function (mode) {
    displayMode = mode === 'MINIMIZED' ? 'MINIMIZED' : 'NORMAL';
    document.body.classList.toggle('minimized', displayMode === 'MINIMIZED');
    applyMute();
    resizeCanvas();
  });

  F4T.on('ready', function () {
    if (started) return;
    started = true;
    if (isOwner()) {
      state = freshState();
      gotState = true;
      syncPeople();
      participants.forEach(function (p) { knownIds[p.id] = true; });
      broadcast();
    } else {
      F4T.send(ownerId(), { t: 'HELLO' });
    }
    onParticipantsChanged();
    render();
  });

  function onParticipantsChanged() {
    var current = {};
    participants.forEach(function (p) { current[p.id] = true; });
    if (isOwner() && state) {
      var changed = syncPeople();
      participants.forEach(function (p) {
        if (!knownIds[p.id]) sendStateTo(p.id);
      });
      if (changed) broadcast();
    } else if (!isOwner()) {
      var wasGone = hostGone;
      hostGone = participants.length > 0 && !ownerId();
      if (wasGone && !hostGone) F4T.send(ownerId(), { t: 'HELLO' });
    }
    knownIds = current;
    render();
  }

  // ---------- sound ----------
  var audioCtx = null;
  var userMuted = load('muted', false);

  function ensureAudio() {
    if (audioCtx) return audioCtx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
    applyMute();
    return audioCtx;
  }

  function soundOn() {
    return !userMuted && displayMode !== 'MINIMIZED';
  }

  function applyMute() {
    if (!audioCtx) return;
    if (soundOn()) audioCtx.resume().catch(function () {});
    else audioCtx.suspend().catch(function () {});
  }

  function beep(freq, dur, vol, type) {
    if (!soundOn() || !audioCtx || audioCtx.state !== 'running') return;
    var t = audioCtx.currentTime;
    var o = audioCtx.createOscillator();
    var g = audioCtx.createGain();
    o.type = type || 'square';
    o.frequency.value = freq;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(audioCtx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  function tick() {
    beep(1400, 0.03, 0.05, 'square');
  }

  function chime() {
    [660, 880, 1320].forEach(function (f, i) {
      setTimeout(function () { beep(f, 0.25, 0.08, 'triangle'); }, i * 110);
    });
  }

  document.addEventListener('pointerdown', function () {
    ensureAudio();
    applyMute();
  });

  // ---------- wheel drawing ----------
  var canvas = document.getElementById('wheel');
  var ctx = canvas.getContext('2d');
  var size = 0;

  function resizeCanvas() {
    var wrap = canvas.parentElement;
    var s = Math.max(80, Math.floor(Math.min(wrap.clientWidth, wrap.clientHeight || wrap.clientWidth)));
    var dpr = window.devicePixelRatio || 1;
    size = s;
    canvas.style.width = s + 'px';
    canvas.style.height = s + 'px';
    canvas.width = Math.round(s * dpr);
    canvas.height = Math.round(s * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  function fitText(text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    var t = text;
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }

  var highlightUntil = 0;
  var highlightTimer = null;

  function shade(hex, amt) {
    var n = parseInt(hex.slice(1), 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    var f = function (c) { return Math.max(0, Math.min(255, Math.round(amt > 0 ? c + (255 - c) * amt : c * (1 + amt)))); };
    return 'rgb(' + f(r) + ',' + f(g) + ',' + f(b) + ')';
  }

  function isLight(hex) {
    var n = parseInt(hex.slice(1), 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return 0.299 * r + 0.587 * g + 0.114 * b > 150;
  }

  function winnerIndex(segs) {
    var w = state && state.spin.winner;
    if (!w || state.spin.seq > revealedSeq) return -1;
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      if (w.kind === 'person' ? s.pid === w.pid : s.id === w.id) return i;
    }
    return -1;
  }

  function draw() {
    if (!size) return;
    var segs = segments();
    var c = size / 2;
    var R = c - 3; // outer edge of the gold rim
    var rimW = Math.max(7, size * 0.05);
    var r = R - rimW; // slice radius
    var now = performance.now();
    ctx.clearRect(0, 0, size, size);

    // gold rim
    var rim = ctx.createLinearGradient(0, 0, size, size);
    rim.addColorStop(0, '#fff0b8');
    rim.addColorStop(0.35, '#ffc94a');
    rim.addColorStop(0.7, '#d18b1f');
    rim.addColorStop(1, '#8f5a10');
    ctx.beginPath();
    ctx.arc(c, c, R, 0, Math.PI * 2);
    ctx.fillStyle = rim;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(c, c, r + 1, 0, Math.PI * 2);
    ctx.fillStyle = '#5c3a0a';
    ctx.fill();

    // slices
    ctx.save();
    ctx.translate(c, c);
    if (segs.length === 0) {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      var g0 = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
      g0.addColorStop(0, '#3a2f7a');
      g0.addColorStop(1, '#221a4f');
      ctx.fillStyle = g0;
      ctx.fill();
      ctx.fillStyle = '#b8afe0';
      ctx.font = '700 ' + Math.max(11, size / 24) + 'px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(state && state.mode === 'people' ? 'Waiting for people…' : 'Add some options →', 0, r * 0.5);
    } else {
      var n = segs.length;
      var slice = (Math.PI * 2) / n;
      var win = anim || now > highlightUntil ? -1 : winnerIndex(segs);
      ctx.rotate((displayRot * Math.PI) / 180 - Math.PI / 2); // slice 0 starts at the top

      for (var i = 0; i < n; i++) {
        var a0 = i * slice;
        var col = colorFor(i, n);
        var grad = ctx.createRadialGradient(0, 0, r * 0.15, 0, 0, r);
        grad.addColorStop(0, shade(col, 0.35));
        grad.addColorStop(0.75, col);
        grad.addColorStop(1, shade(col, -0.18));
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, r, a0, a0 + slice);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
        if (win >= 0 && i !== win) {
          ctx.fillStyle = 'rgba(12, 8, 32, 0.62)';
          ctx.fill();
        }

        // label
        ctx.save();
        ctx.rotate(a0 + slice / 2);
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        var seg = segs[i];
        var label = seg.kind === 'person' ? String(i + 1) : seg.label;
        var fs = Math.max(9, Math.min(size / (seg.kind === 'person' ? 11 : 19), slice * r * 0.5));
        ctx.font = '800 ' + fs + 'px ' + FONT;
        var light = isLight(col);
        ctx.fillStyle = light ? '#24123f' : '#ffffff';
        if (!light) {
          ctx.shadowColor = 'rgba(0,0,0,0.35)';
          ctx.shadowBlur = 3;
          ctx.shadowOffsetY = 1;
        }
        if (win >= 0 && i !== win) ctx.globalAlpha = 0.45;
        ctx.fillText(fitText(label, r * 0.6), r - 14, 0);
        ctx.restore();
      }

      // slice separators
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      ctx.lineWidth = Math.max(1, size / 260);
      for (var k = 0; k < n; k++) {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(k * slice) * r, Math.sin(k * slice) * r);
        ctx.stroke();
      }

      // winning slice outline
      if (win >= 0) {
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, r - 2, win * slice, (win + 1) * slice);
        ctx.closePath();
        ctx.strokeStyle = '#fff6d6';
        ctx.lineWidth = Math.max(2.5, size / 110);
        ctx.shadowColor = 'rgba(255, 220, 120, 0.9)';
        ctx.shadowBlur = 16;
        ctx.stroke();
        ctx.shadowBlur = 0;
      }
    }
    ctx.restore();

    // inner bevel shading
    var bevel = ctx.createRadialGradient(c, c, r * 0.72, c, c, r);
    bevel.addColorStop(0, 'rgba(0,0,0,0)');
    bevel.addColorStop(1, 'rgba(0,0,0,0.28)');
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.fillStyle = bevel;
    ctx.fill();

    // marquee bulbs on the rim
    var bulbs = size < 220 ? 12 : 20;
    var phase = anim ? Math.floor(now / 70) : Math.floor(now / 600);
    var br = Math.max(1.6, rimW * 0.24);
    for (var b = 0; b < bulbs; b++) {
      var ang = (b / bulbs) * Math.PI * 2;
      var bx = c + Math.cos(ang) * (R - rimW / 2);
      var by = c + Math.sin(ang) * (R - rimW / 2);
      var lit = (b + phase) % 2 === 0;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      if (lit) {
        ctx.fillStyle = '#fffbe6';
        ctx.shadowColor = 'rgba(255, 236, 160, 0.95)';
        ctx.shadowBlur = br * 4;
      } else {
        ctx.fillStyle = '#a86a14';
        ctx.shadowBlur = 0;
      }
      ctx.fill();
    }
    ctx.shadowBlur = 0;

    // glossy highlight
    var gloss = ctx.createRadialGradient(c - r * 0.25, c - r * 0.45, 0, c - r * 0.25, c - r * 0.45, r * 0.9);
    gloss.addColorStop(0, 'rgba(255,255,255,0.18)');
    gloss.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.fillStyle = gloss;
    ctx.fill();
  }

  // idle marquee twinkle (cheap: redraw every 600ms when not spinning)
  setInterval(function () {
    if (!anim && displayMode !== 'MINIMIZED' && !document.hidden) draw();
  }, 600);

  function colorFor(i, n) {
    var col = COLORS[i % COLORS.length];
    // avoid two equal neighbours when the last slice wraps to the first
    if (n > 1 && i === n - 1 && i % COLORS.length === 0) col = COLORS[5];
    return col;
  }

  function pointerIndex(rotDeg, n) {
    var pos = ((-rotDeg % 360) + 360) % 360;
    return Math.floor(pos / (360 / n)) % n;
  }

  var pointerEl = document.getElementById('pointer');
  var flickTimer = null;
  function flickPointer() {
    pointerEl.classList.add('flick');
    clearTimeout(flickTimer);
    flickTimer = setTimeout(function () { pointerEl.classList.remove('flick'); }, 45);
  }

  function startSpinAnimation(to, dur) {
    anim = { from: displayRot, to: to, start: performance.now(), dur: dur };
    highlightUntil = 0;
    hideResult();
    var n = segments().length;
    var lastIdx = n ? pointerIndex(displayRot, n) : -1;
    function frame(now) {
      if (!anim) return;
      var t = Math.min(1, (now - anim.start) / anim.dur);
      var e = 1 - Math.pow(1 - t, 4);
      displayRot = anim.from + (anim.to - anim.from) * e;
      if (n) {
        var idx = pointerIndex(displayRot, n);
        if (idx !== lastIdx) {
          lastIdx = idx;
          tick();
          flickPointer();
        }
      }
      draw();
      if (t < 1) requestAnimationFrame(frame);
      else {
        anim = null;
        displayRot = to;
        revealedSeq = state.spin.seq;
        highlightUntil = performance.now() + 4500;
        clearTimeout(highlightTimer);
        highlightTimer = setTimeout(draw, 4550);
        draw();
        chime();
        render();
        flashResult();
        burstConfetti();
      }
    }
    requestAnimationFrame(frame);
    render();
  }

  // ---------- confetti ----------
  var confettiCanvas = document.getElementById('confetti');
  var cctx = confettiCanvas.getContext('2d');
  var particles = [];
  var confettiRunning = false;

  function burstConfetti() {
    if (displayMode === 'MINIMIZED') return;
    var dpr = window.devicePixelRatio || 1;
    var W = window.innerWidth, H = window.innerHeight;
    confettiCanvas.width = Math.round(W * dpr);
    confettiCanvas.height = Math.round(H * dpr);
    cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var rect = canvas.getBoundingClientRect();
    var ox = rect.left + rect.width / 2, oy = rect.top + rect.height * 0.35;
    for (var i = 0; i < 140; i++) {
      var a = Math.random() * Math.PI * 2;
      var sp = 4 + Math.random() * 9;
      particles.push({
        x: ox, y: oy,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 5,
        w: 5 + Math.random() * 6, h: 3 + Math.random() * 5,
        rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
        color: COLORS[i % COLORS.length], life: 0,
      });
    }
    if (!confettiRunning) {
      confettiRunning = true;
      requestAnimationFrame(stepConfetti);
    }
  }

  function stepConfetti() {
    var W = window.innerWidth, H = window.innerHeight;
    var dpr = window.devicePixelRatio || 1;
    if (confettiCanvas.width !== Math.round(W * dpr) || confettiCanvas.height !== Math.round(H * dpr)) {
      confettiCanvas.width = Math.round(W * dpr);
      confettiCanvas.height = Math.round(H * dpr);
      cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    cctx.clearRect(0, 0, W, H);
    particles = particles.filter(function (p) { return p.y < H + 20 && p.life < 200; });
    particles.forEach(function (p) {
      p.life++;
      p.vx *= 0.985;
      p.vy = p.vy * 0.985 + 0.28;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      cctx.save();
      cctx.translate(p.x, p.y);
      cctx.rotate(p.rot);
      cctx.globalAlpha = Math.max(0, 1 - p.life / 200);
      cctx.fillStyle = p.color;
      cctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.life * 0.15 + p.rot)));
      cctx.restore();
    });
    if (particles.length) requestAnimationFrame(stepConfetti);
    else {
      confettiRunning = false;
      cctx.clearRect(0, 0, W, H);
    }
  }

  // ---------- UI ----------
  var $ = function (id) { return document.getElementById(id); };
  var els = {
    spin: $('spin'), result: $('result'), resultValue: $('result-value'), resultBy: $('result-by'),
    removeWinner: $('remove-winner'), status: $('status'), options: $('options'), people: $('people'),
    addForm: $('add-form'), addInput: $('add-input'), preset: $('preset'), savePreset: $('save-preset'),
    clear: $('clear'), resetPeople: $('reset-people'), lock: $('lock'), lockRow: $('lock-row'),
    mute: $('mute'), history: $('history'), customPanel: $('custom-panel'), peoplePanel: $('people-panel'),
    overlay: $('overlay'), overlayTitle: $('overlay-title'), overlayText: $('overlay-text'),
    count: $('count'), presence: $('presence'), presenceText: $('presence-text'),
  };
  var tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
  var tabsWrap = document.querySelector('.tabs');

  function nameFrame(pid, px, bold, color) {
    return F4T.profileFrame('name', pid, {
      fontSize: px + 'px', fontWeight: bold ? '800' : '600', color: color || '#f5f2ff',
      whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden', fontFamily: FONT,
    });
  }

  function avatarFrame(pid, px) {
    var f = F4T.profileFrame('avatar', pid, { width: px + 'px', height: px + 'px' });
    f.style.width = px + 'px';
    f.style.height = px + 'px';
    return f;
  }

  function winnerNode(w, big) {
    var span = document.createElement('span');
    span.className = 'winner';
    if (!w) return span;
    if (w.kind === 'person') {
      span.appendChild(avatarFrame(w.pid, big ? 38 : 16));
      var nf = nameFrame(w.pid, big ? 24 : 12, big);
      nf.classList.add(big ? 'name-big' : 'name-tiny');
      span.appendChild(nf);
    } else {
      span.textContent = w.label;
    }
    return span;
  }

  function winnerColor(w) {
    if (!w) return '';
    var segs = segments();
    var i = segs.findIndex(function (s) { return w.kind === 'person' ? s.pid === w.pid : s.id === w.id; });
    return i >= 0 ? colorFor(i, segs.length) : '#ffc94a';
  }

  function hideResult() {
    els.result.hidden = true;
  }

  function flashResult() {
    els.result.classList.remove('pop');
    void els.result.offsetWidth;
    els.result.classList.add('pop');
  }

  var lastResultKey = '';
  var lastPeopleKey = '';
  var lastHistoryKey = '';
  var lastPresenceKey = '';
  var lastOptionsKey = '';

  function render() {
    if (!state) {
      els.status.textContent = started ? 'Connecting to the host…' : 'Loading…';
      els.spin.disabled = true;
      draw();
      return;
    }
    var spinning = !!anim || Date.now() < spinningUntil;
    var canControl = isOwner() || (!state.locked && !hostGone);
    var segs = segments();

    // header presence
    var ids = participants.map(function (p) { return p.id; });
    var presenceKey = ids.join('|');
    if (presenceKey !== lastPresenceKey) {
      lastPresenceKey = presenceKey;
      els.presence.textContent = '';
      var shown = ids.slice(0, 4);
      if (ids.length > 4) {
        var more = document.createElement('span');
        more.className = 'more';
        more.textContent = '+' + (ids.length - 4);
        els.presence.appendChild(more);
      }
      shown.reverse().forEach(function (id) { els.presence.appendChild(avatarFrame(id, 22)); });
    }
    els.presenceText.textContent = ids.length === 1 ? 'Just you so far' : ids.length + ' people spinning together';

    // tabs/panels
    tabsWrap.classList.toggle('people', state.mode === 'people');
    tabs.forEach(function (t) {
      t.classList.toggle('active', t.dataset.mode === state.mode);
      t.disabled = !canControl || spinning;
    });
    els.customPanel.hidden = state.mode !== 'custom';
    els.peoplePanel.hidden = state.mode !== 'people';

    els.spin.disabled = !canControl || spinning || segs.length < 2;
    els.addInput.disabled = !canControl || state.options.length >= MAX_OPTIONS;
    els.addInput.placeholder = state.options.length >= MAX_OPTIONS ? 'Wheel is full (' + MAX_OPTIONS + ')' : 'Type an option and press Enter';
    els.addForm.querySelector('button').disabled = els.addInput.disabled;
    els.preset.disabled = !canControl || spinning;
    els.clear.disabled = !canControl || spinning || !state.options.length;
    els.savePreset.disabled = !state.options.length;
    els.resetPeople.disabled = !canControl || spinning || !state.excluded.length;
    els.lockRow.hidden = !isOwner();
    els.lock.checked = state.locked;
    els.mute.checked = userMuted;
    els.count.textContent = state.options.length + ' / ' + MAX_OPTIONS;

    // status line
    var status = '';
    if (spinning) status = 'Round and round it goes…';
    else if (segs.length < 2) status = state.mode === 'people' ? 'Need at least 2 people with the app open.' : 'Add at least 2 options to spin.';
    else if (!isOwner() && state.locked) status = '🔒 The host controls this wheel.';
    else status = 'Tap SPIN or the wheel — anyone can spin!';
    els.status.textContent = status;

    // options list
    var optionsKey = state.options.map(function (o) { return o.id; }).join('|') + '#' + canControl + spinning;
    if (optionsKey !== lastOptionsKey) {
      lastOptionsKey = optionsKey;
      els.options.textContent = '';
      if (!state.options.length) {
        var none = document.createElement('li');
        none.className = 'empty-note';
        none.textContent = 'No options yet. Add some above or load a preset.';
        els.options.appendChild(none);
      }
      state.options.forEach(function (o, i) {
        var li = document.createElement('li');
        li.style.setProperty('--c', colorFor(i, state.options.length));
        var txt = document.createElement('span');
        txt.className = 'label';
        txt.textContent = o.label;
        li.appendChild(txt);
        if (canControl) {
          var x = document.createElement('button');
          x.type = 'button';
          x.className = 'x';
          x.title = 'Remove';
          x.setAttribute('aria-label', 'Remove ' + o.label);
          x.textContent = '×';
          x.disabled = spinning;
          x.addEventListener('click', function () { act({ a: 'remove', id: o.id }); });
          li.appendChild(x);
        }
        els.options.appendChild(li);
      });
    }

    // people list (rebuild only when it changes; iframes reload when rebuilt)
    var peopleKey = state.people.join('|') + '#' + canControl + spinning;
    if (peopleKey !== lastPeopleKey) {
      lastPeopleKey = peopleKey;
      els.people.textContent = '';
      state.people.forEach(function (pid, i) {
        var li = document.createElement('li');
        li.style.setProperty('--c', colorFor(i, state.people.length));
        var num = document.createElement('span');
        num.className = 'num';
        num.textContent = String(i + 1);
        li.appendChild(num);
        li.appendChild(avatarFrame(pid, 24));
        var nf = nameFrame(pid, 14, false);
        nf.classList.add('name-small');
        li.appendChild(nf);
        if (canControl) {
          var x = document.createElement('button');
          x.type = 'button';
          x.className = 'x';
          x.title = 'Take off the wheel';
          x.textContent = '×';
          x.disabled = spinning;
          x.addEventListener('click', function () { act({ a: 'exclude', pid: pid }); });
          li.appendChild(x);
        }
        els.people.appendChild(li);
      });
    }

    // result card
    var w = state.spin.winner;
    var showResult = w && state.spin.seq <= revealedSeq && !spinning;
    var resultKey = showResult ? state.spin.seq + ':' + state.sid : '';
    if (resultKey !== lastResultKey) {
      lastResultKey = resultKey;
      els.resultValue.textContent = '';
      els.resultBy.textContent = '';
      if (showResult) {
        els.result.style.setProperty('--win-color', winnerColor(w));
        els.resultValue.appendChild(winnerNode(w, true));
        if (state.spin.by) {
          var by = document.createElement('span');
          by.className = 'by';
          by.appendChild(document.createTextNode('spun by '));
          by.appendChild(nameFrame(state.spin.by, 12, true, '#c9c0ee')).classList.add('name-tiny');
          els.resultBy.appendChild(by);
        }
      }
    }
    els.result.hidden = !showResult;
    var winnerStillOn = showResult && (w.kind === 'person'
      ? state.mode === 'people' && state.people.indexOf(w.pid) >= 0
      : state.mode === 'custom' && state.options.some(function (o) { return o.id === w.id; }));
    els.removeWinner.hidden = !(winnerStillOn && canControl);

    // history chips
    var visible = state.history.filter(function (h) { return h.seq <= revealedSeq && h.winner; });
    var historyKey = state.sid + visible.map(function (h) { return h.seq; }).join(',');
    if (historyKey !== lastHistoryKey) {
      lastHistoryKey = historyKey;
      els.history.textContent = '';
      visible.forEach(function (h) {
        var chip = document.createElement('span');
        chip.className = 'h';
        if (h.winner.kind === 'person') {
          chip.appendChild(avatarFrame(h.winner.pid, 16));
          var nf = nameFrame(h.winner.pid, 12, true);
          nf.classList.add('name-tiny');
          chip.appendChild(nf);
        } else {
          var dot = document.createElement('span');
          dot.className = 'dot';
          dot.style.setProperty('--c', winnerColor(h.winner) || COLORS[h.seq % COLORS.length]);
          var t = document.createElement('span');
          t.className = 't';
          t.textContent = h.winner.label;
          chip.appendChild(dot);
          chip.appendChild(t);
        }
        els.history.appendChild(chip);
      });
      if (!visible.length) {
        var empty = document.createElement('span');
        empty.className = 'none';
        empty.textContent = 'No spins yet — give it a whirl!';
        els.history.appendChild(empty);
      }
    }

    // overlay
    if (hostGone) {
      showOverlay('The host closed the wheel', 'Close and reopen Spin the Wheel to start a new one.');
    } else if (!isOwner() && !gotState) {
      showOverlay('Joining the wheel…', 'Getting the wheel from the host.');
    } else {
      els.overlay.hidden = true;
    }

    if (!anim) draw();
  }

  function showOverlay(title, text) {
    els.overlayTitle.textContent = title;
    els.overlayText.textContent = text;
    els.overlay.hidden = false;
  }

  // presets dropdown
  function fillPresets() {
    els.preset.textContent = '';
    var first = document.createElement('option');
    first.value = '';
    first.textContent = '📚 Load a preset list…';
    els.preset.appendChild(first);
    var add = function (group, list, prefix) {
      if (!list.length) return;
      var g = document.createElement('optgroup');
      g.label = group;
      list.forEach(function (p, i) {
        var opt = document.createElement('option');
        opt.value = prefix + i;
        opt.textContent = p.name;
        g.appendChild(opt);
      });
      els.preset.appendChild(g);
    };
    add('Built-in', PRESETS, 'b');
    add('Saved on this device', savedPresets(), 's');
  }

  function savedPresets() {
    var list = load('presets', []);
    return Array.isArray(list) ? list.filter(function (p) { return p && typeof p.name === 'string' && Array.isArray(p.items); }) : [];
  }

  // ---------- events ----------
  els.spin.addEventListener('click', function () {
    ensureAudio();
    act({ a: 'spin' });
  });

  canvas.addEventListener('click', function () {
    if (els.spin.disabled) return;
    ensureAudio();
    act({ a: 'spin' });
  });

  els.addForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var label = cleanLabel(els.addInput.value);
    if (!label) return;
    act({ a: 'add', label: label });
    els.addInput.value = '';
    els.addInput.focus();
  });

  els.clear.addEventListener('click', function () { act({ a: 'clear' }); });
  els.resetPeople.addEventListener('click', function () { act({ a: 'resetPeople' }); });

  els.removeWinner.addEventListener('click', function () {
    var w = state && state.spin.winner;
    if (!w) return;
    if (w.kind === 'person') act({ a: 'exclude', pid: w.pid });
    else act({ a: 'remove', id: w.id });
  });

  tabs.forEach(function (t) {
    t.addEventListener('click', function () { act({ a: 'mode', mode: t.dataset.mode }); });
  });

  els.preset.addEventListener('change', function () {
    var v = els.preset.value;
    els.preset.value = '';
    if (!v) return;
    var list = v[0] === 'b' ? PRESETS : savedPresets();
    var p = list[Number(v.slice(1))];
    if (p) act({ a: 'load', items: p.items });
  });

  els.savePreset.addEventListener('click', function () {
    if (!state || !state.options.length) return;
    var name = cleanLabel(window.prompt('Name this list (saved only on this device):', '') || '');
    if (!name) return;
    var list = savedPresets().filter(function (p) { return p.name !== name; });
    list.unshift({ name: name, items: state.options.map(function (o) { return o.label; }) });
    store('presets', list.slice(0, 20));
    fillPresets();
  });

  els.lock.addEventListener('change', function () { act({ a: 'lock', on: els.lock.checked }); });

  els.mute.addEventListener('change', function () {
    userMuted = els.mute.checked;
    store('muted', userMuted);
    ensureAudio();
    applyMute();
  });

  window.addEventListener('resize', resizeCanvas);
  if (window.ResizeObserver) new ResizeObserver(resizeCanvas).observe(canvas.parentElement);

  fillPresets();
  resizeCanvas();
  render();

  // Listeners are registered above; tell Free4Talk we're ready.
  F4T.ready();
})();
