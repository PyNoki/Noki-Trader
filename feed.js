// MAIN world, document_start. Observe sockets created by the site's own live search.
(() => {
  'use strict';
  if (window.top && window.top!==window && !/^noki-search-[0-9a-f]{32}$/.test(window.name)) return;
  const installed = Symbol.for('noktd.feed.v1');
  if (window[installed] || !/^(?:www\.)?pathofexile2?\.com$/i.test(location.host)) return;
  window[installed] = true;

  const GAP_KEY = 'noktd:lastBatch:v1';
  const HOUR = 3_600_000;
  const sockets = new Map();
  const seen = new Map(); // Bounded and local to this page. Never publish IDs.
  const onSearch = () => /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?trade2?\/search\/poe2(?:\/|$)/i.test(location.pathname);
  const positive = n => Number.isFinite(n) && n > 0 ? n : 0;
  let travelUntil=0;
  let config = null, limited = '', idle = 'waiting', unavailable = false;
  let passed = 0, skipped = 0, lastAt = 0, lastGap = 0, duplicate = false;
  let timer = 0, reported = 0;

  function read(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function readJSON(key) {
    try { return JSON.parse(read(key)); } catch { return null; }
  }

  function hold(now, socket) {
    let until = 0, reason = '';
    function include(time, why) {
      if (time > now && time > until) { until = time; reason = why; }
    }
    include(travelUntil,'travel');
    include(config.until, 'pause');
    if (config.enabled || config.armed) {
      // Honor the Grabber's existing deadlines, never change its settings or locks.
      const request = readJSON('poe_topteleport_click_lock_v1');
      const ts = Number(request?.ts);
      if (ts > 0 && ts <= now && now - ts < HOUR) {
        const value = readJSON('poe_topteleport_settings_v1')?.intervalS;
        const seconds = value == null || value === '' || !Number.isFinite(+value) ? 12 : +value;
        include(ts + Math.min(HOUR, seconds * 1000), 'travel');
        const confirmation = Number(request.until);
        if (confirmation > ts && confirmation <= ts + HOUR) include(confirmation, 'travel');
      }
      const manual = Number(read('poe2_live_cooldown_manual'));
      if (manual <= now + HOUR) include(manual, 'manual');
    }
    if(config.enabled){
      if (socket?.accepted) include(socket.accepted + config.spacing, 'spacing');
      if (config.globalGap) {
        const shared = Number(read(GAP_KEY));
        if (shared > lastGap && shared <= now) lastGap = shared;
        if (lastGap && lastGap <= now) include(lastGap + config.globalGap, 'global');
      }
    }
    return { until, reason };
  }

  function report(immediate = false) {
    if (!config || !onSearch()) return;
    const now = Date.now();
    if (!immediate && now - reported < 200) {
      if (!timer) timer = setTimeout(() => report(true), 200);
      return;
    }
    clearTimeout(timer);
    timer = 0;
    reported = now;
    const active = [...sockets.values()];
    const current = active.find(s => s.phase === 'live') || active.at(-1);
    const status = limited ? 'limited' : unavailable ? 'error' : current?.phase ?? idle;
    const blocked = limited || (unavailable ? 'unavailable'
      : status === 'signedOut' ? 'auth' : status === 'error' ? 'socket' : '');
    const { until, reason } = blocked ? { until: 0, reason: blocked } : hold(now, current);
    const detail = JSON.stringify({
      status, passed, skipped, lastAt, until, reason: reason || (duplicate ? 'duplicate' : ''),
    });
    window.dispatchEvent(new CustomEvent('noktd:feed', { detail }));
  }

  function limit(code) {
    if (limited) return;
    limited = code;
    report(true);
  }

  function isListing(msg) {
    if (['auth', 'debug', 'error', 'status', 'retry', 'heartbeat', 'ping', 'pong'].some(key => key in msg)) return false;
    return Number.isSafeInteger(msg.count) && msg.count > 0 &&
      (typeof msg.result === 'string' || Array.isArray(msg.result)) && msg.result.length > 0;
  }

  function unauthorized(value) {
    return value === 401 || (typeof value === 'string' &&
      /^(?:401\b|unauthori[sz]ed\b|not (?:authenticated|logged in)\b|(?:login|authentication) required\b|invalid session\b)/i.test(value.trim()));
  }

  function receive(event, state) {
    if (!onSearch() || typeof event.data !== 'string') return;
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.status === 429 || msg.error?.code === 429) return limit('429');
    if (!isListing(msg)) {
      if (msg.auth === true) state.phase = 'live';
      else if (msg.auth === false || [msg.status, msg.error, msg.error?.code, msg.error?.message].some(unauthorized)) {
        state.phase = 'signedOut';
      } else if (msg.error) state.phase = 'error';
      else return;
      report(true);
      return;
    }
    const becameLive = state.phase !== 'live';
    state.phase = 'live';
    if (!config) return;
    const now = Date.now();
    const gate = limited || hold(now, state).until;
    const ids = Array.isArray(msg.result) ? msg.result : [msg.result];
    const known = id => typeof id === 'string' && id.length > 0 && id.length <= 512;
    // Never rewrite a server batch. If any ID is new or opaque, let the whole batch through.
    duplicate = !gate && config.enabled && ids.every(id => known(id) && seen.get(id) > now);
    if (gate || duplicate) {
      event.stopImmediatePropagation();
      skipped += msg.count;
    } else {
      lastAt = now;
      passed += msg.count;
      if (config.enabled) {
        state.accepted = now;
        if (config.globalGap) {
          lastGap = now;
          try { localStorage.setItem(GAP_KEY, String(now)); } catch { /* Local spacing still works. */ }
        }
        for (const id of ids) {
          if (!known(id)) continue;
          seen.delete(id);
          seen.set(id, now + 60_000);
          if (seen.size > 1024) seen.delete(seen.keys().next().value);
        }
      }
    }
    report(becameLive);
  }

  function observe(socket) {
    let url;
    try { url = new URL(socket.url); } catch { return; }
    if (!onSearch() || url.protocol !== 'wss:' || url.host !== location.host ||
        !/^\/api\/trade2?\/live\//i.test(url.pathname)) return;
    const state = { phase: 'connecting', accepted: 0 };
    sockets.set(socket, state);
    socket.addEventListener('open', () => report(true), { once: true });
    socket.addEventListener('message', event => receive(event, state), true);
    socket.addEventListener('error', () => {
      if (state.phase !== 'signedOut') state.phase = 'error';
      report(true);
    });
    socket.addEventListener('close', event => {
      sockets.delete(socket);
      idle = state.phase === 'signedOut' || unauthorized(event.reason) ? 'signedOut' : 'closed';
      if (event.code === 1013) limit('1013');
      else report(true);
    }, { once: true });
    report(true);
  }

  // Chain the existing constructor, including a preinstalled Grabber. Never open,
  // reconnect, send on, or close a socket. Only managed documents can suppress a batch.
  try {
    const wrapped = new Proxy(window.WebSocket, {
      construct(target, args, newTarget) {
        const socket = Reflect.construct(target, args, newTarget === wrapped ? target : newTarget);
        observe(socket);
        return socket;
      },
    });
    window.WebSocket = wrapped;
    unavailable = window.WebSocket !== wrapped;
  } catch { unavailable = true; }

  try {
    const observer = new PerformanceObserver(list => {
      if (!onSearch()) return;
      for (const entry of list.getEntries()) {
        if (entry.responseStatus !== 429) continue;
        let url;
        try { url = new URL(entry.name, location.href); } catch { continue; }
        if (url.origin === location.origin && /^\/api\/trade2?\//i.test(url.pathname)) limit('429');
      }
    });
    observer.observe({ type: 'resource' });
  } catch { /* Some browsers do not expose HTTP status via Resource Timing. */ }

  window.addEventListener('noktd:config', event => {
    if (typeof event.detail !== 'string' || event.detail.length > 4096) return;
    let data;
    try { data = JSON.parse(event.detail); } catch { return; }
    if (data?.managed === false) {
      config = null;
      clearTimeout(timer);
      timer = passed = skipped = lastAt = lastGap = 0;
      duplicate = false;
      seen.clear();
      for (const socket of sockets.values()) socket.accepted = 0;
      return;
    }
    if (data?.managed !== true || !onSearch()) return;
    const starting=!config;
    travelUntil=positive(data.travelUntil);
    config = {
      armed: data.armed===true,
      enabled: data.enabled === true, spacing: positive(data.spacing),
      globalGap: positive(data.globalGap), until: positive(data.until),
    };
    duplicate = false;
    if(starting || sockets.size || unavailable || limited)report(true);
  });
})();
