'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const scripts = ['links.js','trade-host.js'].map(file =>
  new vm.Script(fs.readFileSync(require.resolve('../' + file), 'utf8'), {filename:file}));
const hostKey = 'ab'.repeat(16), a = '1'.repeat(32), b = '2'.repeat(32);
const path = 'https://pathofexile2.com/trade/search/poe2';
const address = path + '#noki-host-' + hostKey;
const url = path + '/Standard/abc-42';
const add = (frameKey = a, name = 'Boots', link = url) => ({type:'hostAdd',frameKey,name,url:link});
const ping = {type:'hostPing'};

class Node {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.style = {};
    this.events = {};
  }
  append(...nodes) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this);
    this.parent = null;
  }
  get isConnected() { return this.tag === 'html' || !!(this.parent || this.host)?.isConnected; }
  getRootNode() { return this.parent?.getRootNode() || this; }
  attachShadow(options) {
    assert.equal(options.mode, 'closed');
    this.shadow = new Node('shadow');
    this.shadow.host = this;
    return this.shadow;
  }
  setAttribute(k, value) { this[k] = value; }
  addEventListener(name, cb) { this.events[name] = cb; }
  fire(name, isTrusted = true) { return this.events[name]?.({isTrusted}); }
  blur() { this.getRootNode().activeElement = null; }
  find(tag) {
    return [...(this.tag === tag ? [this] : []), ...this.children.flatMap(n => n.find(tag))];
  }
}

function page({firefox = false, child = false, href = address, waiting = false} = {}) {
  let listener, poll;
  const calls = [], window = new Node('window'), document = new Node('document');
  const location = new URL(href);
  window.navigation = new Node('navigation');
  const replacements = [];
  const history = {
    state: {router: {league:'Standard', previous:3}},
    replaceState(state, title, next) {
      replacements.push({state,title,next});
      location.href = next;
      window.navigation.fire('currententrychange');
    }
  };
  window.top = child ? {} : window;
  document.readyState = waiting ? 'loading' : 'complete';
  document.createElement = tag => new Node(tag);
  const html = new Node('html');
  const native = new Node('body');
  html.append(native);
  if (!waiting) document.documentElement = html;
  const runtime = {
    id:'noki', getURL:file => (firefox ? 'moz' : 'chrome') + '-extension://noki/' + file,
    onMessage:{addListener(cb) {listener = cb;}},
    async sendMessage(msg) { calls.push({...msg}); return {ok:true}; },
  };
  const context = vm.createContext({
    window, document, location, history, URL, TextEncoder, btoa, [firefox ? 'browser' : 'chrome']:{runtime},
    setInterval(cb) { poll = cb; return 1; }, clearInterval() {poll = null;},
  });
  for (const script of scripts) script.runInContext(context);
  return {
    window, html, native, location, history, replacements, calls, poll:() => poll?.(),
    ready() { document.documentElement = html; document.readyState = 'interactive'; document.fire('DOMContentLoaded'); },
    get panel() { return html.children.find(node => node.shadow); },
    find(tag) { return this.panel?.shadow.find(tag) || []; },
    async send(msg, sender = {id:runtime.id,url:runtime.getURL('worker.js')}) {
      let response;
      const result = listener?.({hostKey,...msg}, sender, data => { response = data; });
      if (firefox) response = await result;
      else assert.equal(result, undefined);
      return structuredClone(response);
    },
  };
}

test('only the owning extension can activate an exact top-level host', async () => {
  for (const options of [{child:true}, {href:path}, {href:address.replace('https:', 'http:')},
    {href:address.replace('pathofexile2.com', 'pathofexile2.com.example.org')},
    {href:address.replace(hostKey, hostKey.toUpperCase())}, {href:url + '#noki-host-' + hostKey}]) {
    const p = page(options);
    assert.equal(await p.send(add()), undefined);
    assert.equal(p.panel, undefined);
  }
  const p = page();
  for (const sender of [null, {id:'other'}, {id:'noki',tab:{id:1}}, {id:'noki',url:address}])
    assert.equal(await p.send(add(), sender), undefined);
  assert.equal(await p.send({type:'config'}), undefined);
  assert.equal((await p.send({...ping,hostKey:b})).ok, false);
  assert.equal(p.panel, undefined);
});

