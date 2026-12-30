'use strict';
// Offline only. All events, origins, clocks, storage and sockets are local fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, '..', 'feed.js'), 'utf8');
const start = 1_900_000_000_000;
const live = 'wss://pathofexile2.com/api/trade2/live/poe2/Example/test';
const defaults = { managed: true, enabled: true, spacing: 0, globalGap: 0, until: 0 };

function fixture(shared = new Map(), denied = false) {
  const window = new EventTarget();
  const location = new URL('https://pathofexile2.com/trade/search/poe2/Example/test/live');
  let now = start, serial = 0, opened = 0, observer;
  const timers = new Map(), reports = [], previous = [];
  class Native extends EventTarget {
    static OPEN = 1;
    constructor(url) {
      super();
      opened++;
      this.url = url;
      this.received = [];
      // An existing filter installed before the dashboard must still see messages.
      this.addEventListener('message', e => previous.push(e.data), true);
    }
    message(data) {
      this.dispatchEvent(new MessageEvent('message', { data: typeof data === 'string' ? data : JSON.stringify(data) }));
    }
    batch(...ids) { this.message({ count: ids.length, result: ids }); }
    end(code) { this.dispatchEvent(Object.assign(new Event('close'), { code })); }
    send() { throw new Error('unexpected outgoing frame'); }
    close() { throw new Error('unexpected socket close'); }
  }
  window.WebSocket = Native;
  window.addEventListener('noktd:feed', event => reports.push(JSON.parse(event.detail)));
  const context = vm.createContext({
    window, location, URL, CustomEvent, Date: { now: () => now },
    localStorage: {
      getItem(key) { if (denied) throw Error(); return shared.get(key) ?? null; },
      setItem(key, value) { if (denied) throw Error(); shared.set(key, value); },
    },
    PerformanceObserver: class {
      constructor(fn) { observer = fn; }
      observe(opts) { assert.equal(opts.type, 'resource'); }
    },
    setTimeout(fn, delay) { timers.set(++serial, [now + delay, fn]); return serial; },
    clearTimeout(id) { timers.delete(id); },
  });
  vm.runInContext(source, context);
  const installed = window.WebSocket;
  vm.runInContext(source, context);
  assert.equal(window.WebSocket, installed);
  assert.equal(installed.OPEN, 1);
  assert.equal(opened, 0);
  return {
    reports, shared, previous, location,
    latest: () => reports.at(-1),
    socket(url = live) {
      const socket = new window.WebSocket(url);
      assert(socket instanceof Native && socket instanceof window.WebSocket);
      socket.addEventListener('message', e => socket.received.push(e.data));
      return socket;
    },
    config(values = {}) {
      const detail = typeof values === 'string' ? values : JSON.stringify({ ...defaults, ...values });
      window.dispatchEvent(new CustomEvent('noktd:config', { detail }));
    },
    resource(name, responseStatus) { observer({ getEntries: () => [{ name, responseStatus }] }); },
    advance(ms) {
      now += ms;
      for (const [id, [time, fn]] of timers) {
        if (time <= now) { timers.delete(id); fn(); }
      }
    },
  };
}

test('preexisting sockets are observed, ordinary tabs pass through and config is reversible', () => {
  const tab = fixture(), socket = tab.socket();
  tab.config('invalid');
  tab.config('{"managed":"yes"}');
  socket.dispatchEvent(new Event('open'));
  socket.message({ auth: true });
  socket.batch('before');
  socket.batch('before');
  assert.equal(tab.reports.length, 0);
  assert.equal(tab.shared.size, 0);
  tab.config({ until: start + 5000 });
  assert.deepEqual(tab.latest(), { status: 'live', passed: 0, skipped: 0, lastAt: 0, reason: 'pause', until: start + 5000 });
  socket.batch('held');
  assert.equal(socket.received.length, 3);
  tab.config({ managed: false });
  socket.batch('after');
  tab.advance(500);
  assert.equal(tab.reports.length, 1);
  assert.equal(socket.received.length, 4);
  assert.equal(tab.previous.length, 5);
});

