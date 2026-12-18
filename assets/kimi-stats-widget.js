/*
 * Kimi Code Desktop - composer stats widget
 * Shows live model output speed (tok/s) and this conversation's cache hit rate
 * in the input box footer toolbar.
 */
(function () {
  'use strict';
  if (window.__KMC_STATS_WIDGET__) return;
  window.__KMC_STATS_WIDGET__ = true;

  var WINDOW_MS = 1500;
  var TICK_MS = 200;
  var REST_PAGE_SIZE = 200;

  var PLUGIN_ID = 'kimi-stats-widget';
  var PLUGIN_DISPLAY_NAME = '输入框速度与缓存命中率';
  var PLUGIN_ICON_URL = '/kimi-stats-widget-icon.svg';
  var nativeFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  var captured = { token: null, origin: null, clientHeaders: {} };

  var state = {
    sessionId: null,
    agentId: 'main',
    loadSeq: 0,
    pluginEnabled: false,
    pluginGateSeq: 0,
    needsTurnsRetry: false,
    turns: new Map(),
    cachePct: null,
    live: null,
    finalSpeed: null,
    streaming: false,
    tokensPerChar: null,
    debugSpeedByStep: new Map(),
  };

  var ui = {
    root: null,
    speedEl: null,
    speedVal: null,
    cacheEl: null,
    cacheVal: null,
  };

  function fmtSpeed(v) {
    if (typeof v !== 'number' || !isFinite(v) || v <= 0) return '--';
    return v.toFixed(1);
  }

  function getStoredCredential() {
    try {
      var raw = window.localStorage && window.localStorage.getItem('kimi-web.server-credential');
      if (!raw) raw = window.sessionStorage && window.sessionStorage.getItem('kimi-web.server-credential');
      if (!raw) return null;
      try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && typeof parsed.credential === 'string') return parsed.credential;
      } catch (e) {}
      return raw;
    } catch (e) {
      return null;
    }
  }

  function getCredential() {
    return captured.token || getStoredCredential();
  }

  function normalizeBase(value) {
    if (!value) return '';
    var v = String(value).trim().replace(/\/+$/, '');
    if (v.toLowerCase().slice(-3) === '/v1') v = v.slice(0, -3);
    return v;
  }

  function getServerBase() {
    try {
      var q = new URLSearchParams(location.search).get('kimi_origin');
      if (q) return normalizeBase(q);
      var ss = sessionStorage.getItem('kimi-desktop-server-origin');
      if (ss) return normalizeBase(ss);
      var ls = localStorage.getItem('kimi-desktop-server-origin');
      if (ls) return normalizeBase(ls);
    } catch (e) {}
    if (captured.origin) return normalizeBase(captured.origin);
    if (location.protocol === 'http:' || location.protocol === 'https:') return normalizeBase(location.origin);
    return '';
  }

  function apiUrl(path) {
    var base = getServerBase();
    return base ? base + path : path;
  }

  function apiFetch(path, options) {
    var headers = {};
    for (var k in captured.clientHeaders) {
      if (Object.prototype.hasOwnProperty.call(captured.clientHeaders, k)) headers[k] = captured.clientHeaders[k];
    }
    var cred = getCredential();
    if (cred) headers.Authorization = 'Bearer ' + cred;
    if (options && options.headers) {
      for (var k2 in options.headers) {
        if (Object.prototype.hasOwnProperty.call(options.headers, k2)) headers[k2] = options.headers[k2];
      }
    }
    var opts = { method: (options && options.method) || 'GET', headers: headers };
    if (options && options.body !== undefined) opts.body = options.body;
    return (nativeFetch || window.fetch)(apiUrl(path), opts);
  }

  function noteOriginFromUrl(u) {
    try {
      var url = typeof u === 'string' ? u : (u && u.url ? String(u.url) : '');
      if (!url) return;
      var low = url.toLowerCase();
      if (low.indexOf('http://') === 0 || low.indexOf('https://') === 0) {
        captured.origin = new URL(url).origin;
      } else if (low.indexOf('ws://') === 0 || low.indexOf('wss://') === 0) {
        var rest = url.slice(low.indexOf('://') + 3);
        captured.origin = new URL((low.indexOf('wss://') === 0 ? 'https://' : 'http://') + rest).origin;
      }
    } catch (e) {}
  }

  function captureAuthorization(value) {
    if (typeof value !== 'string') return;
    if (value.slice(0, 7).toLowerCase() !== 'bearer ') return;
    var token = value.slice(7).trim();
    if (!token) return;
    var prev = captured.token;
    captured.token = token;
    if (prev !== token) {
      setTimeout(function () { try { refreshAuthDependent(); } catch (e) {} }, 0);
    }
  }

  function captureHeaders(headers) {
    if (!headers) return;
    try {
      if (typeof headers.forEach === 'function' && typeof headers.get === 'function') {
        headers.forEach(function (value, key) {
          var k = String(key).toLowerCase();
          if (k === 'authorization') captureAuthorization(value);
          else if (k.indexOf('x-kimi-client-') === 0) captured.clientHeaders[key] = value;
        });
        return;
      }
      if (Array.isArray(headers)) {
        for (var i = 0; i < headers.length; i++) {
          var pair = headers[i];
          if (pair && pair.length >= 2) {
            var lk = String(pair[0]).toLowerCase();
            if (lk === 'authorization') captureAuthorization(pair[1]);
            else if (lk.indexOf('x-kimi-client-') === 0) captured.clientHeaders[pair[0]] = pair[1];
          }
        }
        return;
      }
      if (typeof headers === 'object') {
        for (var k in headers) {
          if (!Object.prototype.hasOwnProperty.call(headers, k)) continue;
          var kk = String(k).toLowerCase();
          if (kk === 'authorization') captureAuthorization(headers[k]);
          else if (kk.indexOf('x-kimi-client-') === 0) captured.clientHeaders[k] = headers[k];
        }
      }
    } catch (e) {}
  }

  function readTarget() {
    var path = location.pathname || '';
    var m = /\/sessions\/([^\/?#]+)/.exec(path);
    if (!m) return { sessionId: null, agentId: 'main' };
    var a = /\/agents\/([^\/?#]+)/.exec(path);
    return { sessionId: decodeURIComponent(m[1]), agentId: a ? decodeURIComponent(a[1]) : 'main' };
  }

  function estimateTokens(text) {
    if (!text) return 0;
    if (state.tokensPerChar) return text.length * state.tokensPerChar;
    var cjk = 0;
    var other = 0;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code >= 0x2e80) cjk += 1;
      else other += 1;
    }
    return cjk * 0.7 + other * 0.25;
  }

  function usageTotalInput(u) {
    return (u.input_other || 0) + (u.input_cache_read || 0) + (u.input_cache_creation || 0);
  }

  function recomputeCache() {
    var read = 0;
    var total = 0;
    state.turns.forEach(function (t) {
      if (!t || !t.usage) return;
      if (t.status !== 'ended') return;
      var u = t.usage;
      read += u.input_cache_read || 0;
      total += usageTotalInput(u);
    });
    state.cachePct = total > 0 ? read / total : null;
  }

  var CSS = [
    '.kmc-stats{display:inline-flex;align-items:center;gap:2px;height:var(--composer-control-size,32px);padding:0 var(--space-2,8px);border-radius:var(--radius-full,999px);font-family:var(--font-ui,inherit);font-size:var(--text-sm,12px);line-height:1;color:var(--color-text-muted,#8a8a8a);white-space:nowrap;user-select:none;flex:none;transition:color .15s ease}',
    '.kmc-stats .kmc-stat{display:inline-flex;align-items:center;gap:4px;height:100%;padding:0 var(--space-2,6px);border-radius:var(--radius-full,999px)}',
    '.kmc-stats .kmc-stat svg{width:13px;height:13px;flex:none;opacity:.85}',
    '.kmc-stats .kmc-val{font-variant-numeric:tabular-nums;letter-spacing:0}',
    '.kmc-stats .kmc-sep{width:1px;height:12px;background:currentColor;opacity:.18;flex:none}',
    '.kmc-stats .kmc-speed.is-streaming{color:var(--color-accent,#4fa8ff)}',
    '.kmc-stats .kmc-speed.is-streaming svg{opacity:1}',
    '.kmc-stats.narrow .kmc-cache,.kmc-stats.narrow .kmc-sep{display:none}',
    '@media (max-width: 760px){.kmc-stats .kmc-cache,.kmc-stats .kmc-sep{display:none}}'
  ].join('\n');

  function ensureStyle() {
    if (document.getElementById('kmc-stats-style')) return;
    var st = document.createElement('style');
    st.id = 'kmc-stats-style';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  function makeSvg(children) {
    var svgNS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      var el = document.createElementNS(svgNS, c[0]);
      for (var k in c[1]) el.setAttribute(k, c[1][k]);
      svg.appendChild(el);
    }
    return svg;
  }

  function buildUI() {
    var root = document.createElement('span');
    root.className = 'kmc-stats';
    root.id = 'kmc-stats';
    root.setAttribute('role', 'status');

    var speed = document.createElement('span');
    speed.className = 'kmc-stat kmc-speed';
    speed.title = '模型输出速度（tokens/秒）：生成中实时更新，结束后显示上一步的最终速度';
    var bolt = makeSvg([['polygon', { points: '13 2 4 14 11 14 10 22 20 10 13 10 13 2' }]]);
    var speedVal = document.createElement('span');
    speedVal.className = 'kmc-val kmc-speed-val';
    speedVal.textContent = '-- tok/s';
    speed.appendChild(bolt);
    speed.appendChild(speedVal);

    var sep = document.createElement('span');
    sep.className = 'kmc-sep';

    var cache = document.createElement('span');
    cache.className = 'kmc-stat kmc-cache';
    cache.title = '本对话累计缓存命中率 = 缓存命中的输入 tokens / 全部输入 tokens，每轮对话结束后更新';
    var db = makeSvg([
      ['ellipse', { cx: '12', cy: '5', rx: '8', ry: '3' }],
      ['path', { d: 'M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5' }]
    ]);
    var cacheVal = document.createElement('span');
    cacheVal.className = 'kmc-val kmc-cache-val';
    cacheVal.textContent = '缓存 --';
    cache.appendChild(db);
    cache.appendChild(cacheVal);

    root.appendChild(speed);
    root.appendChild(sep);
    root.appendChild(cache);

    ui.root = root;
    ui.speedEl = speed;
    ui.speedVal = speedVal;
    ui.cacheEl = cache;
    ui.cacheVal = cacheVal;
    return root;
  }

  function findAnchor() {
    var selectors = [
      '.chat-dock .composer-card .toolbar .toolbar-left',
      '.composer-card .toolbar .toolbar-left',
      '.toolbar .toolbar-left',
    ];
    for (var s = 0; s < selectors.length; s++) {
      var list = document.querySelectorAll(selectors[s]);
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (el.getClientRects && el.getClientRects().length === 0) continue;
        var card = el.closest ? el.closest('.composer-card') : null;
        if (card && card.closest && card.closest('.sc-dock, .side-chat, .sc-panel')) continue;
        return el;
      }
    }
    return null;
  }

  function mountUI() {
    if (!document.body) return;
    ensureStyle();
    if (!ui.root) buildUI();
    var anchor = findAnchor();
    if (!anchor) {
      if (ui.root && ui.root.isConnected) ui.root.style.display = 'none';
      return;
    }
    var perm = anchor.querySelector('.perm-pill');
    var ref = perm && perm.parentElement === anchor ? perm.nextSibling : null;
    if (ui.root.parentElement !== anchor) {
      if (ref) anchor.insertBefore(ui.root, ref);
      else anchor.appendChild(ui.root);
    } else if (ref !== null && ref !== ui.root) {
      anchor.insertBefore(ui.root, ref);
    }
    ui.root.style.display = visible() ? '' : 'none';
  }

  function visible() {
    return !!(state.sessionId && state.pluginEnabled);
  }

  function render() {
    if (!ui.root) return;
    ensureStyle();
    if (!ui.root.isConnected) mountUI();
    if (!ui.root) return;
    ui.root.style.display = visible() ? '' : 'none';
    if (!visible()) return;

    var speed = null;
    var streaming = false;
    if (state.streaming && state.live) {
      speed = computeLiveSpeed();
      streaming = true;
    } else if (typeof state.finalSpeed === 'number') {
      speed = state.finalSpeed;
    }
    ui.speedVal.textContent = fmtSpeed(speed) + ' tok/s';
    ui.speedEl.classList.toggle('is-streaming', streaming && !!(speed && speed > 0));

    if (typeof state.cachePct === 'number' && isFinite(state.cachePct)) {
      var pct = state.cachePct * 100;
      var pctText = pct >= 10 ? String(Math.round(pct)) : pct.toFixed(1);
      ui.cacheVal.textContent = '缓存 ' + pctText + '%';
    } else {
      ui.cacheVal.textContent = '缓存 --';
    }

    var anchor = ui.root.parentElement;
    if (anchor) {
      var narrow = anchor.clientWidth > 0 && anchor.clientWidth < 230;
      ui.root.classList.toggle('narrow', narrow);
    }
  }

  function computeLiveSpeed() {
    var live = state.live;
    if (!live) return 0;
    var now = Date.now();
    var cutoff = now - WINDOW_MS;
    var ev = live.events;
    while (ev.length && ev[0].ts < cutoff) ev.shift();
    var tokens = 0;
    for (var i = 0; i < ev.length; i++) tokens += ev[i].tokens;
    if (tokens <= 0) return 0;
    var span = now - Math.max(live.firstDeltaTs, cutoff);
    if (span < 250) span = 250;
    return tokens / (span / 1000);
  }

  function onDelta(frame) {
    var d = frame.delta;
    if (typeof d !== 'string' || !d.length) return;
    var now = Date.now();
    if (!state.live) {
      state.live = { events: [], firstDeltaTs: now, lastDeltaTs: now, chars: 0 };
    }
    var live = state.live;
    live.events.push({ ts: now, tokens: estimateTokens(d) });
    live.lastDeltaTs = now;
    live.chars += d.length;
    state.streaming = true;
  }

  function finishStep(step) {
    if (!step || !step.usage) return;
    var out = step.usage.output || 0;
    var live = state.live;
    var speed = null;

    var dbg = state.debugSpeedByStep.get(step.index);
    if (dbg && dbg.streamMs >= 50 && dbg.tokens > 0) {
      speed = dbg.tokens / (dbg.streamMs / 1000);
    } else if (live && live.lastDeltaTs > live.firstDeltaTs) {
      var streamMs = live.lastDeltaTs - live.firstDeltaTs;
      if (streamMs >= 50 && out > 0) speed = out / (streamMs / 1000);
    }
    if ((speed === null || !isFinite(speed) || speed <= 0) && out > 0 && step.started_at && step.ended_at) {
      var totalMs = Date.parse(step.ended_at) - Date.parse(step.started_at);
      if (totalMs > 50) speed = out / (totalMs / 1000);
    }

    if (live && live.chars > 0 && out > 0) {
      var ratio = out / live.chars;
      if (ratio > 0.05 && ratio < 4) state.tokensPerChar = ratio;
    }
    if (typeof speed === 'number' && isFinite(speed) && speed > 0) {
      state.finalSpeed = speed;
    }
    state.streaming = false;
    state.live = null;
    state.debugSpeedByStep.delete(step.index);
    render();
  }

  function isActive(frame) {
    if (!state.sessionId) return false;
    if (frame.session_id && frame.session_id !== state.sessionId) return false;
    if (frame.agent_id && frame.agent_id !== state.agentId) return false;
    return true;
  }

  function applyTurn(turnLike) {
    if (!turnLike || !turnLike.turn_id) return;
    state.turns.set(turnLike.turn_id, { usage: turnLike.usage || null, status: turnLike.status || 'ended' });
  }

  function handleFrame(frame) {
    if (!frame || typeof frame !== 'object') return;
    var type = frame.type;
    if (type === 'turns') {
      if (!isActive(frame)) return;
      var list = Array.isArray(frame.turns) ? frame.turns : [];
      if (!frame.has_more) state.turns = new Map();
      for (var i = 0; i < list.length; i++) applyTurn(list[i]);
      recomputeCache();
      render();
      return;
    }
    if (!isActive(frame)) return;

    if (type === 'turn.started') {
      state.streaming = false;
      state.live = null;
      if (frame.turn) applyTurn(frame.turn);
      render();
    } else if (type === 'turn.updated') {
      if (frame.step) finishStep(frame.step);
    } else if (type === 'turn.ended') {
      if (frame.turn) applyTurn(frame.turn);
      if (frame.turn && !frame.turn.usage) refreshTurns();
      recomputeCache();
      state.streaming = false;
      state.live = null;
      render();
    } else if (type === 'item.delta') {
      onDelta(frame);
    } else if (type === 'item.ended') {
      var item = frame.item;
      if (item && item.debug && item.debug.timing && item.debug.usage) {
        var tm = item.debug.timing;
        var us = item.debug.usage;
        if (typeof tm.stream_ms === 'number' && typeof us.output === 'number') {
          state.debugSpeedByStep.set(item.step_index, { streamMs: tm.stream_ms, tokens: us.output });
        }
      }
    }
  }

  async function refreshTurns() {
    var sid = state.sessionId;
    var agent = state.agentId;
    if (!sid) return;
    var seq = ++state.loadSeq;
    var fetched = [];
    var before = null;
    var failed = false;
    try {
      for (var page = 0; page < 50; page++) {
        var url = '/api/v1/sessions/' + encodeURIComponent(sid) + '/agents/' + encodeURIComponent(agent) +
          '/turns?page_size=' + REST_PAGE_SIZE + (before !== null ? '&before_ordinal=' + before : '');
        var res = await apiFetch(url);
        if (!res.ok) { failed = true; break; }
        var body = await res.json();
        var data = (body && body.data) || body || {};
        var turns = Array.isArray(data.turns) ? data.turns : [];
        for (var i = 0; i < turns.length; i++) fetched.push(turns[i]);
        if (!data.has_more || turns.length === 0) break;
        var minOrd = Infinity;
        for (var j = 0; j < turns.length; j++) {
          if (typeof turns[j].ordinal === 'number' && turns[j].ordinal < minOrd) minOrd = turns[j].ordinal;
        }
        if (!isFinite(minOrd) || minOrd <= 0) break;
        before = minOrd;
      }
    } catch (e) { failed = true; }
    if (seq !== state.loadSeq || sid !== state.sessionId) return;
    state.needsTurnsRetry = failed;
    for (var k = 0; k < fetched.length; k++) {
      var t = fetched[k];
      if (!t || !t.turn_id) continue;
      var existing = state.turns.get(t.turn_id);
      if (existing && existing.status === 'ended' && existing.usage) continue;
      if (existing && existing.status === 'ended' && t.status !== 'ended') continue;
      state.turns.set(t.turn_id, { usage: t.usage || null, status: t.status || 'ended' });
    }
    recomputeCache();
    render();
  }

  function resetForSession(sessionId, agentId) {
    state.sessionId = sessionId;
    state.agentId = agentId || 'main';
    state.turns = new Map();
    state.cachePct = null;
    state.live = null;
    state.finalSpeed = null;
    state.streaming = false;
    state.tokensPerChar = null;
    state.debugSpeedByStep = new Map();
    state.needsTurnsRetry = false;
    render();
    if (sessionId) refreshTurns();
  }

  function syncLocation() {
    var t = readTarget();
    if (t.sessionId !== state.sessionId || (t.sessionId && t.agentId !== state.agentId)) {
      resetForSession(t.sessionId, t.agentId);
    }
  }

  function refreshAuthDependent() {
    try { checkPluginEnabled(); } catch (e) {}
    try {
      if (state.sessionId && state.needsTurnsRetry) {
        state.needsTurnsRetry = false;
        refreshTurns();
      }
    } catch (e) {}
  }

  function installFetchHook() {
    if (!nativeFetch || (window.fetch && window.fetch.__kmcHooked)) return;
    var wrapped = function (input, init) {
      try {
        noteOriginFromUrl(input);
        if (input && typeof input === 'object' && input.url) noteOriginFromUrl(input.url);
        if (init && init.headers) captureHeaders(init.headers);
        if (input && typeof input === 'object' && input.headers) captureHeaders(input.headers);
      } catch (e) {}
      return nativeFetch(input, init);
    };
    wrapped.__kmcHooked = true;
    try { window.fetch = wrapped; } catch (e) {}
  }

  function installWebSocketHook() {
    var Native = window.WebSocket;
    if (!Native || Native.__kmcHooked) return;
    function WrappedWebSocket(url, protocols) {
      try {
        noteOriginFromUrl(url);
        var plist = typeof protocols === 'string' ? [protocols] : (protocols || []);
        for (var pi = 0; pi < plist.length; pi++) {
          var pv = String(plist[pi]);
          if (pv.indexOf('kimi-code.bearer.') === 0) captureAuthorization('Bearer ' + pv.slice('kimi-code.bearer.'.length));
        }
      } catch (e) {}
      var ws = protocols === undefined ? new Native(url) : new Native(url, protocols);
      try {
        ws.addEventListener('message', function (ev) {
          if (typeof ev.data !== 'string') return;
          var frame;
          try { frame = JSON.parse(ev.data); } catch (e) { return; }
          try { handleFrame(frame); } catch (e) {}
        });
      } catch (e) {}
      return ws;
    }
    WrappedWebSocket.prototype = Native.prototype;
    try { Object.setPrototypeOf(WrappedWebSocket, Native); } catch (e) {}
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) {
      try { Object.defineProperty(WrappedWebSocket, k, { value: Native[k], enumerable: true }); } catch (e) {}
    });
    WrappedWebSocket.__kmcHooked = true;
    try { window.WebSocket = WrappedWebSocket; } catch (e) {}
  }

  function installHistoryHooks() {
    ['pushState', 'replaceState'].forEach(function (name) {
      var orig = history[name];
      if (typeof orig !== 'function' || orig.__kmcHooked) return;
      var patched = function () {
        var r = orig.apply(this, arguments);
        try { syncLocation(); } catch (e) {}
        return r;
      };
      patched.__kmcHooked = true;
      history[name] = patched;
    });
    window.addEventListener('popstate', function () { try { syncLocation(); } catch (e) {} });
  }

  async function checkPluginEnabled() {
    var seq = ++state.pluginGateSeq;
    var enabled = false;
    try {
      var res = await apiFetch('/api/v1/plugins');
      if (res.ok) {
        var body = await res.json();
        var data = (body && body.data) || body || {};
        var list = Array.isArray(data.plugins) ? data.plugins : [];
        for (var i = 0; i < list.length; i++) {
          if (list[i] && list[i].id === PLUGIN_ID && list[i].enabled === true) { enabled = true; break; }
        }
      }
    } catch (e) {
      enabled = state.pluginEnabled;
    }
    if (seq !== state.pluginGateSeq) return;
    if (state.pluginEnabled !== enabled) {
      state.pluginEnabled = enabled;
      render();
    } else if (!ui.root || !ui.root.isConnected) {
      mountUI();
      render();
    }
  }

  function patchPluginIcon() {
    if (!document.querySelectorAll) return;
    var icons = document.querySelectorAll('.plugin-icon');
    for (var i = 0; i < icons.length; i++) {
      var el = icons[i];
      var row = el.closest ? el.closest('[data-plugin-row]') : null;
      var matched = row ? row.getAttribute('data-plugin-row') === PLUGIN_ID : false;
      if (!matched) {
        var host = el.parentElement;
        matched = !!(host && host.textContent && host.textContent.indexOf(PLUGIN_DISPLAY_NAME) !== -1);
      }
      if (!matched) {
        var stale = el.querySelector('img.kmc-plugin-icon');
        if (stale) {
          stale.parentNode && stale.parentNode.removeChild(stale);
          var fallback = el.querySelector('svg');
          if (fallback) fallback.style.display = '';
        }
        continue;
      }
      if (el.querySelector('img.kmc-plugin-icon')) continue;
      var img = document.createElement('img');
      img.className = 'plugin-icon__image kmc-plugin-icon';
      img.alt = '';
      img.src = PLUGIN_ICON_URL;
      img.addEventListener('error', function (ev) {
        var node = ev.currentTarget;
        try {
          if (node && node.parentNode) node.parentNode.removeChild(node);
          var svg = el.querySelector('svg');
          if (svg) svg.style.display = '';
        } catch (e) {}
      });
      var svg = el.querySelector('svg');
      if (svg) svg.style.display = 'none';
      el.insertBefore(img, el.firstChild);
    }
  }

  function start() {
    installFetchHook();
    installWebSocketHook();
    installHistoryHooks();
    syncLocation();

    if (typeof MutationObserver === 'function') {
      var obs = new MutationObserver(function () {
        if (!ui.root || !ui.root.isConnected) mountUI();
      });
      obs.observe(document.documentElement, { childList: true, subtree: true });
    }

    checkPluginEnabled();
    setInterval(function () {
      try {
        syncLocation();
        if (state.sessionId && state.needsTurnsRetry && getCredential()) {
          state.needsTurnsRetry = false;
          refreshTurns();
        }
        if (!ui.root || !ui.root.isConnected) mountUI();
        patchPluginIcon();
        if (state.streaming) render();
      } catch (e) {}
    }, TICK_MS);
    setInterval(function () { checkPluginEnabled(); }, 1500);
    window.addEventListener('focus', function () { checkPluginEnabled(); });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) checkPluginEnabled();
    });

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { mountUI(); render(); });
    } else {
      mountUI();
      render();
    }
  }

  window.__KMC_STATS = {
    state: state,
    captured: captured,
    getCredential: getCredential,
    getServerBase: getServerBase,
    handleFrame: handleFrame,
    render: render,
    checkPluginEnabled: checkPluginEnabled,
    patchPluginIcon: patchPluginIcon,
    reset: function (sessionId, agentId) { resetForSession(sessionId, agentId); },
  };

  start();
})();
