'use strict';
// Offline integration of the actual MV3 worker, link parser, engine and content bridge.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { gzipSync } = require('node:zlib');
const { randomUUID } = require('node:crypto');

const files = name => readFileSync(join(__dirname, '..', name), 'utf8');
const ext = 'abcdefghijklmnopabcdefghijklmnop';
const home = 'chrome-extension://' + ext + '/dashboard.html';
const prefix = 'https://pathofexile2.com/trade/search/poe2/Example/';
const hostUrl = /^https:\/\/pathofexile2\.com\/trade\/search\/poe2\/[^/?#]+\/?#noki-host-([0-9a-f]{32})$/;
const start = 1900000000000;
const settle = () => new Promise(resolve => setImmediate(resolve));
const web = { URL, URLSearchParams, Blob, Response, TextEncoder, TextDecoder, CompressionStream,
  DecompressionStream, btoa, atob, structuredClone, crypto: { randomUUID } };

function event() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    emit(...args) { return listeners.map(fn => fn(...args)); },
  };
}

function storage() {
  const data = {};
  return {
    data, async setAccessLevel() {},
    async get(key) { return { [key]: structuredClone(data[key]) }; },
    async set(values) { Object.assign(data, structuredClone(values)); },
  };
}

function browser({firefox = false, documentIds = true, grouping = true, packed = false} = {}) {
  let now = start, id = 0, groupId = 0, timer = 0, frameId = 0;
  const tabs = new Map(), groups = new Map(), messages = [], removed = [], clients = new Map();
  const timers = new Map(), alarms = new Map(), frames = new Map();
  const addTab = (url, windowId = 7, active = false) => {
    const tab = { id: ++id, windowId, url, active, groupId: -1 };
    tabs.set(tab.id, tab);
    return tab;
  };
  const one = tabId => {
    const t = tabs.get(tabId);
    if (!t) throw Error('Unknown tab');
    return t;
  };
  // Stand in for the isolated top-level host. Each child has its own browser
  // frame ID and document identity even though its sender.tab is the same tab.
  function hostMessage(tabId,msg,options) {
    const tab=one(tabId);
    const hostKey=hostUrl.exec(tab.url)?.[1], key=msg.frameKey;
    if (!hostKey || msg.hostKey!==hostKey || options?.frameId!==0)
      return {ok:false,error:'Wrong host'};
    if (msg.type!=='hostPing' && !/^[a-f0-9]{32}$/.test(key))
      return {ok:false,error:'Invalid frame key'};
    const frame=frames.get(key);
    if (msg.type==='hostAdd') {
      if (!msg.url?.startsWith('https://pathofexile2.com/trade/search/poe2/') || msg.url.endsWith('/live') || !msg.name ||
          (frame && (frame.tab!==tab || frame.url!==msg.url))) return {ok:false,error:'Invalid frame'};
      if (!frame) {
        frameId++;
        frames.set(key,{tab,frameKey:key,frameId,url:msg.url,name:msg.name,
          ...(documentIds ? {documentId:'child-doc-'+frameId} : {docNonce:randomUUID()})});
      }
    }
    if (msg.type==='hostView' && frame?.tab!==tab) return {ok:false,error:'Missing frame'};
    if (msg.type==='hostRemove' && frame?.tab===tab) frames.delete(key);
    return {ok:true,keys:[...frames.values()].filter(f=>f.tab===tab).map(f=>f.frameKey)};
  }
  const chrome = {
    runtime: {
      id: ext, onMessage: event(), onInstalled: event(), onConnect: event(),
      getURL: path => 'chrome-extension://' + ext + '/' + path,
      getManifest: () => JSON.parse(files('manifest.json')),
      async sendMessage() {},
    },
    action: { onClicked: event(), setBadgeText() {}, setBadgeBackgroundColor() {} },
    storage: { local: storage(), session: storage() },
    alarms: {
      onAlarm: event(),
      create(name, cfg) { alarms.set(name, cfg); },
      clear(name) { alarms.delete(name); },
    },
    webRequest: { onHeadersReceived: event() },
    tabs: {
      onActivated: event(), onRemoved: event(), onUpdated: event(),
      async query(filter = {}) {
        return structuredClone([...tabs.values()].filter(t =>
          (filter.windowId == null || filter.windowId === t.windowId) &&
          (filter.groupId == null || filter.groupId === t.groupId) &&
          (!filter.url || [filter.url].flat().some(s => t.url.startsWith(s.replace(/\*$/, ''))))));
      },
      async get(tabId) { return structuredClone(one(tabId)); },
      async create(opts) { return { ...addTab(opts.url, opts.windowId, opts.active !== false) }; },
      async update(tabId, changes) {
        const tab = one(tabId);
        if (changes.active) for (const other of tabs.values()) {
          if (other.windowId === tab.windowId) other.active = false;
        }
        return { ...Object.assign(tab, changes) };
      },
      async remove(tabId) {
        assert(Number.isInteger(tabId), 'must close only a specific managed tab');
        one(tabId);
        removed.push(tabId);
        for (const [key,frame] of frames) if (frame.tab.id===tabId) frames.delete(key);
        tabs.delete(tabId);
        chrome.tabs.onRemoved.emit(tabId);
      },
      async group(opts) {
        const key = opts.groupId ?? ++groupId;
        if (opts.groupId == null) groups.set(key, { id: key, windowId: opts.createProperties.windowId });
        for (const tabId of opts.tabIds) {
          const tab = one(tabId);
          assert.equal(tab.windowId, groups.get(key).windowId);
          tab.groupId = key;
        }
        return key;
      },
      async sendMessage(tabId, msg, options) {
        messages.push({ tabId, options: structuredClone(options), ...structuredClone(msg) });
        if (['hostPing','hostAdd','hostView','hostRemove'].includes(msg.type)) return hostMessage(tabId,msg,options);
        let listener=clients.get(tabId);
        if (packed && ['liveControl','config'].includes(msg.type)) {
          const frame=[...frames.values()].find(f=>f.tab.id===tabId && (documentIds ?
            options?.documentId===f.documentId : options?.frameId===f.frameId && msg.docNonce===f.docNonce));
          listener=frame?.listener;
          if (!listener && msg.type==='liveControl')
            return frame && msg.liveUrl===frame.url+'/live' ? 'clicked' : 'blocked';
        }
        let result;
        const answer = listener?.emit(structuredClone(msg),{id:ext},value=>{result=value;})[0];
        return firefox ? answer : result;
      },
    },
    tabGroups: {
      async get(key) { return { ...groups.get(key) }; },
      async update(key, changes) { return Object.assign(groups.get(key), changes); },
    },
  };
  chrome.storage.local.data.saved={tabModeVersion:1,settings:{enabled:true,cap:20,spacing:3000,globalGap:1500,packed}};
  if (firefox) {
    chrome.runtime.getURL = path => 'moz-extension://6fbd5cb0-f391-4e46-82d2-fa32b449e555/' + path;
    delete chrome.storage.local.setAccessLevel;
    chrome.sidebarAction = { opens: 0, async open() { this.opens++; } };
    if (!grouping) { delete chrome.tabs.group; delete chrome.tabGroups; }
  }
  const context = vm.createContext({
    ...web, ...(firefox ? {browser:chrome} : {chrome}), console: { warn() {} },
    fetch: async url => { assert.equal(url,chrome.runtime.getURL('noki-install.json'));return {json:async()=>({proof:'a'.repeat(64)})}; },
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, ms) { timers.set(++timer, { time: now + ms, fn }); return timer; },
    clearTimeout(key) { timers.delete(key); },
    importScripts(...names) { for (const name of names) vm.runInContext(files(name), context, { filename: name }); },
  });
  if (firefox) {
    // An event page loads the manifest's scripts in sequence, without importScripts.
    delete context.importScripts;
    for (const name of ['links.js','engine.js','backup.js']) vm.runInContext(files(name),context,{filename:name});
  }
  vm.runInContext(files('worker.js'), context, { filename: 'worker.js' });
  chrome.runtime.onInstalled.emit();
  async function advance(ms) {
    now += ms;
    for (const [key, value] of [...timers]) {
      if (value.time <= now && timers.delete(key)) value.fn();
    }
    await settle();
  }
  function request(tab, message, overrides = {}) {
    return new Promise(resolve => {
      const sender = { id: ext, frameId: 0, tab: { ...tab }, url: tab.url,
        ...(documentIds ? {documentId:'doc-' + tab.id} : {}), ...overrides };
      const [async] = chrome.runtime.onMessage.emit(structuredClone(message), sender, res => resolve(structuredClone(res)));
      if (firefox && async) return resolve(async.then(value=>structuredClone(value)));
      if (!async) resolve(undefined);
    });
  }
  async function call(tab, message, overrides) {
    const result = await request(tab, message, overrides);
    assert.equal(result?.ok, true, result?.error || 'missing reply for ' + message.type);
    return result.value;
  }
  const state = async tab => (await call(tab, { type: 'get' })).state;
  const searches = () => [...tabs.values()].filter(t => packed ? hostUrl.test(t.url) : t.groupId !== -1 && t.url.startsWith(prefix));
  const child = (frame,msg,overrides={}) => request(frame.tab,{
    frameKey:frame.frameKey,...(documentIds?{}:{docNonce:frame.docNonce}),...msg
  },{url:frame.url,frameId:frame.frameId,...(documentIds?{documentId:frame.documentId}:{}),...overrides});

  // Exercise the same trusted click handlers and isolated-world event bridge as the browser.
  async function bridge(tab, control = null, frame = null) {
    const window = new EventTarget(), document = new EventTarget(), note = {}, cfgs = [], links=[];
    window.parent=window.top=frame?{location:new URL(tab.url)}:window;
    window.name=frame?'noki-search-'+frame.frameKey:'';
    const button = () => ({ addEventListener(name, fn) { this[name] = fn; } });
    const send = button(), back = button();
    const root = { querySelectorAll: () => [send, back], querySelector: () => note };
    document.createElement = () => ({ style: {}, attachShadow: () => root });
    document.documentElement = { append() {} };
    document.querySelectorAll = selector => control && selector.startsWith('.livesearch-btn')?[control]:[];
    document.defaultView = {getComputedStyle:()=>({})};
    if (control) control.ownerDocument=document;
    window.addEventListener('noktd:config', e => cfgs.push(JSON.parse(e.detail)));
    window.addEventListener('noki:grabber-control', e => links.push(JSON.parse(e.detail)));
    const onMessage = event();
    if (frame) frame.listener=onMessage;
    else clients.set(tab.id, onMessage);
    const runtime = { id: ext, onMessage, getURL: chrome.runtime.getURL, sendMessage(msg) {
      if (!frame) return request(tab,msg);
      if (!documentIds && msg.type==='hello') frame.docNonce=msg.docNonce;
      return request(tab,msg,{url:frame.url,frameId:frame.frameId,...(documentIds?{documentId:frame.documentId}:{})});
    }};
    const client = vm.createContext({
      ...web, CustomEvent, window, document, location: new URL(frame?.url||tab.url), Date: class extends Date {static now(){return now;}},
      [firefox ? 'browser' : 'chrome']: { runtime },
      setInterval() {}, clearInterval() {},
      setTimeout(fn, ms) { timers.set(++timer,{time:now+ms,fn});return timer; },
      clearTimeout(key) { timers.delete(key); },
    });
    for (const name of ['links.js', 'session.js', 'live-control.js', 'bridge.js']) vm.runInContext(files(name), client, { filename: name });
    await settle();
    return {
      send, back, note, cfgs, links, location:client.location,
      async grab(obj) {
        window.dispatchEvent(new CustomEvent('noki:grabber-state', {detail:JSON.stringify(obj)}));
        await settle();
      },
      async report(obj) {
        window.dispatchEvent(new CustomEvent('noktd:feed', { detail: JSON.stringify(obj) }));
        await settle();
      },
    };
  }

  return { chrome, tabs, groups, messages, removed, alarms, addTab, request, call, state, searches, advance, bridge,
    frames,child,now:()=>now };
}