test('invalid keys, noncanonical searches and other origins cannot create frames', async () => {
  const p = page();
  for (const msg of [add('x'),add([a]),add(a,42),add(a,''),add(a,'a'.repeat(257)),
    add(a,'live',url+'/live'),add(a,'www',url.replace('https://','https://www.')),
    add(a,'ad','https://example.org'),add(a,'bad','javascript:bad()'),add(a,'bad',path),
    {type:'hostRemove'}, {type:'hostView',frameKey:'wrong'}]) {
    assert.equal((await p.send(msg)).ok, false);
  }
  assert.equal(p.panel, undefined);
  const old = page({href:address.replace('pathofexile2.com/trade/', 'pathofexile.com/trade2/')});
  assert.deepEqual(await old.send(ping), {ok:true,keys:[]});
  assert.equal((await old.send(add())).ok, false);
  assert.equal(old.find('iframe').length, 0);
});

for (const firefox of [false,true]) test((firefox ? 'Firefox' : 'Chrome') + ' keeps one interactive surface without hiding or moving live documents', async () => {
  const p = page({firefox});
  assert.deepEqual(await p.send(ping), {ok:true,keys:[]});
  const [select] = p.find('select');
  assert.ok(select.disabled);
  assert.deepEqual(await p.send(add()), {ok:true});
  assert.deepEqual(await p.send(add(b,'<b>Ring</b>',url+'2')), {ok:true});
  const [first, second] = p.find('iframe');
  assert.equal(first.name, 'noki-search-'+a);
  assert.equal(first.src, url);
  assert.match(first.sandbox, /allow-scripts/);
  assert.doesNotMatch(first.sandbox, /top-navigation|popups/);
  assert.equal(select.value, a);
  assert.equal(select.disabled, false);
  assert.equal(p.find('option')[1].textContent,'<b>Ring</b>');
  assert.equal(first.style.pointerEvents,'auto');
  assert.equal(second.style.pointerEvents,'none');
  assert.equal(second.tabIndex,-1);
  assert.deepEqual(await p.send(add(a,'New title')), {ok:true});
  assert.equal(first.title,'New title');
  assert.equal((await p.send(add(a,'New title',url+'2'))).ok, false);
  assert.deepEqual(await p.send(ping), {ok:true,keys:[a,b]});
  p.panel.shadow.activeElement = first;
  assert.deepEqual(await p.send({type:'hostView',frameKey:b}), {ok:true});
  assert.equal(p.panel.shadow.activeElement, null);
  assert.equal(select.value, b);
  assert.equal(second.style.pointerEvents,'auto');
  assert.ok(Number(second.style.zIndex) > Number(first.style.zIndex));
  assert.equal(first.style.pointerEvents,'none');
  assert.ok(p.find('style')[0].textContent.includes('width:100%;height:100%'));
  for (const frame of p.find('iframe')) {
    assert.deepEqual(Object.keys(frame.style).sort(), ['pointerEvents','zIndex']);
    assert.ok(!frame.hidden && !frame.inert);
  }
  select.value = a;
  select.fire('change');
  assert.equal(first.style.pointerEvents,'auto');
  assert.equal(p.find('iframe')[0], first);
  assert.equal(p.find('iframe')[1], second);
  await p.find('button')[0].fire('click',false);
  assert.deepEqual(p.calls, []);
  await p.find('button')[0].fire('click');
  assert.deepEqual(p.calls, [{type:'home'}]);
  for (const frameKey of [a,a]) assert.deepEqual(await p.send({type:'hostRemove',frameKey}), {ok:true});
  assert.equal(p.find('iframe')[0], second);
  assert.equal(select.value, b);
  assert.equal((await p.send({type:'hostView',frameKey:a})).ok, false);
  assert.deepEqual(await p.send({type:'hostRemove',frameKey:b}), {ok:true});
  assert.deepEqual(await p.send(ping), {ok:true,keys:[]});
  assert.ok(select.disabled);
  assert.equal(p.html.children[0],p.native);
});

test('startup before the root exists, SPA body updates and ownership loss', async () => {
  const p = page({waiting:true});
  assert.equal((await p.send(ping)).ok,false);
  assert.equal((await p.send(add())).ok,false);
  assert.equal(p.panel, undefined);
  p.ready();
  assert.deepEqual(await p.send(ping), {ok:true,keys:[]});
  assert.equal((await p.send(add())).ok,true);
  const [frame] = p.find('iframe');
  assert.equal(frame.src, url);
  p.native.remove();
  p.html.append(new Node('body'));
  assert.deepEqual(await p.send(ping), {ok:true,keys:[a]});
  assert.equal(p.find('iframe')[0], frame);
  p.panel.remove();
  assert.equal((await p.send(ping)).ok,false);
  assert.equal(p.find('iframe').length, 0);
  assert.equal((await p.send(add())).ok,false);
  assert.equal(p.panel, undefined);
});

