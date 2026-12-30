'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
require('../links.js');
require('../engine.js');
const { blank, readSettings, command, gate, report, find, config, holdRate, retryMs, launchAt } = globalThis.TradeEngine;

// Simulate the worker's serialized calls, a clock and tab lifecycle without Chrome.
async function fixture(count, delay = 0) {
  const s = blank(), opened = [], closed = [], ids = [];
  let clock = Date.UTC(2026, 11, 29);
  const advance = ms => { clock += ms; };
  const adapter = {
    now: () => clock,
    async open(p) {
      opened.push({ id: p.id, url: p.liveUrl, start: clock });
      advance(delay);
      return { id: opened.length, groupId: 51 };
    },
    async close(slot, p) { closed.push({ id: p.id, tab: slot.tab }); },
  };
  const send = (type, props = {}) => command(s, { type, ...props }, adapter);
  const update = (id, status, fields = {}) => report(s, id, { status, ...fields }, clock);
  for (let i = 0; i < count; i++) {
    const data = { type: 'Shield ' + i, status: { option: 'securable' }, stats: [] };
    const url = 'https://pathofexile2.com/trade/search/poe2/Standard/' +
      gzipSync(JSON.stringify(data)).toString('base64url');
    ids.push((await send('save', { url })).id);
  }
  return { s, ids, opened, closed, adapter, advance, send, update };
}

test('starts in FIFO order at least five seconds after each completion and never catches up in a burst', async () => {
  const { s, ids, send, adapter, advance, opened } = await fixture(4, 1250);
  s.auth = 'signedIn';
  await send('startAll');
  assert.equal(s.nextAt, opened[0].start + 6250);
  advance(4999);
  await send('tick');
  assert.equal(opened.length, 1);
  advance(1);
  await send('tick');
  assert.equal(opened[1].start - opened[0].start, 6250);
  advance(3600000);
  await send('tick');
  await send('tick');
  assert.equal(opened.length, 3);
  assert.equal(s.nextAt, adapter.now() + 5000);
  advance(5000);
  await send('tick');
  assert.deepEqual(opened.map(t => t.id), ids);
  assert.equal(gate(s), '');
});

test('deduplicates active and queued presets, enforces cap and releases exactly one slot', async () => {
  const { s, ids, send, advance, opened, closed } = await fixture(4);
  s.auth = 'signedIn';
  await send('settings', { ...s.settings, cap: 2 });
  await send('startAll');
  await send('startAll');
  await send('start', { id: ids[1] });
  assert.deepEqual(s.queue, ids.slice(1));
  advance(5000);
  await send('tick');
  assert.equal(gate(s), 'cap');
  advance(50000);
  await send('tick');
  assert.equal(opened.length, 2);
  await send('stop', { id: ids[0] });
  assert.deepEqual(closed, [{ id: ids[0], tab: 1 }]);
  assert.deepEqual(Object.keys(s.slots), ids.slice(1, 3));
  assert.deepEqual(s.queue, [ids[3]]);
  await send('stop', { id: ids[3] });
  assert.deepEqual(s.queue, []);
  await send('stopAll');
  assert.equal(closed.length, 3);
  assert.deepEqual(s.slots, {});
  assert.equal(s.group, null);
  assert.equal(s.presets.length, 4);
});

test('unknown login permits a single verification page and a signed-out report holds the queue', async () => {
  const { s, ids, send, advance, opened, closed, update } = await fixture(3);
  await send('startAll');
  assert.equal(gate(s), 'verify');
  advance(5000);
  await send('tick');
  assert.equal(opened.length, 1);
  update(ids[0], 'signedOut');
  assert.equal(gate(s), 'login');
  advance(60000);
  await send('tick');
  assert.equal(opened.length, 1);
  await send('resume');
  assert.deepEqual(closed, [{ id: ids[0], tab: 1 }]);
  assert.equal(gate(s), 'verify');
  assert.equal(opened.length, 2);
  assert.ok(s.queue.includes(ids[0]));
  update(opened[1].id, 'live');
  assert.equal(gate(s), 'ready');
});

test('a late live heartbeat from a different tab cannot clear a sign-in hold', async () => {
  const { s, ids, send, advance, opened, update } = await fixture(3);
  await send('startAll');
  update(ids[0], 'live');
  advance(5000);
  await send('tick');
  update(ids[1], 'signedOut');
  update(ids[0], 'live', { passed: 1 });
  assert.equal(gate(s), 'login');
  advance(10000);
  await send('tick');
  assert.equal(opened.length, 2);
  assert.deepEqual(s.queue, [ids[2]]);
});