test('only this extension’s top frame can send commands, and page messages cannot act as dashboard', async () => {
  const b = browser(), dash = b.addTab(home), origin = b.addTab(prefix + 'aaa');
  for (const patch of [{ id: 'other-extension' }, { frameId: 2 }, { tab: null },
    { url: 'https://pathofexile2.com.example.org/trade' }, { url: home + '.spoof' }]) {
    assert.equal(await b.request(dash, { type: 'save', url: origin.url }, patch), undefined);
  }
  await b.request(origin, { type: 'save', url: origin.url });
  assert.equal((await b.request(origin, { type: 'send', url: prefix + 'zzz' })).ok, false);
  assert.deepEqual((await b.state(dash)).presets, []);
  assert.equal(b.searches().length, 0);
});

test('bridge saves the real current search only on a trusted click and opens one dashboard in its own window', async () => {
  const b = browser();
  const query = { name: 'Greentusk', type: 'Sanctuary Sword', status: { option: 'available' } };
  const t = b.addTab(prefix + gzipSync(JSON.stringify(query)).toString('base64url'), 42, true);
  b.addTab(home, 88);
  const view = await b.bridge(t);
  assert.equal(view.cfgs.at(-1).managed, false);
  assert.equal(view.send.hidden, false);
  await view.send.click({ isTrusted: false });
  assert.deepEqual(b.chrome.storage.local.data.saved.presets||[], []);
  await view.send.click({ isTrusted: true });
  assert.equal(view.note.textContent, 'Preset saved');
  const [preset] = b.chrome.storage.local.data.saved.presets;
  assert.equal(preset.name, query.name);
  assert.equal(preset.url, t.url);
  assert.equal(preset.liveUrl, t.url + '/live');
  assert.equal(b.searches().length, 0);
  await view.back.click({ isTrusted: true });
  await settle();
  const dash = [...b.tabs.values()].find(t => t.url === home && t.windowId === 42);
  assert(dash);
  b.chrome.action.onClicked.emit(t);
  await settle();
  assert.equal([...b.tabs.values()].filter(t => t.url === home).length, 2);
  assert.equal((await b.state(dash)).presets.length, 1);
  assert(!('slots' in b.chrome.storage.local.data.saved));
});

test('import canonicalizes equivalent tabs, skips non-search pages and refuses a duplicate live search', async () => {
  const b = browser(), dash = b.addTab(home);
  const first = b.addTab(prefix + 'alpha/live');
  b.addTab('https://www.pathofexile.com/trade2/search/poe2/Example/alpha');
  b.addTab(prefix + 'beta');
  b.addTab(prefix + 'H4sIbad');
  b.addTab('https://pathofexile2.com/trade/exchange/poe2/Example/abc');
  b.addTab('https://example.org/');
  const { added, existing } = await b.call(dash, { type: 'import' });
  assert.equal(added, 2);
  assert.equal(existing, 1);
  assert.equal((await b.call(dash, { type: 'import' })).added, 0);
  const id = (await b.state(dash)).presets.find(p => p.liveUrl === first.url).id;
  await b.call(dash, { type: 'start', id });
  const s = await b.state(dash);
  assert.match(s.errors[id], /already open/i);
  assert.equal(b.searches().length, 0);
  assert(b.tabs.has(first.id));
  assert.deepEqual(b.removed, []);
});

async function prepare(b, count = 3) {
  const dash = b.addTab(b.chrome.runtime.getURL('dashboard.html'), 22, true), ids = [];
  for (let i = 1; i <= count; i++) {
    const { id } = await b.call(dash, { type: 'save', url: prefix + 'search' + i });
    ids.push(id);
  }
  await b.call(dash, { type: 'startAll' });
  assert.equal(b.searches().length, 1);
  const [first] = b.searches();
  return { dash, first, ids };
}

test('start waits for authentication, paces launches, reuses one collapsed group, and accepts only current feed reports', async () => {
  const b = browser(), { dash, first, ids } = await prepare(b);
  const view = await b.bridge(first);
  assert.equal(view.cfgs.at(-1).managed, true);
  await b.advance(20_000);
  assert.equal(b.searches().length, 1);
  await b.call(first, { type: 'feed', report: { status: 'live', passed: 70 } }, { documentId: 'stale' });
  assert.equal((await b.state(dash)).slots[ids[0]].passed, 0);
  await view.report({ status: 'live', passed: 5, skipped: 2, lastAt: start + 10000, unexpected: 'private' });
  await b.advance(0);
  const s = await b.state(dash);
  assert.equal(s.auth, 'signedIn');
  assert.equal(s.slots[ids[0]].status, 'live');
  assert.equal(s.slots[ids[0]].passed, 5);
  assert.equal(s.slots[ids[0]].skipped, 2);
  assert.equal(s.activity[0].count, 5);
  assert(!JSON.stringify(s).includes('private'));
  assert.equal(b.searches().length, 2);
  assert.equal(b.alarms.has('trade-start'), true);
  const second=await b.bridge(b.searches()[1]);
  await second.report({status:'live'});
  await b.advance(4999);
  assert.equal(b.searches().length, 2);
  await b.advance(1);
  assert.equal(b.searches().length, 3);
  assert.equal(b.groups.size, 1);
  const [group] = b.groups.values();
  assert.equal(group.collapsed, true);
  for (const tab of b.searches()) {
    assert.equal(tab.windowId, dash.windowId);
    assert.equal(tab.groupId, group.id);
    assert.equal(tab.active, false);
  }
});

test('HTTP 429 freezes managed tabs and queued launches until Retry-After and explicit resume', async () => {
  const b = browser(), { dash, first } = await prepare(b, 2);
  const view = await b.bridge(first);
  await view.report({ status: 'live', passed: 1, lastAt: start });
  b.chrome.webRequest.onHeadersReceived.emit({ tabId: first.id, statusCode: 429,
    responseHeaders: [{ name: 'Retry-After', value: '37' }] });
  const s = await b.state(dash);
  assert.equal(s.limited, true);
  assert.equal(s.retryAt, start + 37000);
  assert.equal(view.cfgs.at(-1).until, Number.MAX_SAFE_INTEGER);
  assert.equal(b.chrome.storage.local.data.saved.limited, true);
  assert.equal((await b.request(dash, { type: 'resume' })).ok, false);
  await b.advance(37001);
  b.chrome.alarms.onAlarm.emit({ name: 'trade-start' });
  assert.equal((await b.state(dash)).queue.length, 1);
  assert.equal(b.searches().length, 1);
  await b.call(dash, { type: 'resume' });
  assert.equal(b.searches().length, 2);
  assert.equal(view.cfgs.at(-1).until, 0);
});

test('a managed live-feed limit pauses the queue and replaces only the latched page on resume', async () => {
  const b = browser(), { dash, first } = await prepare(b, 1);
  const ordinary = b.addTab(prefix + 'other/live');
  const view = await b.bridge(first);
  await view.report({ status: 'limited', reason: '1013', skipped: 2 });
  const s = await b.state(dash);
  assert.equal(s.limited, true);
  assert(s.retryAt > start);
  await b.advance(s.retryAt - start + 1);
  assert.deepEqual(b.removed, []);
  await b.call(dash, { type: 'resume' });
  assert.deepEqual(b.removed, [first.id]);
  assert(b.tabs.has(ordinary.id));
  assert.equal(b.searches().length, 1);
  assert.equal(b.searches()[0].url, first.url);
  assert.notEqual(b.searches()[0].id, first.id);
});

test('HTTP 401 affects the managed search only and signing back in leaves launches on hold', async () => {
  const b = browser(), { dash, first, ids } = await prepare(b, 2);
  const ordinary = b.addTab(prefix + 'other');
  b.chrome.webRequest.onHeadersReceived.emit({ tabId: ordinary.id, statusCode: 401 });
  assert.equal((await b.state(dash)).auth, 'unknown');
  b.chrome.webRequest.onHeadersReceived.emit({ tabId: first.id, statusCode: 401 });
  assert.equal((await b.state(dash)).slots[ids[0]].status, 'signedOut');
  await b.call(ordinary, { type: 'session', auth: 'signedIn' });
  await b.advance(30000);
  const s = await b.state(dash);
  assert.equal(s.auth, 'signedIn');
  assert.equal(s.held, true);
  assert.equal(b.searches().length, 1);
  assert.equal(s.queue.length, 1);
});