const hash = '#noki-host-' + hostKey;
const league = path + '/Conquerors%20of%20Wraeclast';
for (const firefox of [false,true]) test((firefox ? 'Firefox' : 'Chrome') + ' retains a marked host through league normalization and late fragment loss', async () => {
  const p=page({firefox,href:league+hash,waiting:true});
  p.location.href=league+'/';
  assert.equal((await p.send({...ping,hostKey:b})).ok,false);
  assert.equal(p.replacements.length,0,'wrong owner repaired a marker');
  p.ready();
  assert.deepEqual(await p.send(ping),{ok:true,keys:[]});
  assert.equal(p.location.href,league+'/'+hash);
  assert.equal(p.replacements[0].state,p.history.state);
  p.location.href=league;
  assert.equal((await p.send(add())).ok,true);
  assert.equal(p.location.hash,hash);
  const [first]=p.find('iframe');
  p.location.href=league.replace('Conquerors','%43onquerors');
  p.window.navigation.fire('currententrychange');
  assert.equal(p.location.hash,hash);
  assert.equal(p.replacements.length,3);
  p.location.hash='';
  assert.deepEqual(await p.send(ping),{ok:true,keys:[a]});
  assert.equal(p.location.hash,hash);
  assert.equal(p.find('iframe')[0],first);
  p.location.hash='';
  p.poll();
  assert.equal(p.location.hash,hash);
  assert.equal(p.find('iframe')[0],first);
});

test('a legacy bare host can normalize to one league and cannot switch afterwards',async()=>{
  const p=page();
  p.location.href=league;
  assert.deepEqual(await p.send(ping),{ok:true,keys:[]});
  assert.equal(p.location.href,league+hash);
  p.location.href=path+'/Standard'+hash;
  assert.equal((await p.send(ping)).ok,false);
  assert.equal(p.panel,undefined);
});

test('ordinary documents, search results and unrelated navigations cannot become or resume a host',async()=>{
  for(const href of [league,league+'/',league+'#other',league+'?q=data'+hash,url+hash]){
    const p=page({href});
    p.location.href=league+hash;
    assert.equal(await p.send(ping),undefined);
    assert.equal(p.panel,undefined);
  }
  for(const next of [league+'#other',league+'#noki-host-'+b,league+'?q=1',path,path+'/Other',url,
    url+'/live',league.replace('://', '://www.'),'https://pathofexile2.com/login']){
    const p=page({href:league+hash});
    await p.send(add());
    p.location.href=next;
    assert.equal((await p.send(ping)).ok,false,next);
    assert.equal(p.panel,undefined);
    assert.equal(p.replacements.length,0);
    p.location.href=league+hash;
    assert.equal((await p.send(add())).ok,false,'revived after invalid navigation');
  }
});

test('an unloaded document, missing child or blocked marker repair cannot silently recreate searches',async()=>{
  for(const lose of [p=>p.window.fire('pagehide'),p=>p.find('iframe')[0].remove(),
    p=>{p.location.hash='';p.history.replaceState=()=>{throw Error('inactive document');};},
    p=>{p.location.hash='';p.history.replaceState=()=>{};}]){
    const p=page({href:league+hash});
    await p.send(add());
    lose(p);
    assert.equal((await p.send(ping)).ok,false);
    assert.equal((await p.send(add())).ok,false);
    assert.equal(p.panel,undefined);
  }
});

test('switching a large set leaves every other document in place', async () => {
  const p = page();
  const keys = Array.from({length:100}, (_,i) => i.toString(16).padStart(32,'0'));
  for (const [i,id] of keys.entries()) {
    assert.deepEqual(await p.send(add(id,'Search ' + i,url+'-'+i)), {ok:true});
  }
  assert.deepEqual((await p.send(ping)).keys, keys);
  const original = p.find('iframe');
  for (const i of [99,31,0]) {
    await p.send({type:'hostView',frameKey:keys[i]});
    const frames = p.find('iframe');
    assert.equal(frames.length, keys.length);
    assert.ok(frames.every((frame, index) => frame === original[index] &&
      frame.style.pointerEvents === (index === i ? 'auto' : 'none')));
  }
});