test('429 honors Retry-After, suppresses starts after expiry and needs explicit resume', async () => {
  const { s, ids, send, adapter, advance, opened, update, closed } = await fixture(3);
  await send('startAll');
  const now = adapter.now();
  assert.equal(retryMs('12.5', now), 12500);
  assert.equal(retryMs(new Date(now + 90000).toUTCString(), now), 90000);
  assert.equal(retryMs('invalid', now), 0);
  assert.equal(retryMs(new Date(now - 1000).toUTCString(), now), 0);
  holdRate(s, 90000, now);
  update(ids[0], 'limited', { reason: '429' });
  holdRate(s, 2000, now + 100);
  assert.equal(s.retryAt, now + 90000);
  assert.equal(gate(s), 'rate');
  assert.equal(config(s).until, Number.MAX_SAFE_INTEGER);
  advance(89999);
  await assert.rejects(send('resume'), /cooldown/);
  assert.deepEqual(closed, []);
  advance(1);
  await send('tick');
  assert.equal(opened.length, 1);
  assert.equal(gate(s), 'rate');
  await send('resume');
  assert.equal(s.limited, false);
  assert.equal(s.retryAt, 0);
  assert.equal(closed.length, 1);
  assert.equal(opened.length, 2);
  assert.ok(s.queue.includes(ids[0]));
  holdRate(s, 0, adapter.now());
  assert.equal(s.retryAt, adapter.now() + 60000);
});

test('rename keeps the tab, repricing queues a restart, history preserves the original and prior links', async () => {
  const { s, ids: [id], send, advance, opened, closed } = await fixture(1);
  const original = find(s, id).url;
  await send('start', { id });
  const rename = await send('save', { id, url: original + '/live', name: '  Shields  ' });
  assert.equal(rename.restart, false);
  assert.equal(find(s, id).name, 'Shields');
  assert.equal(closed.length, 0);
  await assert.rejects(send('save', { id, url: original, price: { min: 3, max: 1 } }));
  assert.equal(s.slots[id].tab, 1);
  const edit = await send('save', { id, url: original, price: { max: 7, currency: 'divine' } });
  assert.equal(edit.restart, true);
  assert.deepEqual(closed, [{ id, tab: 1 }]);
  assert.deepEqual(s.queue, [id]);
  assert.equal(find(s, id).previousUrl, original);
  const first = find(s, id).url;
  assert.notEqual(first, original);
  advance(5000);
  await send('tick');
  assert.equal(opened[1].url, first + '/live');
  await send('save', { id, url: first, price: { max: 6, currency: 'divine' } });
  assert.equal(find(s, id).originalUrl, original);
  assert.equal(find(s, id).previousUrl, first);
  assert.equal(find(s, id).price.max, 6);
  await send('cancel');
  advance(10000);
  await send('tick');
  assert.equal(opened.length, 2);
});

test('duplicate saves and invalid settings leave presets and settings intact', async () => {
  const { s, ids: [id, second], send } = await fixture(2);
  const original = structuredClone(s);
  const url = find(s, id).liveUrl;
  assert.deepEqual(await send('save', { url, dedupe: true }), { id, duplicate: true });
  await assert.rejects(send('save', { id: second, url }), /Already saved/);
  for (const cap of [0, 101, 1.5]) await assert.rejects(send('settings', { ...s.settings, cap }));
  assert.deepEqual(s, original);
});

test('failed opening holds remaining work and counts toward the five-second gap', async () => {
  const { s, adapter, ids, send, advance, opened } = await fixture(2);
  const success = adapter.open;
  adapter.open = async () => { advance(2200); throw Error('Tab unavailable'); };
  await send('startAll');
  assert.equal(gate(s), 'hold');
  assert.equal(s.errors[ids[0]], 'Tab unavailable');
  assert.equal(s.nextAt, adapter.now() + 5000);
  adapter.open = success;
  await send('resume');
  assert.equal(opened.length, 0);
  advance(5000);
  await send('tick');
  assert.equal(opened[0].id, ids[1]);
});