test('stop only closes still-owned search tabs, never ordinary, unrelated or repurposed tabs', async () => {
  const b = browser(), { dash, first } = await prepare(b, 3);
  const view = await b.bridge(first);
  await view.report({ status: 'live' });
  await b.advance(5000);
  const second=await b.bridge(b.searches()[1]);
  await second.report({status:'live'});
  await b.advance(5000);
  const [, reused, navigated] = b.searches();
  const unrelated = b.addTab('https://example.org/notes');
  unrelated.groupId = first.groupId;
  const ordinary = b.addTab(prefix + 'search1');
  reused.url = 'https://example.org/mail';
  navigated.url = prefix + 'different';
  b.chrome.tabs.onUpdated.emit(navigated.id, { url: navigated.url }, navigated);
  await b.call(dash, { type: 'stopAll' });
  assert.deepEqual(b.removed, [first.id]);
  for (const t of [dash, unrelated, ordinary, reused, navigated]) assert(b.tabs.has(t.id));
  assert.deepEqual((await b.state(dash)).slots, {});
});
test('all twenty managed slots honor the cap, even with outside live Trade pages', async () => {
  const b = browser(), dash=b.addTab(home,22,true);
  const outside=b.addTab(prefix+'outside/live',22,false);
  for (let i=0;i<30;i++) await b.call(dash,{type:'save',url:prefix+'preset'+i});
  await b.call(dash,{type:'startAll'});
  const first=await b.bridge(b.searches()[0]);
  await first.report({status:'live'});
  for (let i=0;i<25;i++) {
    await b.advance(5000);
    const view=await b.bridge(b.searches().at(-1));
    await view.report({status:'live'});
  }
  let s=await b.state(dash);
  assert.equal(b.searches().length,19);
  assert.equal(s.external,1);
  assert.equal(s.queue.length,11);
  await b.chrome.tabs.remove(outside.id);
  await b.state(dash);
  await b.advance(5000);
  s=await b.state(dash);
  assert.equal(s.external,0);
  assert.equal(b.searches().length,20);
  assert.equal(s.queue.length,10);
  await b.call(dash,{type:'stopAll'});
  assert.equal(b.searches().length,0);
});
test('a redirect to the official login page preserves the queued search and leaves the login tab alone',async()=>{
  const b=browser(),{dash,first,ids}=await prepare(b,2);
  first.url='https://pathofexile2.com/login';
  b.chrome.tabs.onUpdated.emit(first.id,{url:first.url},first);
  const s=await b.state(dash);
  assert.equal(s.auth,'signedOut');
  assert.deepEqual(s.queue,ids);
  assert.deepEqual(s.slots,{});
  await b.call(dash,{type:'stopAll'});
  assert.ok(b.tabs.has(first.id));
});
test('Trade pressure uses the longest matching header period and recovers at the deadline',async()=>{
  const b=browser(),{dash,first}=await prepare(b,3);
  const view=await b.bridge(first);
  await view.report({status:'live'});
  const headers = [
    {name:'X-Rate-Limit-Rules',value:'ip, ACCOUNT'},
    {name:'X-Rate-Limit-IP',value:'10:5:10,60:30:60'},
    {name:'X-Rate-Limit-IP-State',value:'48:30:0,8:5:0'},
    {name:'X-Rate-Limit-Account',value:'20:120:60'},
    {name:'X-Rate-Limit-Account-State',value:'15:120:0,broken'}
  ];
  b.chrome.webRequest.onHeadersReceived.emit({tabId:first.id,statusCode:200,responseHeaders:headers});
  const state=await b.state(dash);
  assert.equal(state.pressureUntil,start+30000);
  assert.equal(state.nextAt,start+30000);
  assert.equal(view.cfgs.at(-1).until,start+30000);
  assert.equal(state.limited,false);
  await b.advance(29999);
  assert.equal(b.searches().length,1);
  await b.advance(1);
  assert.equal(b.searches().length,2);
  b.chrome.webRequest.onHeadersReceived.emit({tabId:first.id,statusCode:200,responseHeaders:[
    ...headers,{name:'X-Rate-Limit-Account-State',value:'21:120:57'}]});
  const held=await b.state(dash);
  assert.equal(held.limited,true);
  assert.equal(held.retryAt,start+87000);
});
test('slow control readiness delays the next start and a managed page is asked only once per targeted state',async()=>{
  const b=browser(),{dash,first,ids}=await prepare(b,2);
  await b.call(first,{type:'hello'});
  await b.call(first,{type:'session',auth:'signedIn'});
  const controls=[];
  b.chrome.tabs.sendMessage=async (tabId,msg,opts)=>{
    if(msg.type==='liveControl'){
      controls.push([tabId,msg.target,opts.documentId]);
      return 'clicked';
    }
  };
  await b.advance(8100);
  assert.equal(b.searches().length,1);
  await b.call(first,{type:'controlReady'},{documentId:'wrong-document'});
  assert.deepEqual(controls,[]);
  await b.call(first,{type:'controlReady'});
  await b.call(first,{type:'controlReady'});
  assert.deepEqual(controls,[[first.id,true,'doc-'+first.id]]);
  assert.equal((await b.state(dash)).slots[ids[0]].status,'connecting');
  await b.advance(4999);
  assert.equal(b.searches().length,1);
  await b.advance(1);
  assert.equal(b.searches().length,2);
  await b.call(dash,{type:'stop',id:ids[0]});
  assert.deepEqual(controls.at(-1),[first.id,false,'doc-'+first.id]);
  assert.equal(controls.length,2);
});
test('refuses late, already active, signed-out, limited and navigated-away activation requests',async()=>{
  for (const reason of ['late','live','out','limit','away']){
    const b=browser(),{dash,first}=await prepare(b,1);
    const v=await b.bridge(first);
    if(reason==='late') await b.advance(20001);
    if(reason==='live') await v.report({status:'live'});
    if(reason==='out') await b.call(first,{type:'session',auth:'signedOut'});
    if(reason==='limit') await v.report({status:'limited'});
    if(reason==='away') first.url=prefix+'other';
    await b.call(first,{type:'controlReady'});
    await b.state(dash);
    assert.equal(b.messages.filter(m=>m.type==='liveControl').length,0,reason);
  }
});
test('a rendered Trade control receives exactly one Activate and one Stop through the isolated bridge',async()=>{
  const b=browser(),{dash,first}=await prepare(b,1);
  const clicks=[];
  const button={
    innerText:'Activate Live Search',isConnected:true,
    matches:()=>true,closest:()=>null,querySelector:()=>null,
    getClientRects:()=>[{width:156,height:25}],getAttribute:()=>null,
    click(){
      clicks.push(this.innerText);
      this.innerText='Stop Live Search';
    }
  };
  const page=await b.bridge(first,button);
  await b.advance(260);
  await b.state(dash);
  assert.deepEqual(clicks,['Activate Live Search']);
  await page.report({status:'live'});
  await b.call(first,{type:'controlReady'});
  await b.advance(20000);
  assert.deepEqual(clicks,['Activate Live Search']);
  await b.call(dash,{type:'stopAll'});
  assert.deepEqual(clicks,['Activate Live Search','Stop Live Search']);
  assert.equal(b.searches().length,0);
});
test('only a matching local desktop document and the current host proof grant a connector session',async()=>{
  const b=browser(), page=b.addTab('http://127.0.0.1:47853/',22,true);
  function connect(url=page.url){
    const answers=[];
    const port={name:'noki-local',sender:{tab:page,documentId:'doc',url,frameId:0,id:ext},
      onMessage:event(),onDisconnect:event(),postMessage:msg=>answers.push(msg),
      disconnect(){this.closed=true;this.onDisconnect.emit();}};
    b.chrome.runtime.onConnect.emit(port);
    return {answers,port,send:async msg=>{await Promise.all(port.onMessage.emit(msg));await settle();}};
  }
  const wrong=connect('http://127.0.0.1:47854/');
  assert(wrong.port.closed);
  const rejected=connect();
  await rejected.send({type:'hello',proof:'b'.repeat(64)});
  assert(rejected.port.closed);
  const accepted=connect();
  await accepted.send({id:1,cmd:{type:'get'}});
  assert.equal(accepted.answers.length,0);
  await accepted.send({type:'hello',proof:'a'.repeat(64)});
  assert.equal(accepted.answers[0].type,'ready');
  await accepted.send({id:2,cmd:{type:'save',url:prefix+'fromDesktop'}});
  const shot=accepted.answers.find(r=>r.type==='snapshot');
  assert.equal(shot.state.presets.length,1);
  await accepted.send({id:3,cmd:{type:'startAll'}});
  assert.equal(b.searches().length,1);
  page.url='https://example.org/';
  await accepted.send({id:4,cmd:{type:'stopAll'}});
  assert.match(accepted.answers.at(-1).error,/Reconnect/);
  assert.equal(b.searches().length,1);
});

function liveButton() {
  return {
    innerText:'Activate Live Search', clicks:0, isConnected:true,
    matches:()=>true, closest:()=>null, querySelector:()=>null,
    getClientRects:()=>[{width:120,height:35}], getAttribute:()=>null,
    click() {this.clicks++; this.innerText = this.clicks % 2 ? 'Stop Live Search' : 'Activate Live Search';},
  };
}

test('Firefox event page uses native promises, sidebar, groups, document IDs and rate headers', async () => {
  const b = browser({firefox:true});
  const {dash,first,ids} = await prepare(b,2);
  assert.match(dash.url,/^moz-extension:/);
  await Promise.all(b.chrome.action.onClicked.emit(dash));
  assert.equal(b.chrome.sidebarAction.opens,1);
  const panel = {url:dash.url+'?panel=1'};
  const state = await b.call(panel,{type:'get',panelWindow:22},{tab:undefined,frameId:undefined});
  assert.equal(state.state.presets.length,2);
  assert.equal(await b.request(panel,{type:'get'},{tab:undefined}),undefined);
  const button = liveButton();
  const page = await b.bridge(first,button);
  await b.advance(260);
  assert.equal((await b.state(dash)).slots[ids[0]].status,'connecting');
  assert.equal(button.clicks,1);
  const control = b.messages.find(m=>m.type==='liveControl');
  assert.deepEqual(control.options,{documentId:'doc-'+first.id});
  assert.equal(control.docNonce,undefined);
  await page.report({status:'live',passed:2});
  b.chrome.webRequest.onHeadersReceived.emit({
    tabId:first.id,statusCode:429,responseHeaders:[{name:'retry-after',value:'25'}],
  });
  const held = await b.state(dash);
  assert.equal(held.limited,true);
  assert.equal(held.retryAt,start+260+25000);
  assert.equal(held.slots[ids[0]].passed,2);
  await b.advance(26000);
  assert.equal(b.searches().length,1);
  assert.equal(b.groups.get(first.groupId).collapsed,true);
  await b.call(dash,{type:'stopAll'});
  assert.equal(button.clicks,2);
});

test('Firefox missing documentId uses a private top-frame nonce for readiness, controls and feed', async () => {
  const b = browser({firefox:true,documentIds:false});
  const {dash,first,ids} = await prepare(b,1);
  assert.equal((await b.call(first,{type:'hello'})).managed,false);
  const button = liveButton();
  const view = await b.bridge(first,button);
  const nonce = randomUUID();
  for (const docNonce of [undefined,nonce]) {
    await b.call(first,{type:'controlReady',docNonce});
    await b.call(first,{type:'feed',report:{status:'live',passed:42},docNonce});
    await b.call(first,{type:'session',auth:'signedOut',docNonce});
  }
  assert.equal((await b.state(dash)).slots[ids[0]].passed,0);
  assert.equal(button.clicks,0);
  await b.advance(260);
  const control = b.messages.find(m=>m.type==='liveControl');
  assert.equal(button.clicks,1);
  assert.deepEqual(control.options,{frameId:0});
  assert.match(control.docNonce,/^[a-f0-9-]{36}$/);
  assert.notEqual(control.docNonce,nonce);
  assert(!JSON.stringify(view.cfgs).includes(control.docNonce));
  assert(!JSON.stringify(await b.state(dash)).includes(control.docNonce));
  await b.chrome.tabs.sendMessage(first.id,{...control,target:false,docNonce:undefined},{frameId:0});
  await b.chrome.tabs.sendMessage(first.id,{...control,target:false,docNonce:nonce},{frameId:0});
  assert.equal(button.clicks,1);
  await view.report({status:'live',passed:3});
  assert.equal((await b.state(dash)).slots[ids[0]].passed,3);
  await b.call(dash,{type:'stopAll'});
  assert.equal(button.clicks,2);
  assert.equal(b.messages.at(-1).docNonce,control.docNonce);
});