test('only normal listing messages on the native live socket can be discarded', () => {
  const tab = fixture();
  tab.config({ until: start + 5000 });
  assert.equal(tab.latest().status, 'waiting');
  for (const url of [live.replace('wss:', 'ws:'), live.replace('.com', '.com.invalid'), live.replace('/live/', '/chat/')]) {
    const socket = tab.socket(url);
    socket.batch('unrelated');
    assert.equal(socket.received.length, 1);
  }
  const socket = tab.socket();
  const controls = ['{', 'null', '{}', { count: 1, result: '' }, { count: -1, result: ['x'] },
    { count: 1.5, result: ['x'] }, { count: 2, result: [] }, { heartbeat: true },
    ...['auth', 'debug', 'error', 'status', 'retry', 'heartbeat'].map(key => ({ [key]: true, count: 1, result: ['x'] }))];
  for (const msg of controls) socket.message(msg);
  socket.batch('held');
  assert.equal(socket.received.length, controls.length);
  tab.location.pathname = '/trade/exchange/poe2/Example';
  socket.batch('outside');
  assert.equal(socket.received.length, controls.length + 1);
});

test('travel and manual deadlines are honored at receipt without editing Grabber keys', () => {
  const tab = fixture(), socket = tab.socket();
  tab.config();
  tab.shared.set('poe_topteleport_settings_v1', '{"intervalS":2}');
  tab.shared.set('poe_topteleport_click_lock_v1', JSON.stringify({ ts: start, until: start + 4000, id: 'private' }));
  const copy = [...tab.shared];
  socket.batch('a', 'b');
  tab.advance(3999);
  assert.equal(tab.latest().until, start + 4000);
  assert.equal(tab.latest().reason, 'travel');
  socket.batch('c');
  tab.advance(1);
  assert.equal(socket.received.length, 0);
  socket.batch('d');
  assert.equal(socket.received.length, 1);
  assert.deepEqual([...tab.shared], copy);
  tab.shared.set('poe2_live_cooldown_manual', String(start + 6000));
  socket.batch('e');
  tab.advance(250);
  assert.equal(tab.latest().reason, 'manual');
  assert.equal(tab.latest().skipped, 4);
  tab.advance(1750);
  tab.shared.set('poe_topteleport_click_lock_v1', 'broken');
  socket.batch('f');
  assert.equal(socket.received.length, 2);
  assert.equal(tab.latest().passed, 2);
});

test('per-socket spacing and cross-tab gap count items, never replay, and expire exactly', () => {
  const a = fixture(), b = fixture(a.shared), unmanaged = fixture(a.shared);
  const a1 = a.socket(), a2 = a.socket(), b1 = b.socket(), other = unmanaged.socket();
  for (const t of [a, b]) t.config({ spacing: 3000, globalGap: 1200 });
  a1.batch('a', 'b');
  other.batch('not-managed');
  assert.equal(other.received.length, 1);
  b.advance(1199);
  b1.batch('c');
  assert.equal(b.latest().reason, 'global');
  b.advance(1);
  b1.batch('d');
  a.advance(2400);
  a1.batch('e');
  assert.equal(a.latest().reason, 'spacing');
  a2.batch('f');
  a.advance(1200);
  a1.batch('g');
  a.advance(200);
  assert.equal(a.latest().lastAt, start + 3600);
  assert.equal(a.latest().passed, 4);
  assert.equal(a.latest().skipped, 1);
  assert.deepEqual([a1, a2, b1].map(s => s.received.length), [2, 1, 1]);
  assert.deepEqual([...a.shared.values()], [String(start + 3600)]);
});

test('batch deduplication preserves mixed batches, bounds reporting, and never emits payloads', () => {
  const tab = fixture(), socket = tab.socket();
  tab.config();
  socket.batch('secret-id');
  assert.equal(tab.latest().status, 'live');
  for (let i = 0; i < 100; i++) socket.batch('secret-id');
  assert.equal(tab.reports.length, 2);
  tab.advance(200);
  assert.equal(tab.latest().reason, 'duplicate');
  assert.equal(tab.latest().skipped, 100);
  socket.batch('secret-id', 'fresh');
  socket.message({ count: 1, result: 'opaque' });
  socket.message({ count: 1, result: 'opaque' });
  tab.advance(200);
  assert.equal(socket.received.length, 3);
  assert.deepEqual(JSON.parse(socket.received[1]).result, ['secret-id', 'fresh']);
  assert.equal(tab.latest().passed, 4);
  assert.equal(tab.latest().skipped, 101);
  assert.doesNotMatch(JSON.stringify(tab.reports), /secret-id|fresh|opaque|socket\.url/);
  tab.advance(60_000);
  socket.batch('secret-id');
  assert.equal(socket.received.length, 4);
});