test('reports add only new activity, sanitize fields, bound history and ignore closed tabs', async () => {
  const { s, ids: [id], send, adapter, advance, update } = await fixture(1);
  await send('start', { id });
  const now = adapter.now();
  update(id, 'live', { passed: 3, skipped: 1, reason: 'spacing', lastAt: now + 50 });
  assert.equal(s.slots[id].lastAt, now);
  assert.equal(s.slots[id].skipped, 1);
  assert.equal(s.slots[id].reason, 'spacing');
  update(id, 'live', { passed: 3 });
  advance(25);
  update(id, 'unknown', { passed: 5, skipped: -1, reason: 'bad', until: Infinity });
  assert.deepEqual(s.activity, [{ id, count: 2, time: now + 25 }, { id, count: 3, time: now }]);
  assert.equal(s.slots[id].status, 'waiting');
  assert.equal(s.slots[id].reason, '');
  assert.equal(s.slots[id].skipped, 0);
  assert.equal(s.slots[id].until, 0);
  for (let n = 6; n <= 75; n++) { advance(1); update(id, 'live', { passed: n }); }
  assert.equal(s.activity.length, 60);
  assert.equal(s.activity[0].time, adapter.now());
  assert.equal(s.activity.at(-1).time, adapter.now() - 59);
  const history = structuredClone(s.activity);
  await send('stop', { id });
  update(id, 'limited', { passed: 200 });
  assert.deepEqual(s.activity, history);
  assert.equal(s.limited, false);
  await send('delete', { id });
  assert.deepEqual(s.activity, []);
  assert.equal(find(s, id), undefined);
});

test('legacy settings default to direct tabs without copying runtime fields and partial edits respect active searches', async () => {
  const { s, ids, send, update, advance } = await fixture(2);
  assert.equal(s.settings.cap, 20);
  assert.equal(s.settings.packed, false);
  const legacy = { cap:30, enabled:false, spacing:500, globalGap:0 };
  assert.deepEqual(readSettings({ ...legacy, armed:true, travelUntil:123 }), { ...legacy, packed:false });
  s.settings = legacy;
  await send('settings', {cap:100});
  assert.deepEqual(s.settings,{ ...legacy, cap:100, packed:false });
  await send('settings',{packed:false});
  await send('settings',legacy);
  assert.deepEqual(s.settings, { ...legacy, packed:false });
  for (const packed of [1,0,null,'true']) await assert.rejects(send('settings',{packed}));
  await send('startAll');
  assert.equal('frameKey' in s.slots[ids[0]],false);
  await assert.rejects(send('settings',{packed:true,cap:9}),/Stop all/);
  assert.equal(s.settings.cap,30);
  await send('settings',{cap:25});
  assert.equal(s.settings.cap,25);
  update(ids[0],'live');
  await send('stop',{id:ids[0]});
  assert.deepEqual(s.slots,{});
  assert.deepEqual(s.queue,[ids[1]]);
  await assert.rejects(send('settings',{packed:true}),/Stop all/);
  advance(5000);
  await send('tick');
  assert.deepEqual(s.queue,[]);
  await assert.rejects(send('settings',{packed:true}),/Stop all/);
  await send('stopAll');
  await send('settings',{packed:true});
  assert.equal(s.settings.packed,true);
});

test('100 packed searches use independent frame keys, stay live together and launch five seconds apart', async () => {
  const { s, ids, send, opened, closed, adapter, advance, update } = await fixture(100,125);
  const open = adapter.open;
  adapter.open = async p => {
    await open(p);
    return {id:7, groupId:51, frameKey:'frame-' + p.id, control:true};
  };
  await send('settings',{cap:100,packed:true});
  await send('startAll');
  for (const [index,id] of ids.entries()) {
    const slot = s.slots[id];
    assert.equal(slot.tab,7);
    assert.equal(slot.frameKey,'frame-'+id);
    assert.equal(slot.activateBy,adapter.now()+20000);
    if (index) assert.equal(opened[index].start-opened[index-1].start,5125);
    update(id,'live',{passed:index+1});
    advance(4999);
    await send('tick');
    assert.equal(opened.length,index+1);
    advance(1);
    await send('tick');
  }
  assert.equal(Object.keys(s.slots).length,100);
  assert.deepEqual(s.queue,[]);
  assert.deepEqual(opened.map(p=>p.id),ids);
  advance(3600000);
  await send('startAll');
  assert.equal(opened.length,100);
  assert.deepEqual(closed,[]);
  for (const [i,id] of ids.entries()) {
    assert.equal(s.slots[id].status,'live');
    assert.equal(s.slots[id].passed,i+1);
  }
  await send('stop',{id:ids[49]});
  assert.deepEqual(closed,[{id:ids[49],tab:7}]);
  assert.equal(Object.keys(s.slots).length,99);
});