test('Firefox document replacement cannot reuse a pending authorization or stale feed', async () => {
  const b = browser({firefox:true,documentIds:false});
  const {dash,first,ids} = await prepare(b,1);
  const old = liveButton(), replacement = liveButton();
  const oldPage = await b.bridge(first,old);
  const newPage = await b.bridge(first,replacement);
  await b.advance(350);
  await oldPage.report({status:'live',passed:99});
  assert.equal((await b.state(dash)).slots[ids[0]].passed,0);
  assert.equal(old.clicks + replacement.clicks,0);
  await newPage.report({status:'live',passed:2});
  assert.equal((await b.state(dash)).slots[ids[0]].passed,2);
});

test('Firefox without group APIs still opens ordinary managed tabs in the dashboard window', async () => {
  const b = browser({firefox:true,grouping:false});
  const url = b.chrome.runtime.getURL('dashboard.html');
  const panel = {url:url+'?panel=1'};
  const call = command => b.call(panel,{...command,panelWindow:93},{tab:undefined,frameId:undefined});
  const {id} = await call({type:'save',url:prefix+'ungrouped'});
  await call({type:'start',id});
  const {state} = await call({type:'get'});
  assert.equal(state.group,null);
  const t = b.tabs.get(state.slots[id].tab);
  assert.equal(t.windowId,93);
  assert.equal(t.active,false);
  await call({type:'stopAll'});
  assert.deepEqual(b.removed,[t.id]);
});

test('packaged Firefox authenticates only through its native host and fails closed', async () => {
  const b=browser({firefox:true});
  const runtime=b.chrome.runtime;
  const manifest=runtime.getManifest();
  runtime.getManifest=()=>({...manifest,permissions:[...manifest.permissions,'nativeMessaging']});
  const tab=b.addTab('http://127.0.0.1:47853/',22,true);
  let calls=0,allow=false;
  runtime.sendNativeMessage=async(name,payload)=>{
    assert.equal(name,'com.pynoki.noki_trader');
    assert.equal(JSON.stringify(payload),JSON.stringify({proof:'a'.repeat(64)}));
    calls++;
    return {verified:allow};
  };
  async function hello(proof) {
    const port={name:'noki-local',sender:{tab,documentId:'doc',url:tab.url,frameId:0,id:ext},
      onMessage:event(),onDisconnect:event(),postMessage(msg){this.answer=msg;},
      disconnect(){this.closed=true;this.onDisconnect.emit();}};
    runtime.onConnect.emit(port);
    await Promise.all(port.onMessage.emit({type:'hello',proof}));
    return port;
  }
  assert.ok((await hello('bad')).closed);
  assert.equal(calls,0);
  assert.ok((await hello('a'.repeat(64))).closed);
  allow=true;
  const granted=await hello('a'.repeat(64));
  assert.equal(granted.answer.type,'ready');
  assert.equal(granted.answer.persistent,true);
  assert.equal(calls,2);
  runtime.sendNativeMessage=async()=>{throw Error('Host not registered');};
  assert.ok((await hello('a'.repeat(64))).closed);
});

test('Firefox localhost connector authenticates with the proof, binds dock to its document and handles disconnects', async () => {
  const b = browser({firefox:true,documentIds:false});
  const tab = b.addTab('http://127.0.0.1:47853/',22,true);
  const window = new EventTarget(), answers = [], handshakes = [], retries = [];
  window.addEventListener('noki:answer',e=>answers.push(JSON.parse(e.detail)));
  const send = msg=>window.dispatchEvent(new CustomEvent('noki:request',{detail:JSON.stringify(msg)}));
  let port;
  const runtime = {
    id:ext, getURL:b.chrome.runtime.getURL, getManifest:b.chrome.runtime.getManifest,
    sendMessage:msg=>b.request(tab,msg),
    connect({name}) {
      const channel = {onMessage:event(),onDisconnect:event(),
        postMessage(msg){handshakes.push(msg);port.onMessage.emit(msg);}};
      port={name,sender:{tab,url:tab.url,frameId:0,id:ext},onMessage:event(),onDisconnect:event(),
        postMessage:msg=>channel.onMessage.emit(msg),
        disconnect(){this.onDisconnect.emit();channel.onDisconnect.emit();}};
      b.chrome.runtime.onConnect.emit(port);
      return channel;
    }
  };
  const client = vm.createContext({
    ...web, window, top:window, CustomEvent, browser:{runtime}, location:new URL(tab.url),
    setTimeout:fn=>retries.push(fn),
    fetch:async (url,opts)=>{
      assert.equal(url,tab.url+'api/proof');
      assert.equal(opts.credentials,'omit');
      assert.equal(opts.redirect,'error');
      return {ok:true,json:async()=>({proof:'a'.repeat(64)})};
    }
  });
  vm.runInContext(files('localhost-bridge.js'),client);
  send({type:'connect'});
  await settle();
  assert.equal(answers[0].type,'ready');
  assert.equal(handshakes.length,1);
  assert.equal(await b.request(tab,{type:'openDock',docNonce:randomUUID()}),undefined);
  assert.equal(b.chrome.sidebarAction.opens,0);
  send({id:1,cmd:{type:'dock'}});
  await settle();
  assert.equal(b.chrome.sidebarAction.opens,1);
  assert.deepEqual(answers.at(-1),{id:1});
  b.chrome.sidebarAction.open=()=>{throw Error('User gesture required');};
  send({id:3,cmd:{type:'dock'}});
  await settle();
  assert.match(answers.at(-1).error,/Firefox toolbar/);
  send({id:2,cmd:{type:'get'}});
  await settle();
  assert.deepEqual(answers.at(-1).value.state.presets,[]);
  assert(!JSON.stringify(answers).includes(handshakes[0].docNonce));
  port.disconnect();
  assert.equal(answers.at(-1).type,'disconnected');
  assert.equal(retries.length,1);
  assert.equal(await b.request(tab,{type:'openDock',docNonce:handshakes[0].docNonce}),undefined);
});

const grabber = until => ({type:'grabber',allowed:true,armed:true,auto:true,interval:12,until,limited:false});

for(const firefox of [false,true]){
  test((firefox?'Firefox':'Chrome')+' forwards Grabber permission changes without restarting Live Search',async()=>{
    const b=browser({firefox,documentIds:!firefox});
    b.chrome.storage.local.data.saved.armOnStart=true;
    const {dash,first,ids:[id]}=await prepare(b,1);
    const button=liveButton(),page=await b.bridge(first,button);
    await b.advance(260);
    await page.report({status:'live'});
    const key=page.links.at(-1).key;
    for(const [quickToggle,allowed] of [[undefined,false],[true,false],[true,true],[true,false]]){
      await page.grab({...grabber(0),key,quickToggle,allowed,armed:allowed});
      const slot=(await b.state(dash)).slots[id];
      assert.equal(slot.quickToggle,!!quickToggle);
      assert.equal(slot.allowed,allowed);
      assert.equal(slot.linkedArm,allowed);
      assert.equal(slot.status,'live');
    }
    await b.call(dash,{type:'arm',on:false});
    assert.equal((await b.state(dash)).slots[id].status,'live');
    assert.equal(button.clicks,1);
    assert.deepEqual(b.removed,[]);
  });
}

async function connectChild(b,frame,passed=1) {
  const hello=await b.child(frame,{type:'hello'});
  assert.equal(hello?.value?.managed,true);
  await b.child(frame,{type:'controlReady'});
  await b.child(frame,{type:'feed',report:{status:'live',passed}});
}

for (const [label,opts] of [
  ['Chrome',{}], ['Firefox',{firefox:true}], ['Firefox with fallback nonce',{firefox:true,documentIds:false}],
]) {
  test(label+' keeps packed searches independently addressable in one same-origin host',async()=>{
    const b=browser({...opts,packed:true}), {dash,first,ids}=await prepare(b,2);
    assert.match(first.url,hostUrl);
    assert.equal(first.windowId,dash.windowId);
    assert.equal(first.active,false);
    assert.equal(b.frames.size,1);
    const [a]=b.frames.values();
    assert.equal(a.url,prefix+'search1');
    await connectChild(b,a,3);
    await b.advance(4999);
    assert.equal(b.frames.size,1);
    await b.advance(1);
    assert.equal(b.frames.size,2);
    const [,c]=b.frames.values();
    assert.equal(c.url,prefix+'search2');
    assert.notEqual(c.frameKey,a.frameKey);
    assert.equal(c.tab,first);
    await connectChild(b,c,8);
    const s=await b.state(dash);
    assert.equal(s.external,0);
    assert.equal(s.slots[ids[0]].passed,3);
    assert.equal(s.slots[ids[1]].passed,8);
    assert.equal(s.slots[ids[0]].status,'live');
    assert.equal(s.slots[ids[1]].status,'live');
    assert(!JSON.stringify(s).includes(a.frameKey));
    assert(!JSON.stringify(s).includes(c.frameKey));
    assert(!('hub' in s));
    assert.equal(b.searches().length,1);
    assert.equal(b.tabs.size,2);
    assert.equal(b.messages.filter(m=>m.type==='hostAdd').length,2);
    const checkTarget=(msg,frame)=>{
      assert.equal(msg.tabId,first.id);
      if (opts.documentIds===false) {
        assert.equal(msg.options.frameId,frame.frameId);
        assert.equal(msg.docNonce,frame.docNonce);
        assert(!JSON.stringify(s).includes(frame.docNonce));
      } else assert.equal(msg.options.documentId,frame.documentId);
    };
    const controls=b.messages.filter(m=>m.type==='liveControl' && m.target);
    assert.equal(controls.length,2);
    checkTarget(controls[0],a);
    checkTarget(controls[1],c);
    await b.call(dash,{type:'arm',on:true});
    const armed=b.messages.filter(m=>m.type==='config' && m.cfg.armed);
    assert.equal(armed.length,2);
    checkTarget(armed[0],a);
    checkTarget(armed[1],c);
    await b.call(dash,{type:'view',id:ids[1]});
    assert.equal(b.messages.findLast(m=>m.type==='hostView').frameKey,c.frameKey);
    assert.equal(first.active,true);
    await b.call(dash,{type:'stop',id:ids[0]});
    assert.deepEqual(b.removed,[]);
    assert.equal(b.messages.findLast(m=>m.type==='hostRemove').frameKey,a.frameKey);
    assert.deepEqual([...b.frames.keys()],[c.frameKey]);
    await b.child(a,{type:'feed',report:{status:'limited',passed:104}});
    await b.child(c,{type:'feed',report:{status:'live',passed:9}});
    const remaining=await b.state(dash);
    assert.equal(remaining.limited,false);
    assert.deepEqual(Object.keys(remaining.slots),[ids[1]]);
    assert.equal(remaining.slots[ids[1]].passed,9);
    await b.call(dash,{type:'stopAll'});
    assert.deepEqual(b.removed,[first.id]);
    assert.equal(b.frames.size,0);
    assert.equal((await b.state(dash)).armed,false);
    assert(!b.chrome.storage.session.data.runtime.hub);
  });
}