test('limits latch even with smart filtering off, normal connection events still pass', () => {
  const tab = fixture();
  tab.config({ enabled: false, spacing: 2000 });
  const socket = tab.socket();
  assert.equal(tab.latest().status, 'connecting');
  socket.dispatchEvent(new Event('open'));
  assert.equal(tab.latest().status, 'connecting');
  socket.message({ auth: true });
  assert.equal(tab.latest().status, 'live');
  socket.batch('a');
  socket.batch('a');
  assert.equal(socket.received.length, 3);
  socket.dispatchEvent(new Event('error'));
  assert.equal(tab.latest().status, 'error');
  socket.end(1000);
  assert.equal(tab.latest().status, 'closed');
  tab.socket().end(1013);
  const next = tab.socket();
  next.message({ auth: true });
  next.batch('held');
  tab.advance(250);
  assert.equal(tab.latest().status, 'limited');
  assert.equal(tab.latest().reason, '1013');
  assert.equal(tab.latest().skipped, 1);
  assert.equal(next.received.length, 1);
});

test('explicit sign-out survives socket close, never inferred from open, and can recover', () => {
  const tab = fixture();
  tab.config({ enabled: false });
  for (const signal of [{ auth: false }, { status: 401 }, { error: { message: 'Unauthorized: private details' } }]) {
    const socket = tab.socket();
    socket.dispatchEvent(new Event('open'));
    assert.equal(tab.latest().status, 'connecting');
    socket.message(signal);
    assert.equal(socket.received.length, 1);
    assert.equal(tab.latest().status, 'signedOut');
    socket.end(1000);
    assert.equal(tab.latest().status, 'signedOut');
    assert.equal(tab.latest().reason, 'auth');
  }
  assert.doesNotMatch(JSON.stringify(tab.reports), /private details/);
  const recovered = tab.socket();
  recovered.message({ auth: true });
  assert.equal(tab.latest().status, 'live');
});

test('only same-origin trade HTTP 429s latch, and unavailable storage is safe', () => {
  const tab = fixture(new Map(), true);
  tab.config({ globalGap: 1000 });
  const socket = tab.socket();
  tab.resource('https://example.org/api/trade2/search', 429);
  tab.resource('/cdn/asset', 429);
  tab.resource('/api/trade2/search', 200);
  socket.batch('a');
  socket.batch('b');
  tab.advance(1000);
  socket.batch('c');
  tab.resource('/api/trade2/fetch/hidden', 429);
  socket.batch('d');
  tab.advance(250);
  assert.equal(tab.latest().reason, '429');
  assert.equal(tab.latest().status, 'limited');
  assert.equal(tab.latest().skipped, 2);
  assert.equal(socket.received.length, 2);
});

test('a shared travel deadline blocks new results even with smart spacing disabled',()=>{
  const a=fixture(), b=fixture();
  const x=a.socket(), y=b.socket();
  for(const tab of [a,b])tab.config({enabled:false,armed:true,travelUntil:start+12000,until:start+12000});
  for(const socket of [x,y]){
    socket.message({auth:true});
    socket.batch('blocked');
    assert.equal(socket.received.length,1);
  }
  for(const tab of [a,b]){
    tab.advance(12000);
    assert.equal(tab.latest().status,'live');
    assert.equal(tab.latest().skipped,1);
  }
  y.batch('new');
  assert.equal(y.received.length,2);
  assert(!y.received.some(msg=>msg.includes('blocked')));
});

test('a settings change before the first socket does not inject a second waiting report',()=>{
  const tab=fixture();
  tab.config();
  tab.config({armed:true});
  assert.equal(tab.reports.length,1);
});