test('arming and rearming clear stale page links without resetting the shared cooldown', async () => {
  const { s, ids, send, update, adapter, advance, closed } = await fixture(2);
  assert.equal(s.armed,false);
  assert.equal(s.armSince,0);
  assert.equal(s.travelUntil,0);
  assert.equal(s.lastTravel,null);
  await send('startAll');
  update(ids[0],'live');
  advance(5000);
  await send('tick');
  update(ids[1],'live');
  const snapshot = structuredClone(s);
  for (const on of [1,null,undefined,'false']) await assert.rejects(send('arm',{on}));
  assert.deepEqual(s,snapshot);
  const until = adapter.now()+12000;
  s.travelUntil=until;
  s.lastTravel={time:adapter.now()};
  for (const on of [true,true,false,false,true]) {
    const previous = s.armSince;
    for (const slot of Object.values(s.slots)) Object.assign(slot,{linkedArm:previous, linkError:'stale'});
    advance(100);
    await send('arm',{on});
    assert.equal(config(s).armed,on);
    assert.equal(config(s).armSince,on?adapter.now():0);
    assert.equal(config(s).travelUntil,until);
    assert.equal(config(s).until,until);
    assert.ok(s.lastTravel);
    for (const slot of Object.values(s.slots)) {
      assert.equal(slot.linkedArm,undefined);
      assert.equal(slot.linkError,undefined);
      assert.equal(slot.status,'live');
    }
  }
  assert.equal(closed.length,0);
  await send('stopAll');
  assert.equal(s.armed,false);
  assert.equal(s.armSince,0);
  assert.equal(s.travelUntil,until);
  assert.equal(closed.length,2);
});

test('shared travel cooldown pauses launches, preserves live pages and obeys longer holds', async () => {
  const {s,ids,send,advance,adapter,opened,closed,update} = await fixture(4);
  await send('startAll');
  update(ids[0],'live');
  const now=adapter.now();
  s.travelUntil=now+12000;
  assert.equal(launchAt(s),now+12000);
  assert.equal(config(s).until,now+12000);
  s.pressureUntil=now+25000;
  assert.equal(config(s).until,now+25000);
  await send('pause',{on:true});
  assert.equal(config(s).until,now+30000);
  await send('pause',{on:false});
  s.pressureUntil=0;
  advance(11999);
  await send('tick');
  assert.equal(opened.length,1);
  assert.equal(s.slots[ids[0]].status,'live');
  assert.deepEqual(s.queue,ids.slice(1));
  advance(1);
  await send('tick');
  assert.equal(opened.length,2);
  s.travelUntil=adapter.now()+1000;
  assert.equal(launchAt(s),adapter.now()+5000);
  s.held=true;
  advance(5000);
  await send('tick');
  assert.equal(gate(s),'hold');
  assert.equal(opened.length,2);
  s.travelUntil=adapter.now()+12000;
  holdRate(s,2000,adapter.now());
  assert.equal(config(s).until,Number.MAX_SAFE_INTEGER);
  advance(2000);
  await send('resume');
  assert.equal(config(s).until,s.travelUntil);
  assert.equal(opened.length,2);
  advance(10000);
  await send('tick');
  assert.equal(opened.length,3);
  assert.deepEqual(closed,[]);
});

test('remembered Arm waits for an explicit start, survives Stop all and clears on Disarm',async()=>{
  const {s,send,advance,ids}=await fixture(3);
  assert.equal(s.armOnStart,false);
  await send('arm',{on:true,remember:true});
  await send('startAll');
  await send('stopAll');
  assert(!s.armed && s.armOnStart);
  advance(60000);
  await send('tick');
  assert(!s.armed);
  await send('start',{id:ids[0]});
  const since=s.armSince;
  assert(s.armed && since>0);
  advance(5000);
  await send('start',{id:ids[1]});
  assert.equal(s.armSince,since);
  await send('arm',{on:false});
  await send('startAll');
  assert(!s.armed && !s.armOnStart);
  await send('arm',{on:true,remember:true});
  await send('stopAll');
  await send('startAll');
  assert(s.armed);
  await send('arm',{on:true,remember:false});
  await send('stopAll');
  await send('startAll');
  assert(!s.armed && !s.armOnStart);
});