test('only a matching packed document, frame, key, route and host may report or activate',async()=>{
  const b=browser({packed:true}), {dash,first,ids}=await prepare(b,2);
  const [a]=b.frames.values();
  const imposter=b.addTab(first.url);
  for (const [msg,overrides] of [
    [{frameKey:'f'.repeat(32)},{}], [{frameKey:undefined},{}], [{},{frameId:0}],
    [{},{url:prefix+'other'}], [{},{url:'https://example.org/'}], [{},{tab:imposter}],
  ]) {
    const hello=await b.child(a,{type:'hello',...msg},overrides);
    assert.notEqual(hello?.value?.managed,true);
  }
  const hello=await b.child(a,{type:'hello'});
  assert.equal(hello?.value?.managed,true);
  for (const [msg,overrides] of [
    [{frameKey:'e'.repeat(32)},{}],[{frameKey:undefined},{}],[{},{documentId:'stale'}],
    [{},{frameId:a.frameId+9}],[{},{url:prefix+'other'}],[{},{url:'https://example.org/'}],
    [{},{tab:imposter}],[{},{frameId:0}],
  ]) {
    await b.child(a,{type:'controlReady',...msg},overrides);
    await b.child(a,{type:'feed',report:{status:'limited',passed:81},...msg},overrides);
    await b.child(a,{type:'session',auth:'signedOut',...msg},overrides);
  }
  const before=await b.state(dash);
  assert.equal(before.slots[ids[0]].passed,0);
  assert.equal(before.auth,'unknown');
  assert.equal(before.limited,false);
  assert.equal(b.messages.filter(m=>m.type==='liveControl').length,0);
  await connectChild(b,a,4);
  await b.advance(5000);
  const [,c]=b.frames.values();
  await connectChild(b,c,6);
  await b.child(a,{type:'feed',frameKey:c.frameKey,report:{status:'live',passed:100}});
  await b.child(c,{type:'feed',frameKey:a.frameKey,report:{status:'live',passed:100}});
  const after=await b.state(dash);
  assert.equal(after.slots[ids[0]].passed,4);
  assert.equal(after.slots[ids[1]].passed,6);
  await b.call(dash,{type:'stopAll'});
  assert.deepEqual(b.removed,[first.id]);
  assert(b.tabs.has(imposter.id));
});

test('armed packed pages share a travel deadline without dropping live searches or admitting stale links',async()=>{
  const b=browser({packed:true}), {dash,ids}=await prepare(b,3);
  const [a]=b.frames.values();
  await connectChild(b,a);
  await b.child(a,grabber(0));
  assert(!(await b.state(dash)).slots[ids[0]].linkedArm);
  await b.advance(5000);
  const [,c]=b.frames.values();
  await b.call(dash,{type:'arm',on:true});
  await b.child(c,{type:'hello'});
  await b.child(c,grabber(0));
  assert(!(await b.state(dash)).slots[ids[1]].linkedArm);
  await connectChild(b,c);
  const until=b.now()+12000;
  await b.child(a,grabber(until),{documentId:'stale'});
  await b.child(c,{...grabber(until),frameKey:a.frameKey});
  await b.child(c,grabber(until),{frameId:0});
  const before=await b.state(dash);
  assert.equal(before.travelUntil,0);
  assert(!before.slots[ids[0]].linkedArm);
  await b.child(a,grabber(until));
  await b.child(c,grabber(0));
  const s=await b.state(dash);
  assert.equal(s.armed,true);
  assert.equal(s.travelUntil,until);
  for (const [i,frame] of [a,c].entries()) {
    assert.equal(s.slots[ids[i]].linkedArm,true);
    const cfg=b.messages.findLast(m=>m.type==='config' && m.options.documentId===frame.documentId).cfg;
    assert.equal(cfg.armed,true);
    assert.equal(cfg.travelUntil,until);
    assert.equal(cfg.until,until);
  }
  await b.call(dash,{type:'arm',on:false});
  const off=await b.state(dash);
  assert.equal(off.travelUntil,until);
  assert.equal(off.armed,false);
  assert(Object.values(off.slots).every(slot=>!slot.linkedArm && !slot.linkError));
  assert(!('armed' in b.chrome.storage.local.data.saved));
  assert(!('travelUntil' in b.chrome.storage.local.data.saved));
  await b.advance(11999);
  assert.equal(b.frames.size,2);
  const waiting=await b.state(dash);
  assert.deepEqual(waiting.queue,[ids[2]]);
  assert(Object.values(waiting.slots).every(slot=>slot.status==='live'));
  await b.advance(1);
  assert.equal(b.frames.size,3);
  assert.deepEqual(b.removed,[]);
  assert.equal(b.messages.filter(m=>m.type==='hostRemove').length,0);
});

test('a closed or externally navigated hub releases all child slots and no unrelated tab',async()=>{
  for (const cause of ['closed','navigation']) {
    const b=browser({packed:true}), {dash,first}=await prepare(b,2);
    await connectChild(b,[...b.frames.values()][0]);
    await b.advance(5000);
    await connectChild(b,[...b.frames.values()][1]);
    const ordinary=b.addTab(prefix+'ordinary/live');
    if (cause==='closed') await b.chrome.tabs.remove(first.id);
    else {
      first.url='https://example.org/reused';
      b.chrome.tabs.onUpdated.emit(first.id,{url:first.url},first);
    }
    const s=await b.state(dash);
    assert.deepEqual(s.slots,{});
    assert.equal(s.external,1);
    await b.call(dash,{type:'stopAll'});
    assert.deepEqual(b.removed,cause==='closed'?[first.id]:[]);
    assert.equal(b.messages.filter(m=>m.type==='hostRemove').length,0);
    assert(b.tabs.has(ordinary.id));
  }
});

test('real packed bridges pass the armed lease only to live frames and defer a pending control during travel',async()=>{
  const b=browser({packed:true,firefox:true,documentIds:false});
  const {first,dash,ids}=await prepare(b,2);
  const [a]=b.frames.values();
  const wrongParent=await b.bridge({url:'https://example.org/'},null,{...a});
  assert.deepEqual(wrongParent.cfgs,[]);
  const primary=liveButton(), secondary=liveButton();
  const view=await b.bridge(first,primary,a);
  await b.advance(260);
  assert.equal(primary.clicks,1);
  await view.report({status:'live'});
  await b.call(dash,{type:'arm',on:true});
  const lease=view.links.at(-1);
  assert.equal(lease.armed,true);
  assert.equal(lease.key,a.frameKey);
  assert(lease.lease>b.now());
  assert(b.alarms.has('noki-lease'));
  await b.advance(5000);
  const [,c]=b.frames.values();
  const next=await b.bridge(first,secondary,c);
  assert.equal(next.links.at(-1).armed,false);
  const until=b.now()+12000;
  await view.grab({...grabber(until),key:c.frameKey});
  await view.grab({...grabber(until),key:a.frameKey,padding:'x'.repeat(512)});
  assert.equal((await b.state(dash)).travelUntil,0);
  await view.grab({...grabber(until),key:a.frameKey});
  const state=await b.state(dash);
  assert.equal(state.travelUntil,until);
  assert.equal(state.slots[ids[0]].linkedArm,true);
  assert.equal(next.links.at(-1).until,until);
  assert.equal(next.links.at(-1).armed,false);
  await b.advance(260);
  await b.advance(11739);
  assert.equal(secondary.clicks,0);
  await b.advance(1);
  assert.equal(secondary.clicks,1);
  await next.report({status:'live'});
  assert.equal(next.links.at(-1).armed,true);
  b.chrome.alarms.onAlarm.emit({name:'noki-lease'});
  await settle();
  assert(view.links.at(-1).lease>lease.lease);
  await b.call(dash,{type:'stopAll'});
  assert.equal(view.links.at(-1).armed,false);
  assert.equal(next.links.at(-1).armed,false);
  assert.equal(primary.clicks,2);
  assert.equal(secondary.clicks,2);
  assert(!b.alarms.has('noki-lease'));
});

test('a packed HTTP 401 identifies the correct child and disables travel across the host',async()=>{
  const b=browser({packed:true}), {first,dash,ids}=await prepare(b,2);
  const [a]=b.frames.values();
  await connectChild(b,a);
  await b.advance(5000);
  const [,c]=b.frames.values();
  await connectChild(b,c);
  await b.call(dash,{type:'arm',on:true});
  b.chrome.webRequest.onHeadersReceived.emit({
    tabId:first.id,frameId:c.frameId,documentId:c.documentId,statusCode:401,
  });
  const state=await b.state(dash);
  assert.equal(state.auth,'signedOut');
  assert.equal(state.slots[ids[0]].status,'live');
  assert.equal(state.slots[ids[1]].status,'signedOut');
  for(const frame of [a,c]) {
    const cfg=b.messages.findLast(m=>m.type==='config' && m.options.documentId===frame.documentId).cfg;
    assert.equal(cfg.armed,false);
    assert.equal(cfg.until,Number.MAX_SAFE_INTEGER);
  }
  assert.deepEqual(b.removed,[]);
});

test('reloading a populated host clears its frames, disarms and holds the remaining queue',async()=>{
  const b=browser({packed:true}), {first,dash,ids}=await prepare(b,3);
  const loading=()=>b.chrome.tabs.onUpdated.emit(first.id,{status:'loading'},first);
  loading(); // Initial page load, before any child has connected.
  const [a]=b.frames.values();
  await connectChild(b,a);
  await b.advance(5000);
  const [,c]=b.frames.values();
  await connectChild(b,c);
  await b.call(dash,{type:'arm',on:true});
  b.frames.clear();
  loading();
  await b.child(c,{type:'feed',report:{status:'live',passed:88}});
  const state=await b.state(dash);
  assert.equal(state.armed,false);
  assert.equal(state.held,true);
  assert.deepEqual(state.slots,{});
  assert.deepEqual(state.queue,[ids[2]]);
  assert(state.errors[ids[0]] && state.errors[ids[1]]);
  assert(!b.chrome.storage.session.data.runtime.hub);
  await b.advance(30000);
  assert.equal(b.frames.size,0);
  assert.equal(b.messages.filter(m=>m.type==='hostAdd').length,2);
});

test('replacement child documents need fresh live status before inheriting an armed session',async()=>{
  const b=browser({packed:true}), {dash,ids}=await prepare(b,1);
  const [a]=b.frames.values();
  await connectChild(b,a,3);
  await b.call(dash,{type:'arm',on:true});
  await b.child(a,grabber(0));
  assert((await b.state(dash)).slots[ids[0]].linkedArm);
  const stale={...a};
  a.documentId='new-document';
  const hello=await b.child(a,{type:'hello'});
  assert.equal(hello.value.managed,true);
  assert.equal(hello.value.armed,false);
  assert.equal(hello.value.activateBy,0);
  await b.child(stale,{type:'feed',report:{status:'live',passed:99}});
  await b.child(stale,grabber(b.now()+12000));
  const waiting=await b.state(dash);
  assert.equal(waiting.travelUntil,0);
  assert(!waiting.slots[ids[0]].linkedArm);
  assert.notEqual(waiting.slots[ids[0]].status,'live');
  await b.child(a,{type:'controlReady'});
  assert.equal(b.messages.filter(m=>m.type==='liveControl' && m.target).length,1);
  await b.child(a,{type:'feed',report:{status:'live',passed:1}});
  await b.child(a,grabber(0));
  const live=await b.state(dash);
  assert.equal(live.slots[ids[0]].status,'live');
  assert.equal(live.slots[ids[0]].linkedArm,true);
});

test('100 concurrent packed searches prepare on start, arm only when live and batch counters per document',async()=>{
  const b=browser({packed:true});
  b.chrome.storage.local.data.saved.settings.cap=100;
  b.chrome.storage.local.data.saved.armOnStart=true;
  const {first,dash,ids}=await prepare(b,100);
  for (let i=0;i<100;i++){
    if (i) await b.advance(5000);
    assert.equal(b.frames.size,i+1);
    const frame=[...b.frames.values()][i];
    const hello=(await b.child(frame,{type:'hello'})).value;
    assert.equal(hello.prepare,true);
    assert.equal(hello.armed,false);
    assert.equal(hello.armSince,start);
    await b.child(frame,{type:'controlReady'});
    const config=()=>b.messages.findLast(m=>m.type==='config' && m.options.documentId===frame.documentId).cfg;
    assert.equal(config().prepare,true);
    assert.equal(config().armed,false);
    await b.child(frame,{type:'feed',report:{status:'live',passed:1}});
    assert.equal(config().prepare,false);
    assert.equal(config().armed,true);
  }
  assert.equal(b.now(),start+495000);
  assert.equal(b.searches().length,1);
  assert.equal(b.messages.filter(m=>m.type==='liveControl' && m.target).length,100);
  assert.deepEqual(b.removed,[]);
  const frames=[...b.frames.values()];
  b.chrome.alarms.onAlarm.emit({name:'noki-lease'});
  await settle();
  const session=b.chrome.storage.session, save=session.set.bind(session);
  let writes=0;
  session.set=async data=>{writes++;return save(data);};
  await Promise.all(frames.map(f=>b.child(f,{...grabber(0),armSince:start})));
  const live=await b.state(dash);
  assert.equal(writes,1);
  assert.equal(live.armed,true);
  assert.deepEqual(live.queue,[]);
  assert(ids.every(id=>live.slots[id].linkedArm && live.slots[id].grabberAt===b.now()));
  writes=0;
  for(const n of [2,3,4]){
    await Promise.all(frames.map(f=>b.child(f,{type:'feed',report:{status:'live',passed:n,skipped:n+1}})));
  }
  assert.equal(writes,0);
  const latest=await b.state(dash);
  assert.equal(writes,1);
  assert(ids.every(id=>latest.slots[id].passed===4 && latest.slots[id].skipped===5));
  const deadline=b.now()+12000;
  await b.child(frames[0],grabber(deadline));
  assert.equal(session.data.runtime.travelUntil,deadline,'first cooldown is immediate');
  await b.advance(50);
  writes=0;
  await Promise.all(frames.map(f=>b.child(f,grabber(deadline))));
  assert.equal(writes,0,'duplicate cooldown acknowledgements can be batched');
  const synced=await b.state(dash);
  assert.equal(writes,1);
  assert.equal(synced.travelUntil,deadline);
  await b.child(frames[1],grabber(deadline+2000));
  assert.equal(session.data.runtime.travelUntil,deadline+2000,'extensions are immediate');
  b.messages.length=0;
  await b.call(dash,{type:'stopAll'});
  assert(b.messages.slice(0,100).every(m=>m.type==='config' && !m.cfg.armed && !m.cfg.prepare));
  assert.equal(new Set(b.messages.slice(0,100).map(m=>m.options.documentId)).size,100);
  assert.equal(b.messages.filter(m=>m.type==='hostPing').length,1);
  assert.deepEqual(b.removed,[first.id]);
  assert.equal(b.chrome.storage.local.data.saved.armOnStart,true);
  assert(!('armed' in b.chrome.storage.local.data.saved));
  assert.equal(b.chrome.storage.session.data.runtime.armed,false);
});

test('an expired or previous-generation reply cannot keep an armed search linked',async()=>{
  const b=browser({packed:true}),{dash,ids}=await prepare(b,1);
  const [frame]=b.frames.values();
  await connectChild(b,frame);
  await b.call(dash,{type:'arm',on:true,remember:true});
  await b.child(frame,{...grabber(0),armSince:b.now()});
  const slot=async()=>(await b.state(dash)).slots[ids[0]];
  assert.equal((await slot()).linkedArm,true);
  await b.advance(109999);
  assert.equal((await slot()).linkedArm,true);
  await b.advance(1);
  assert.equal((await slot()).linkedArm,false);
  await b.call(dash,{type:'arm',on:true,remember:true});
  assert.equal(b.chrome.storage.local.data.saved.armOnStart,true);
  await b.child(frame,{...grabber(b.now()+12000),armSince:start});
  assert(!(await slot()).linkedArm);
  assert.equal((await b.state(dash)).travelUntil,0);
  await b.child(frame,{...grabber(0),armSince:b.now()});
  assert.equal((await slot()).linkedArm,true);
  await b.call(dash,{type:'arm',on:false});
  assert.equal(b.chrome.storage.local.data.saved.armOnStart,false);
  assert(!(await slot()).linkedArm);
});

test('delayed counters and receipts cannot revive a closed slot or overwrite a new document',async()=>{
  const b=browser({packed:true}),{dash,ids}=await prepare(b,1);
  const [frame]=b.frames.values();
  await connectChild(b,frame);
  await b.call(dash,{type:'arm',on:true});
  const counters=()=>b.child(frame,{type:'feed',report:{status:'live',passed:80}});
  await Promise.all([b.child(frame,{type:'feed',report:{status:'closed'}}),counters(),b.child(frame,grabber(0))]);
  const closed=(await b.state(dash)).slots[ids[0]];
  assert.equal(closed.status,'closed');
  assert(!closed.linkedArm);
  assert.notEqual(closed.passed,80);
  await b.child(frame,{type:'feed',report:{status:'live',passed:4}});
  await Promise.all([b.child(frame,{type:'hello'},{documentId:'new'}),counters(),b.child(frame,grabber(0))]);
  const waiting=(await b.state(dash)).slots[ids[0]];
  assert.equal(waiting.status,'waiting');
  assert(!waiting.linkedArm);
  assert.notEqual(waiting.passed,80);
});

test('rate holds revoke live leases and preparation on waiting searches, even after late replies',async()=>{
  const b=browser({packed:true}),{dash,first}=await prepare(b,2);
  await b.call(dash,{type:'arm',on:true});
  const [a]=b.frames.values();
  await connectChild(b,a);
  await b.child(a,grabber(0));
  await b.advance(5000);
  const [,c]=b.frames.values();
  assert.equal((await b.child(c,{type:'hello'})).value.prepare,true);
  b.chrome.webRequest.onHeadersReceived.emit({tabId:first.id,statusCode:429});
  await b.child(a,grabber(0));
  await b.child(c,{type:'controlReady'});
  const held=await b.state(dash);
  assert.equal(held.limited,true);
  assert(Object.values(held.slots).every(slot=>!slot.linkedArm));
  for (const frame of [a,c]){
    const cfg=b.messages.findLast(m=>m.type==='config' && m.options.documentId===frame.documentId).cfg;
    assert.equal(cfg.prepare,false);
    assert.equal(cfg.armed,false);
    assert.equal(cfg.until,Number.MAX_SAFE_INTEGER);
  }
  assert.equal(b.messages.filter(m=>m.type==='liveControl').length,1);
});

test('a sleeping or unresponsive shared host holds starts and revokes current leases',async()=>{
  for(const reason of ['discarded','frozen','noReply']){
    const b=browser({packed:true}),{dash,first,ids}=await prepare(b,2);
    const [a]=b.frames.values();
    await connectChild(b,a);
    await b.call(dash,{type:'arm',on:true,remember:true});
    await b.child(a,grabber(0));
    const send=b.chrome.tabs.sendMessage;
    if(reason==='noReply'){
      b.chrome.tabs.sendMessage=(id,msg,options)=>msg.type==='hostPing'?new Promise(()=>{}):send(id,msg,options);
    }else{
      first[reason]=true;
      b.chrome.tabs.onUpdated.emit(first.id,{[reason]:true},first);
    }
    const pending=b.state(dash);
    await settle();
    await b.advance(2501);
    const s=await pending;
    assert.equal(s.held,true);
    assert.equal(s.armed,false);
    assert.equal(s.slots[ids[0]].linkedArm,false);
    assert.equal(s.slots[ids[0]].status,'closed');
    assert.deepEqual(s.queue,[ids[1]]);
    assert.equal(s.armOnStart,true);
    await b.advance(30000);
    assert.equal(b.frames.size,1);
  }
});

test('one stuck hostRemove does not delay disarm or roll back successful closes',async()=>{
  const b=browser({packed:true}),{dash,ids,first}=await prepare(b,2);
  const [a]=b.frames.values();
  await connectChild(b,a);
  await b.advance(5000);
  const [,c]=b.frames.values();
  await connectChild(b,c);
  await b.call(dash,{type:'arm',on:true,remember:true});
  const send=b.chrome.tabs.sendMessage;
  b.chrome.tabs.sendMessage=(id,msg,opts)=>msg.type==='hostRemove' && msg.frameKey===a.frameKey
    ?new Promise(()=>{}):send(id,msg,opts);
  const stop=b.call(dash,{type:'stopAll'});
  await settle();
  assert.equal(b.chrome.storage.session.data.runtime.armed,false);
  assert.deepEqual([...b.frames.keys()],[a.frameKey]);
  await b.advance(2501);
  await stop;
  const s=await b.state(dash);
  assert.equal(s.armed,false);
  assert.equal(s.held,true);
  assert.equal(s.armOnStart,true);
  assert.deepEqual(Object.keys(s.slots),[ids[0]]);
  assert.match(s.errors[ids[0]],/Stop/i);
  assert.deepEqual(b.removed,[]);
  b.chrome.tabs.sendMessage=send;
  await b.call(dash,{type:'stopAll'});
  assert.deepEqual(b.removed,[first.id]);
});

test('league-specific container survives startup URL events, route normalization and child load updates',async()=>{
  const b=browser({firefox:true,documentIds:false,packed:true});
  const dash=b.addTab(b.chrome.runtime.getURL('dashboard.html'),22,true);
  const league='Conquerors%20of%20Wraeclast';
  const root=prefix.replace('Example/',league);
  const price={option:'exalted',max:20};
  const query={type:'Heavy Belt',status:{option:'securable'},filters:{trade_filters:{filters:{price}}}};
  const url=root+'/'+gzipSync(JSON.stringify(query)).toString('base64url');
  const {id}=await b.call(dash,{type:'save',url});
  await b.call(dash,{type:'arm',on:true});
  await b.call(dash,{type:'startAll'});
  const first=b.searches()[0];
  assert(first.url.startsWith(root+'#noki-host-'));
  const hash=new URL(first.url).hash;
  const [a]=b.frames.values();
  assert.equal(a.url,url);
  const emit=change=>b.chrome.tabs.onUpdated.emit(first.id,change,{...first});
  emit({url:'about:blank'});
  emit({url:root});
  await connectChild(b,a);
  await b.child(a,grabber(0));
  assert.equal((await b.state(dash)).slots[id]?.linkedArm,true);
  const send=b.chrome.tabs.sendMessage;
  b.chrome.tabs.sendMessage=async(tabId,msg,opts)=>{
    if(tabId===first.id && msg.type==='hostPing' && first.url===root+'/')first.url+=hash;
    return send(tabId,msg,opts);
  };
  first.url=root+'/';
  emit({url:first.url});
  emit({status:'loading'});
  emit({status:'complete'});
  const after=await b.state(dash);
  assert.equal(first.url,root+'/'+hash);
  assert.equal(after.slots[id].status,'live');
  assert.equal(after.slots[id].linkedArm,true);
  assert.deepEqual(after.errors,{});
  assert.equal(b.messages.filter(m=>m.type==='liveControl').length,1);
  assert.equal(b.messages.filter(m=>m.type==='hostAdd').length,1);
  await b.call(dash,{type:'stopAll'});
  assert.deepEqual(b.removed,[first.id]);
});

test('lost marker without original document, changed league, extra parameters or wrong host key revoke ownership',async()=>{
  for(const next of ['Example','Other#same','Example?sort=1#same','Example/wrong#same','Example#wrong']){
    const b=browser({packed:true}),{first,dash,ids}=await prepare(b,1);
    await connectChild(b,[...b.frames.values()][0]);
    await b.call(dash,{type:'arm',on:true});
    first.url=prefix.replace('Example/',next.replace('#same',new URL(first.url).hash));
    b.chrome.tabs.onUpdated.emit(first.id,{url:first.url},first);
    const state=await b.state(dash);
    assert.equal(state.armed,false);
    assert.deepEqual(state.slots,{});
    assert.match(state.errors[ids[0]],/individual tabs/);
    assert.equal(b.messages.findLast(msg=>msg.type==='config').cfg.armed,false);
    await b.call(dash,{type:'stopAll'});
    assert.deepEqual(b.removed,[]);
  }
});

test('only an explicit retry switches a failed preset into one individual tab',async()=>{
  const b=browser({packed:true}),{first,dash,ids:[id]}=await prepare(b,1);
  assert.equal((await b.request(dash,{type:'retryIndividual',id})).ok,false);
  first.url=prefix+'different';
  b.chrome.tabs.onUpdated.emit(first.id,{url:first.url},first);
  await b.advance(20000);
  assert((await b.state(dash)).settings.packed);
  assert.equal(b.tabs.size,2);
  await b.call(dash,{type:'retryIndividual',id});
  const state=await b.state(dash),tab=b.tabs.get(state.slots[id].tab);
  assert.equal(state.settings.packed,false);
  assert.equal(tab.url,prefix+'search1');
  assert.deepEqual(state.errors,{});
  assert.equal(b.tabs.size,3);
  assert.equal((await b.request(dash,{type:'retryIndividual',id})).ok,false);
  await b.call(dash,{type:'stopAll'});
  assert.deepEqual(b.removed,[tab.id]);
});

test('a sign-in redirect preserves the watchlist and waits for Resume',async()=>{
  for(const login of ['login?redir=trade','oauth/authorize']){
    const b=browser({packed:true}),{first,dash,ids}=await prepare(b,2);
    first.url='https://pathofexile2.com/'+login;
    b.chrome.tabs.onUpdated.emit(first.id,{url:first.url},first);
    const state=await b.state(dash);
    assert.equal(state.auth,'signedOut');
    assert.equal(state.armed,false);
    assert.deepEqual(state.queue,ids);
    await b.advance(60000);
    assert.equal(b.searches().length,0);
    await b.call(dash,{type:'resume'});
    assert.equal(b.searches().length,1);
    assert(b.tabs.has(first.id));
  }
});

test('100 individual tabs route controls independently and share one acknowledged cooldown',async()=>{
  const b=browser({packed:false});
  b.chrome.storage.local.data.saved.settings.cap=100;
  b.chrome.storage.local.data.saved.armOnStart=true;
  const {dash,ids}=await prepare(b,100);
  const pages=[], buttons=ids.map(liveButton);
  for(const [i,button] of buttons.entries()){
    if(i)await b.advance(5000);
    assert.equal(b.searches().length,i+1);
    const page=await b.bridge(b.searches()[i],button);
    pages.push(page);
    assert.equal(page.links.at(-1).armed,false);
    await b.advance(260);
    assert.equal(button.clicks,1);
    await page.report({status:'live',passed:i+1});
    assert.equal(page.links.at(-1).armed,true);
  }
  const tabs=b.searches(), controls=b.messages.filter(m=>m.type==='liveControl');
  assert.deepEqual(controls.map(m=>[m.tabId,m.options.documentId,m.liveUrl,m.target]),
    tabs.map(t=>[t.id,'doc-'+t.id,t.url+'/live',true]));
  b.chrome.alarms.onAlarm.emit({name:'noki-lease'});
  await settle();
  const keys=pages.map(p=>p.links.at(-1).key);
  assert.equal(new Set(keys).size,100);
  await Promise.all(pages.map((p,i)=>p.grab({...grabber(0),key:keys[i]})));
  const s=await b.state(dash);
  assert(ids.every((id,i)=>s.slots[id].linkedArm && s.slots[id].status==='live' && s.slots[id].passed===i+1));
  const until=b.now()+12000;
  await pages[0].grab({...grabber(until),key:keys[99]});
  assert.equal((await b.state(dash)).travelUntil,0);
  await pages[99].grab({...grabber(until),key:keys[99]});
  assert.equal((await b.state(dash)).travelUntil,until);
  assert(pages.every(p=>p.links.at(-1).until===until && p.cfgs.at(-1).travelUntil===until));
  await b.call(dash,{type:'stop',id:ids[49]});
  assert.deepEqual(b.removed,[tabs[49].id]);
  assert(buttons.every((button,i)=>button.clicks===(i===49?2:1)));
  await b.call(dash,{type:'stopAll'});
  assert(buttons.every(button=>button.clicks===2));
  assert.equal(b.searches().length,0);
});

test('sign-in before the first host handshake does not drop the selected preset',async()=>{
  const b=browser({packed:true});
  const dash=b.addTab(home,22,true);
  const {id}=await b.call(dash,{type:'save',url:prefix+'search1'});
  const send=b.chrome.tabs.sendMessage;
  b.chrome.tabs.sendMessage=async(tabId,msg,opts)=>{
    if(msg.type==='hostPing'){
      b.tabs.get(tabId).url='https://pathofexile2.com/login';
      throw Error('The host has navigated');
    }
    return send(tabId,msg,opts);
  };
  await b.call(dash,{type:'arm',on:true});
  await b.call(dash,{type:'start',id});
  const state=await b.state(dash);
  assert.equal(state.auth,'signedOut');
  assert.equal(state.armed,false);
  assert.deepEqual(state.queue,[id]);
  assert.equal(b.frames.size,0);
  assert.equal(b.removed.length,0);
});

// A top-level Trade document must retain the exact query independently of
// browser-specific group APIs, provisional URLs and delayed tab events.
const belt = {
  type:'Heavy Belt', status:{option:'securable'},
  stats:[{type:'and',filters:[{id:'explicit.stat_1',value:{min:55}}]}],
  filters:{trade_filters:{filters:{price:{max:20,option:'exalted'}}}},
};
const share = (query=belt,level=9)=>prefix+gzipSync(JSON.stringify(query),{level}).toString('base64url');
async function editedTablet(b) {
  const dash=b.addTab(b.chrome.runtime.getURL('dashboard.html'),22,true);
  const query={type:'Overseer Tablet',status:{option:'securable'},
    stats:[{type:'and',filters:[{id:'pseudo.pseudo_number_of_uses_remaining',value:{min:10}}]}],
    filters:{trade_filters:{filters:{price:{max:25,option:'divine'}}}}};
  const url=share(query);
  const {id}=await b.call(dash,{type:'save',url});
  await b.call(dash,{type:'save',id,url,price:{min:'',max:'35',currency:'divine'}});
  await b.call(dash,{type:'start',id});
  const state=await b.state(dash), t=b.tabs.get(state.slots[id].tab);
  const saved=state.presets[0];
  assert.equal(saved.price.max,35);
  assert.equal(saved.previousUrl,url);
  assert.equal(t.url,saved.url);
  query.filters.trade_filters.filters.price.max=35;
  return {dash,id,t,saved,query};
}

for (const [name,opts] of [['Chrome',{}],['Firefox',{firefox:true,documentIds:false}]]) {
  for (const packed of [false,true]) test(name+' follows a currency-only search with blank stat fields in '+(packed?'a frame':'a tab'),async()=>{
    const b=browser({...opts,packed});
    const dash=b.addTab(b.chrome.runtime.getURL('dashboard.html'),22,true);
    const query={status:{option:'securable'},stats:[{type:'and',filters:[
      {id:'explicit.stat_1',value:{min:2},disabled:false},{id:'explicit.stat_2'},{id:'explicit.stat_3'}
    ]}],filters:{trade_filters:{filters:{price:{option:'divine'}}}}};
    const url=share(query);
    const {id}=await b.call(dash,{type:'save',url});
    await b.call(dash,{type:'start',id});
    const t=b.tabs.get((await b.state(dash)).slots[id].tab);
    const [frame]=b.frames.values();
    const page=frame||t;
    assert.equal(page.url,url);
    delete query.stats[0].filters[0].disabled;
    query.stats[0].filters[1].value={};
    query.filters.trade_filters.filters.price.min=null;
    page.url=share(query,1);
    if(!packed)b.chrome.tabs.onUpdated.emit(t.id,{url:t.url},t);
    assert.deepEqual((await b.state(dash)).errors,{});
    const button=liveButton(),view=await b.bridge(t,button,frame);
    await b.state(dash);
    await b.advance(300);
    assert.equal((await b.state(dash)).slots[id].status,'connecting');
    assert.equal(button.clicks,1);
    assert.equal(b.messages.find(m=>m.type==='liveControl').liveUrl,page.url+'/live');
    await view.report({status:'live'});
    const live=await b.state(dash);
    assert.equal(live.slots[id].status,'live');
    assert.equal(live.presets[0].url,url);
    if(!packed){
      query.stats[0].filters.pop();
      t.url=share(query);
      b.chrome.tabs.onUpdated.emit(t.id,{url:t.url},t);
      assert.ok((await b.state(dash)).errors[id]);
      await b.call(dash,{type:'save',id,url});
      const reset=await b.state(dash);
      assert.deepEqual(reset.errors,{});
      assert.deepEqual(reset.slots,{});
      assert.equal(button.clicks,1);
      assert.deepEqual(b.removed,[]);
    }
  });

  test(name+' waits through an intermediate URL without giving it control or losing the saved filters',async()=>{
    const b=browser(opts), {dash,id,t,saved}=await editedTablet(b);
    const change=(url,status)=>{
      Object.assign(t,{url,status});
      b.chrome.tabs.onUpdated.emit(t.id,{url,status},t);
    };
    change(saved.previousUrl,'loading');
    const wrong=liveButton();
    await b.bridge(t,wrong);
    await b.advance(300);
    assert.equal(wrong.clicks,0);
    assert.equal((await b.state(dash)).slots[id]?.status,'waiting');
    change(saved.url,'complete');
    const button=liveButton(),view=await b.bridge(t,button);
    await b.state(dash);
    await b.advance(300);
    assert.equal(button.clicks,1);
    change(prefix.slice(0,-1),'loading');
    assert.equal((await b.state(dash)).slots[id]?.status,'connecting');
    change(saved.url+'/live','complete');
    await view.report({status:'live'});
    const live=await b.state(dash);
    assert.deepEqual(live.errors,{});
    assert.equal(live.slots[id].status,'live');
    assert.equal(button.clicks,1);
    assert.equal(wrong.clicks,0);
  });

  test(name+' rejects a changed search when loading completes or the original deadline expires',async()=>{
    for(const finished of [true,false]){
      const b=browser(opts), {dash,id,t,saved}=await editedTablet(b);
      t.url=saved.previousUrl;
      t.status='loading';
      b.chrome.tabs.onUpdated.emit(t.id,{url:t.url},t);
      assert.deepEqual((await b.state(dash)).errors,{});
      if(finished){
        t.status='complete';
        b.chrome.tabs.onUpdated.emit(t.id,{status:t.status},t);
      }else await b.advance(20001);
      const result=await b.state(dash);
      assert.ok(result.errors[id]);
      assert.ok(!result.slots[id]);
      assert.deepEqual(b.removed,[]);
      assert.ok(!b.messages.some(x=>x.type==='liveControl'));
    }
  });

  test(name+' keeps a 25 to 35 Divine edit through league navigation and a re-encoded result',async()=>{
    const b=browser(opts), {dash,id,t,saved,query}=await editedTablet(b);
    t.url=prefix.slice(0,-1);
    b.chrome.tabs.onUpdated.emit(t.id,{url:t.url},t);
    const loading=await b.state(dash);
    assert.deepEqual(loading.errors,{});
    assert.equal(loading.slots[id].status,'waiting');
    query.filters.trade_filters.disabled=false;
    query.filters.trade_filters.filters.price.min=null;
    const result=share(query,1);
    assert.notEqual(result,saved.url);
    const button=liveButton();
    // The isolated script already sees the result, but tabs.get is a step behind.
    const view=await b.bridge({...t,url:result},button);
    await b.state(dash);
    assert.equal(button.clicks,0);
    t.url=result;
    b.chrome.tabs.onUpdated.emit(t.id,{url:t.url},t);
    await b.advance(300);
    await b.state(dash);
    await b.advance(300);
    assert.equal((await b.state(dash)).slots[id].status,'connecting');
    await view.report({status:'live'});
    const live=await b.state(dash);
    assert.equal(live.slots[id].status,'live');
    assert.equal(live.presets[0].url,saved.url);
    assert.equal(button.clicks,1);
  });

  test(name+' rechecks the edited search if the URL changes just before activation',async()=>{
    const b=browser(opts), {dash,id,t,query}=await editedTablet(b);
    const button=liveButton(),view=await b.bridge(t,button);
    t.url=view.location.href=share(query,1);
    b.chrome.tabs.onUpdated.emit(t.id,{url:t.url},t);
    await b.advance(270);
    await b.state(dash);
    await b.advance(270);
    assert.equal((await b.state(dash)).slots[id].status,'connecting');
    assert.equal(button.clicks,1);
  });

  test(name+' waits when a trade landing is reported after the connector handshake',async()=>{
    const b=browser(opts), {dash,id,t}=await editedTablet(b);
    const button=liveButton();
    await b.bridge(t,button);
    const get=b.chrome.tabs.get;
    b.chrome.tabs.get=async n=>n===t.id?{...t,url:prefix.slice(0,-1)}:get(n);
    await b.advance(260);
    assert.equal((await b.state(dash)).slots[id].status,'waiting');
    assert.equal(button.clicks,0);
    b.chrome.tabs.get=get;
    await b.advance(310);
    await b.state(dash);
    await b.advance(260);
    assert.equal((await b.state(dash)).slots[id].status,'connecting');
    assert.equal(button.clicks,1);
  });

  test(name+' never activates or closes a stale price, changed filters or expired landing',async()=>{
    for(const scenario of ['old price','stats','league','expired','stop']){
      const b=browser(opts),{dash,id,t,saved,query}=await editedTablet(b);
      const landing=prefix.slice(0,-1);
      if(scenario==='stats')query.stats[0].filters[0].value.min++;
      t.url=scenario==='old price'?saved.previousUrl:scenario==='stats'?share(query):
        scenario==='league'?landing.replace('/Example','/Other'):landing;
      b.chrome.tabs.onUpdated.emit(t.id,{url:t.url},t);
      const button=liveButton();
      await b.bridge(t,button);
      if(scenario==='stop')await b.call(dash,{type:'stopAll'});
      await b.advance(20001);
      const state=await b.state(dash);
      assert(!state.slots[id],scenario);
      if(scenario!=='stop')assert(state.errors[id],scenario);
      await b.call(dash,{type:'stopAll'});
      assert.equal(button.clicks,0);
      assert.deepEqual(b.removed,[]);
    }
  });
  test(name+' opens existing saved filters in the real tab and ignores stale startup events', async()=>{
    const b=browser(opts);
    const dash=b.addTab(b.chrome.runtime.getURL('dashboard.html'),22,true);
    const saved=b.chrome.storage.local.data.saved;
    delete saved.tabModeVersion;
    saved.settings.packed=true;
    saved.settings.cap=42;
    saved.settings.spacing=7900;
    saved.armOnStart=true;
    const url=share(),id=randomUUID();
    saved.presets=[{id,name:'Heavy Belt',url,originalUrl:url,previousUrl:'',liveUrl:url+'/live'}];
    await b.call(dash,{type:'start',id});
    const {settings,slots}=await b.state(dash), t=b.tabs.get(slots[id].tab);
    assert.equal(settings.packed,false);
    assert.equal(settings.cap,42);
    assert.equal(settings.spacing,7900);
    assert.equal(b.chrome.storage.local.data.saved.tabModeVersion,1);
    assert.equal(t.url,url);
    assert.equal(t.windowId,dash.windowId);
    assert.equal(b.frames.size,0);
    assert.equal(b.tabs.size,2);
    assert(!b.messages.some(m=>m.type==='hostPing'));
    const emit=change=>b.chrome.tabs.onUpdated.emit(t.id,change,{...t,...change});
    emit({url:'about:blank'});
    emit({url:'https://pathofexile2.com/login'});
    const button=liveButton(), view=await b.bridge(t,button);
    await b.advance(260);
    assert.equal(button.clicks,1);
    await view.report({status:'live'});
    const ctrl=view.links.at(-1);
    assert.equal(ctrl.armed,true);
    await view.grab({...grabber(0),key:ctrl.key});
    emit({status:'loading'});
    emit({url:'about:blank'});
    const live=await b.state(dash);
    assert.equal(live.slots[id].status,'live');
    assert.equal(live.slots[id].linkedArm,true);
    assert.deepEqual(live.errors,{});
    assert.equal(button.clicks,1);
    assert.deepEqual(b.removed,[]);
    await b.call(dash,{type:'stopAll'});
    assert.equal(button.clicks,2);
    assert.deepEqual(b.removed,[t.id]);
  });

  test(name+' keeps an ungrouped search if grouping or group styling is unavailable',async()=>{
    for(const stage of ['group','style','collapse']){
      const b=browser(opts);
      const dash=b.addTab(b.chrome.runtime.getURL('dashboard.html'),22,true);
      delete b.chrome.storage.local.data.saved;
      const fail=async()=>{throw Error('Group not available');};
      if(stage==='group')b.chrome.tabs.group=fail;
      else {
        const update=b.chrome.tabGroups.update;
        b.chrome.tabGroups.update=async(id,changes)=>
          (stage==='style'?changes.title:changes.collapsed)?fail():update(id,changes);
      }
      const {id}=await b.call(dash,{type:'save',url:share()});
      await b.call(dash,{type:'start',id});
      const state=await b.state(dash);
      assert.deepEqual(state.errors,{});
      const t=b.tabs.get(state.slots[id].tab);
      assert.equal(t.url,share());
      assert.equal(b.tabs.size,2);
      assert.deepEqual(b.removed,[]);
      const button=liveButton();
      await b.bridge(t,button);
      await b.advance(270);
      assert.equal(button.clicks,1);
      await b.call(dash,{type:'stopAll'});
      assert.deepEqual(b.removed,[t.id]);
    }
  });

  test(name+' retries a provisional blank tab and binds only once when its real URL commits',async()=>{
    const b=browser(opts),{dash,first,ids:[id]}=await prepare(b,1);
    const get=b.chrome.tabs.get;
    let committed=false;
    b.chrome.tabs.get=async n=>n===first.id&&!committed?{...first,url:'about:blank'}:get(n);
    b.chrome.tabs.onUpdated.emit(first.id,{url:'about:blank'},first);
    const button=liveButton();
    await b.bridge(first,button);
    assert.equal((await b.state(dash)).slots[id].status,'waiting');
    assert.equal(button.clicks,0);
    committed=true;
    b.chrome.tabs.onUpdated.emit(first.id,{url:first.url},first);
    await b.advance(260);
    await b.advance(260);
    await b.advance(1000);
    assert.equal(button.clicks,1);
    assert.equal((await b.state(dash)).slots[id].status,'connecting');
  });

  test(name+' accepts a re-encoded search, rejects a changed price and preserves the original link',async()=>{
    const b=browser(opts);
    const dash=b.addTab(b.chrome.runtime.getURL('dashboard.html'),22,true);
    const {id}=await b.call(dash,{type:'save',url:share()});
    await b.call(dash,{type:'start',id});
    const t=b.tabs.get((await b.state(dash)).slots[id].tab);
    t.url=share(belt,1);
    assert.notEqual(t.url,share());
    b.chrome.tabs.onUpdated.emit(t.id,{url:t.url},t);
    const s=await b.state(dash);
    assert(s.slots[id]);
    assert.equal(s.presets[0].url,share());
    assert(!('resolvedLiveUrl' in s.slots[id]));
    const button=liveButton(),view=await b.bridge(t,button);
    await b.advance(260);
    assert.equal(button.clicks,1);
    assert.equal(b.messages.find(m=>m.type==='liveControl').liveUrl,t.url+'/live');
    await view.report({status:'live'});
    assert.equal((await b.state(dash)).slots[id].status,'live');
    const changed=structuredClone(belt);
    changed.filters.trade_filters.filters.price.max++;
    t.url=share(changed);
    b.chrome.tabs.onUpdated.emit(t.id,{url:t.url},t);
    const lost=await b.state(dash);
    assert(!lost.slots[id]);
    assert(lost.errors[id]);
    await b.call(dash,{type:'stopAll'});
    assert.equal(button.clicks,1);
    assert(b.tabs.has(t.id));
  });
}
