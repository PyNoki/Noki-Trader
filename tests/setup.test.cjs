'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, '..', 'desktop-panel.js'), 'utf8');
const html = readFileSync(join(__dirname, '..', 'dashboard.html'), 'utf8');
const app = {
  version: '0.3.1', status: 'idle',
  folder: 'C:\\Test App\\Connector', firefoxFolder: 'C:\\Test App\\Firefox Connector',
};
const agents = {
  chrome: 'Mozilla/5.0 Chrome/144.0 Safari/537.36',
  edge: 'Mozilla/5.0 Chrome/144.0 Safari/537.36 Edg/144.0',
  firefox: 'Mozilla/5.0 Gecko/20100101 Firefox/145.0',
};
const settle = () => new Promise(resolve => setImmediate(resolve));

// Let connector timeouts and desktop update polling run independently.
function clock(){
  let now=0, next=0;
  const tasks=new Map();
  return {
    setTimeout(fn,ms){
      if(ms===300)return queueMicrotask(fn);
      tasks.set(++next,{fn,at:now+ms});
      return next;
    },
    clearTimeout(id){tasks.delete(id);},
    async advance(ms){
      const end=now+ms;
      for(;;){
        const item=[...tasks].sort((a,b)=>a[1].at-b[1].at)[0];
        if(!item || item[1].at>end)break;
        const [id,{fn,at}]=item;
        tasks.delete(id);
        now=at;
        await fn();
        await settle();
      }
      now=end;
    }
  };
}

// Run the desktop panel with a simulated host and clipboard. No native requests.
async function panel(current, { connected = false, denied = false, state = {}, daily = null, active = false } = {}) {
  const hostState = { ...app, ...state };
  const time = clock();
  const elements = new Map(), commands = [], copies = [], errors = [];
  function $(id) {
    if (!elements.has(id)) elements.set(id, {
      classList: { toggle() {} }, setAttribute(key, value) { this[key] = value; },
      removeAttribute(key) { delete this[key]; }, focus() {}, select() { this.selected = true; },
    });
    return elements.get(id);
  }
  const desktop = {
    version: app.version, wasLinked: connected,
    async host(verb) {
      commands.push(verb);
      if (verb === 'startupOn' || verb === 'startupOff') {
        hostState.startupCheck = verb === 'startupOn';
        hostState.startupConfigured = true;
      }
      return verb === 'state' ? { ...hostState } : { ok: true };
    },
  };
  vm.runInNewContext(source, {
    desktop, connected, $, label: (id, text) => { $(id).textContent = text; },
    navigator: { userAgent: agents[current], clipboard: { async writeText(text) {
      if (denied) throw Error('Clipboard permission denied');
      copies.push(text);
    } } },
    localStorage: { getItem: key => key === 'noki:daily' ? daily : null },
    window: new EventTarget(), s: { queue: active ? ['next'] : [], slots: {} },
    setTimeout:time.setTimeout, clearTimeout:time.clearTimeout,
    render() {}, toast() {}, problem(error) { errors.push(error.message); },
  });
  await settle();
  const expected = ['state'];
  if(connected)expected.push('link-'+current+'-'+app.version.replaceAll('.','_')+'-'+(active?'busy':'idle'));
  if(daily==='off' && state.startupConfigured===false)expected.push('startupOff','state');
  assert.deepEqual(commands, expected, 'setup must not launch a browser on page load');
  assert.deepEqual(copies, [], 'setup must not write to the clipboard on page load');
  commands.length = 0;
  async function click(id) {
    await $(id).onclick();
    await settle();
    assert.deepEqual(errors, []);
  }
  return { $, click, commands, copies, hostState, advance:time.advance, errors };
}

for (const [name, address] of [
  ['Chrome', 'chrome://extensions/'], ['Edge', 'edge://extensions/'],
  ['Firefox', 'about:debugging#/runtime/this-firefox'],
]) {
  test(name + ' setup copies the address and uses the selected browser’s install path', async () => {
    const { $, click, commands, copies } = await panel(name === 'Chrome' ? 'edge' : 'chrome');
    const firefox = name === 'Firefox';
    const launch = firefox ? 'firefoxDashboard' : name.toLowerCase();
    const file = firefox ? app.firefoxFolder + '\\manifest.json' : app.folder;
    await click('setup' + name);
    assert.deepEqual(commands, [launch]);
    assert.deepEqual(copies, [address]);
    assert.equal($('setupAddress').value, address);
    assert.equal($('connectorPath').value, file);
    assert.equal($('firefoxGuide').hidden, !firefox);
    assert.equal($('unpackedGuide').hidden, firefox);
    await click('copyFolder');
    await click('extensionPage');
    await click('openFolder');
    assert.deepEqual(copies, [address, file, address]);
    assert.deepEqual(commands, [launch, firefox ? 'firefoxFolder' : 'folder']);
  });
}

test('the current Chromium browser stays put while Firefox opens its temporary add-on manager', async () => {
  for (const name of ['Chrome', 'Edge', 'Firefox']) {
    const { click, commands, copies } = await panel(name.toLowerCase());
    await click('setup' + name);
    assert.deepEqual(commands, name === 'Firefox' ? ['firefox'] : []);
    assert.equal(copies.length, 1);
  }
});

test('switching back from Firefox restores the Chromium folder and copy target', async () => {
  const { $, click, commands, copies } = await panel('edge');
  await click('setupFirefox');
  await click('setupEdge');
  await click('copyFolder');
  await click('openFolder');
  assert.equal($('firefoxGuide').hidden, true);
  assert.deepEqual(commands, ['firefoxDashboard', 'folder']);
  assert.deepEqual(copies, ['about:debugging#/runtime/this-firefox', 'edge://extensions/', app.folder]);
});

test('connected users can reopen the setup guide without launching another browser', async () => {
  const { $, click, commands, copies } = await panel('edge', { connected: true });
  assert.equal($('connection').hidden, true);
  assert.equal($('browserSetup').hidden, false);
  await click('browserSetup');
  assert.equal($('connection').hidden, false);
  assert.equal($('browserSetup')['aria-expanded'], 'true');
  await click('browserSetup');
  assert.equal($('connection').hidden, true);
  assert.deepEqual(commands, []);
  assert.deepEqual(copies, []);
});

test('clipboard denial selects the address and connector path for manual copying', async () => {
  const { $, click, copies } = await panel('chrome', { denied: true });
  await click('setupChrome');
  assert.equal($('setupAddress').selected, true);
  await click('copyFolder');
  assert.equal($('connectorPath').selected, true);
  assert.deepEqual(copies, []);
});

test('the EXE owns startup checks and an older opt-out migrates only once', async () => {
  const { $, commands, hostState } = await panel('edge', {
    state: { startupConfigured: false, startupCheck: true }, daily: 'off'
  });
  assert.equal($('startupDesktop').checked, false);
  assert.equal(hostState.startupConfigured, true);
  $('startupDesktop').checked = true;
  await $('startupDesktop').onchange();
  assert.deepEqual(commands, ['startupOn', 'state']);
  assert.equal(hostState.startupCheck, true);
  const next = await panel('edge', { state: hostState, daily: 'off' });
  assert.equal(next.$('startupDesktop').checked, true);
});

test('the dashboard follows update progress through verification and restart', async () => {
  const { $, hostState, advance, commands } = await panel('chrome', {
    state: { status: 'updating', phase: 'downloading', percent: 61, latest: '0.4.3' }
  });
  assert.equal($('checkDesktop').disabled, true);
  assert.equal($('applyDesktop').hidden, true);
  assert.equal($('appProgress').hidden, false);
  assert.equal($('appProgress').value, 61);
  assert.match($('appStatus').textContent, /61%/);
  hostState.phase = 'verifying';
  await advance(650);
  assert.equal($('appProgress').value, undefined);
  assert.match($('appStatus').textContent, /Verifying/);
  hostState.phase = 'installing';
  await advance(650);
  assert.match($('appStatus').textContent, /reopen automatically/);
  Object.assign(hostState, { status: 'updated', phase: 'updated', latest: null, version: '0.4.3' });
  await advance(650);
  assert.equal($('appProgress').hidden, true);
  assert.equal($('checkDesktop').disabled, false);
  assert.equal($('installed').textContent, 'v0.4.3');
  assert.equal($('connection').hidden,true);
  await advance(1000);
  assert.equal($('connection').hidden,false);
  assert.deepEqual(commands,['state','state','state']);
});

test('the dashboard rejects an update while a search is queued', async () => {
  const { $, commands, errors } = await panel('firefox', {
    active: true, state: { status: 'checked', phase: 'checked', latest: '0.4.3' }
  });
  assert.equal($('applyDesktop').hidden, false);
  await $('applyDesktop').onclick();
  assert.deepEqual(commands, []);
  assert.deepEqual(errors, ['Use Stop all before updating.']);
});

// Load the real dashboard and connector panel together so both button states
// and the outgoing command guard are exercised, including connection races.
async function dashboard(browser, { installed='0.4.5', loaded='0.4.4', preview, hostReady, persistent=false, storage=new Map() }={}) {
  const time=clock();
  const elements=new Map(), requests=[], listeners={};
  const reports=[],reloads=[];
  const $=id=>{
    if(!elements.has(id))elements.set(id,{
      id, dataset:{}, value:'', classList:{toggle(){}}, addEventListener(){}, contains(){return false;},
      set textContent(text){this.text=String(text);}, get textContent(){return this.text??'';},
      showModal(){this.open=true;}, close(){this.open=false;},
      closest(selector){
        if(selector==='[data-cmd]' && this.dataset.cmd)return this;
        if(selector==='[data-id]' && this.dataset.id)return this;
        return null;
      },
      setAttribute(key,value){
        if(key.startsWith('data-'))this.dataset[key.slice(5)]=String(value);
        this[key]=String(value);
      },
      removeAttribute(key){
        if(key.startsWith('data-'))delete this.dataset[key.slice(5)];
        delete this[key];
      }
    });
    return elements.get(id);
  };
  for(const [tag,id] of html.matchAll(/<button\b[^>]*\bid="([^"]+)"[^>]*>/g)){
    for(const [,key,value] of tag.matchAll(/\s(data-cmd|role|aria-checked)="([^"]+)"/g))$(id).setAttribute(key,value);
    $(id).hidden=/\shidden\b/.test(tag);
  }
  const click=(id,isTrusted=true)=>listeners.click({target:$(id),isTrusted});
  const host={version:installed,status:'idle',startupConfigured:true};
  const desktop={
    persistent,
    start(status,snapshot){this.status=status;this.snapshot=snapshot;},
    async host(verb){
      if(verb.startsWith('link-')){
        reports.push(verb);
        return {ok:true,version:host.version};
      }
      assert.equal(verb,'state');if(hostReady)await hostReady();return {...host};
    },
    async call(cmd){
      if(cmd.type==='get')return {state};
      requests.push(cmd);
    }
  };
  const context=vm.createContext({
    NokiDesktop:desktop,window:new EventTarget(),CustomEvent,TextEncoder,
    navigator:{userAgent:agents[browser]},setTimeout:time.setTimeout,clearTimeout:time.clearTimeout,setInterval(){},
    document:{getElementById:$,querySelectorAll:()=>[],querySelector:()=>null,
      addEventListener(name,callback){listeners[name]=callback;}},
    location:{reload(){reloads.push('reload');}},
    sessionStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},
    localStorage:{getItem:key=>key==='preview'?JSON.stringify(preview):null,removeItem(){}}
  });
  const load=file=>vm.runInContext(readFileSync(join(__dirname,'..',file),'utf8'),context,{filename:file});
  load('engine.js');
  load('backup.js');
  const state=context.TradeEngine.blank();
  state.presets=['a','b'].map(id=>({id,name:id,league:'Example',price:{currency:''},url:'https://pathofexile2.com/trade/search/poe2/Example/'+id}));
  load('desk.js');
  load('desktop-panel.js');
  if(loaded)await desktop.status(true,loaded);
  await settle();
  return {$,desktop,host,requests,reports,reloads,state,click,call:context.call,advance:time.advance};
}

test('dashboard reports minimal connector status only while connected',async()=>{
  const {desktop,reports,state,advance}=await dashboard('edge',{loaded:null,installed:'0.5.0'});
  await advance(20000);
  assert.deepEqual(reports,[]);
  await desktop.status(true,'0.5.0');
  assert.deepEqual(reports,['link-edge-0_5_0-idle']);
  state.queue.push('a');
  await advance(10000);
  assert.equal(reports.at(-1),'link-edge-0_5_0-busy');
  state.queue=[];
  state.slots.a=liveSlot();
  await advance(10000);
  assert.equal(reports.at(-1),'link-edge-0_5_0-busy');
  await desktop.status(false);
  await advance(45000);
  assert.equal(reports.length,3);
  await desktop.status(true,'malformed');
  await advance(10000);
  assert.equal(reports.length,3);
});

for(const browser of ['chrome','edge']){
  test(browser+' refreshes an older idle connector once across a dashboard reload',async()=>{
    const opts={installed:'0.10.0',loaded:'0.9.0',storage:new Map()};
    const {requests,advance,reloads}=await dashboard(browser,opts);
    await advance(1499);
    assert.deepEqual(requests,[]);
    await advance(1);
    assert.deepEqual(requests.map(r=>r.type),['reloadConnector']);
    await advance(1400);
    assert.deepEqual(reloads,['reload']);
    const retry=await dashboard(browser,opts);
    await retry.advance(30000);
    assert.deepEqual(retry.requests,[]);
    assert.deepEqual(retry.reloads,[]);
    await retry.$('reloadBridge').onclick();
    assert.deepEqual(retry.requests.map(r=>r.type),['reloadConnector']);
  });
}

test('auto refresh waits for idle searches, honors worker veto and never downgrades',async()=>{
  const {desktop,state,requests,advance,reloads}=await dashboard('chrome');
  state.queue=['a'];
  await advance(12000);
  assert.deepEqual(requests,[]);
  state.queue=[];
  state.slots.a=liveSlot();
  await advance(10000);
  assert.deepEqual(requests,[]);
  state.slots={};
  const calls=[];
  desktop.call=async cmd=>{calls.push(cmd.type);throw Error('Search started in another tab.');};
  await advance(30000);
  assert.deepEqual(calls,['reloadConnector']);
  assert.deepEqual(reloads,[]);
  const newer=await dashboard('edge',{loaded:'1.0.0'});
  await newer.advance(30000);
  assert.deepEqual(newer.requests,[]);
  assert.equal(newer.$('reloadBridge').hidden,true);
  assert.equal(newer.$('connectionName').textContent,'Update Noki Trader');
});

test('Firefox distinguishes signed installs and never automatically reloads a temporary or signed extension',async()=>{
  for(const persistent of [false,true]){
    const {$,reports,advance,requests,reloads}=await dashboard('firefox',{persistent});
    await advance(25000);
    assert.equal(reports.length,3);
    assert.ok(reports.every(r=>r==='link-firefox-0_4_4-idle'+(persistent?'-signed':'')));
    assert.deepEqual(requests,[]);
    assert.deepEqual(reloads,[]);
    assert.equal($('reloadBridge').hidden,persistent);
    if(persistent)assert.match($('connectionText').textContent,/Firefox Add-ons Manager.*PoeNoki.*Browser/);
  }
});

test('missing connector opens first-time setup after a grace period and respects dismissal',async()=>{
  const {$,advance,desktop}=await dashboard('chrome',{loaded:null});
  assert.equal($('browserSetup').hidden,false);
  assert.equal($('connection').hidden,true);
  await advance(2300);
  assert.equal($('connection').hidden,true);
  await advance(300);
  assert.equal($('connection').hidden,false);
  assert.equal($('connectGuide').hidden,false);
  assert.equal($('browserSetup')['aria-expanded'],'true');
  $('browserSetup').onclick();
  await desktop.checkVersion();
  await advance(5000);
  assert.equal($('connection').hidden,true);
});

test('a slow Windows version check leaves setup closed and a failed one shows recovery',async()=>{
  const ready=Promise.withResolvers();
  const {$,advance}=await dashboard('firefox',{loaded:'0.4.5',hostReady:()=>ready.promise});
  assert.equal($('connection').hidden,true);
  assert.equal($('startAll').disabled,true);
  await advance(1100);
  ready.resolve();
  await settle();
  await advance(3000);
  assert.equal($('connection').hidden,true);
  assert.equal($('startAll').disabled,false);
  const failed=await dashboard('chrome',{hostReady:async()=>{throw Error('offline');}});
  assert.equal(failed.$('connection').hidden,false);
  assert.match(failed.$('connectionText').textContent,/Start NokiTrader/);
  assert.equal(failed.$('startAll').disabled,true);
});

for(const browser of ['chrome','firefox']){
  test(browser+' keeps setup and the watchlist stable during startup and brief reconnects',async()=>{
    const {$,desktop,state,advance,call}=await dashboard(browser,{loaded:null});
    await advance(1200);
    assert.equal($('connection').hidden,true);
    await desktop.status(true,'0.4.5');
    const alert=$('alerts').innerHTML;
    state.armed=true;
    desktop.snapshot(state);
    for(const open of [false,true]){
      if(open)$('browserSetup').onclick();
      const versionText=$('connectionText').textContent;
      await desktop.status(false);
      assert.equal($('startAll').disabled,true);
      assert.equal($('armTravel').disabled,true);
      assert.equal($('travelPanel').hidden,false);
      assert.equal($('alerts').innerHTML,alert);
      await assert.rejects(call({type:'startAll'}),/reconnect/);
      await advance(1600);
      assert.equal($('browserSetup').hidden,false);
      assert.equal($('connection').hidden,!open);
      assert.equal($('connectionText').textContent,versionText);
      await desktop.status(true,'0.4.5');
      await advance(3000);
      assert.equal($('connection').hidden,!open);
      assert.equal($('browserSetup')['aria-expanded'],String(open));
      assert.equal($('startAll').disabled,false);
    }
  });

  test(browser+' shows compact recovery for a sustained outage and ignores a late old response',async()=>{
    const {$,desktop,state,advance}=await dashboard(browser,{loaded:'0.4.5'});
    const old=Promise.withResolvers(), call=desktop.call;
    desktop.call=()=>old.promise;
    const delayed=desktop.status(true,'0.4.4');
    await desktop.status(false);
    await advance(3000);
    assert.equal($('connection').hidden,false);
    assert.equal($('connectGuide').hidden,true);
    assert.match($('connectionName').textContent,/Reconnect/);
    desktop.call=call;
    await desktop.status(true,'0.4.5');
    old.resolve({state:{...state,presets:[]}});
    await delayed;
    assert.equal($('connection').hidden,true);
    assert.equal($('startAll').disabled,false);
    assert.equal(desktop.version,'0.4.5');
  });
}

for(const browser of ['chrome','firefox']){
  test(browser+' blocks mismatched starts and leaves Stop and connector refresh available',async()=>{
    const {$,desktop,requests,state,call}=await dashboard(browser);
    assert.equal($('connection').hidden,false);
    assert.match($('connectionText').textContent,/v0\.4\.4.*v0\.4\.5/);
    assert.equal($('startAll').disabled,true);
    assert.match($('rows').innerHTML,/data-cmd="start"[^>]*disabled/);
    assert.equal($('reloadBridge').hidden,false);
    for(const type of ['start','startAll','retryIndividual','resume']){
      await assert.rejects(call({type,id:'a'}),/Refresh the browser connector/);
    }
    state.settings.packed=true;
    state.errors.a='Trade host could not load.';
    desktop.snapshot(state);
    assert.match($('alerts').innerHTML,/data-cmd="retryIndividual" disabled/);
    state.errors={};
    state.slots.a={status:'waiting',since:Date.now(),passed:0,skipped:0};
    state.held=true;
    desktop.snapshot(state);
    assert.match($('alerts').innerHTML,/data-cmd="resume" disabled/);
    assert.doesNotMatch($('rows').innerHTML,/data-cmd="stop"[^>]*disabled/);
    assert.equal($('stopAll').disabled,false);
    await assert.rejects(call({type:'save',id:'a'}),/Refresh the browser connector/);
    assert.deepEqual(requests,[]);
    await call({type:'stop',id:'a'});
    await call({type:'stopAll'});
    state.slots={};
    desktop.snapshot(state);
    await $('reloadBridge').onclick();
    assert.deepEqual(requests.map(cmd=>cmd.type),['stop','stopAll','reloadConnector']);
    await desktop.status(true,'0.4.5');
    assert.equal($('startAll').disabled,false);
    await $('browserSetup').onclick();
    assert.match($('connectionText').textContent,/Connector v0\.4\.5/);
    await call({type:'start',id:'a'});
    assert.equal(requests.at(-1).type,'start');
  });
}

test('an already-open dashboard checks the local EXE again before starting',async()=>{
  const {$,host,requests,call}=await dashboard('chrome',{loaded:'0.4.5'});
  assert.equal($('startAll').disabled,false);
  host.version='0.4.6';
  await assert.rejects(call({type:'startAll'}),/Refresh the browser connector/);
  assert.equal($('startAll').disabled,true);
  assert.match($('connectionText').textContent,/v0\.4\.5.*v0\.4\.6/);
  assert.deepEqual(requests,[]);
});

test('the preview migration keeps older limits without restoring the one-tab default',async()=>{
  const preview={presets:[],settings:{packed:true,cap:8,spacing:4000}};
  for(const modern of [false,true]){
    const {requests}=await dashboard('firefox',{loaded:'0.4.5',preview:modern?{...preview,tabModeVersion:1}:preview});
    const [restore]=requests;
    assert.equal(restore.type,'restore');
    const {settings}=JSON.parse(restore.text);
    assert.equal(settings.packed,modern);
    assert.equal(settings.cap,8);
    assert.equal(settings.spacing,4000);
  }
});

test('the Arm dialog keeps explicit consent without a separate site warning',()=>{
  const dialog=html.match(/<dialog id="armDialog"[^>]*>[\s\S]*?<\/dialog>/)?.[0];
  assert.ok(dialog);
  assert.doesNotMatch(dialog,/GGG|terms-of-use|risk your account|class="risk"/i);
  assert.match(dialog,/id="armNow"[^>]*data-cmd="confirmArm"/);
  assert.match(dialog,/id="armOnStart"/);
  assert.match(dialog,/data-cmd="close"/);
});

const liveSlot=()=>({status:'live',since:Date.now(),passed:0,skipped:0,grabberAt:Date.now()});
for(const browser of ['chrome','firefox']){
  test(browser+' requires trusted confirmation and switching off leaves the searches open',async()=>{
    const {$,desktop,requests,state,click}=await dashboard(browser,{loaded:'0.4.6',installed:'0.4.6'});
    state.auth='signedIn';
    state.slots.a=liveSlot();
    desktop.snapshot(state);
    assert.equal($('armTravel').role,'switch');
    assert.equal($('armTravel')['aria-checked'],'false');
    assert.equal($('armValue').textContent,'Off');
    assert.equal($('armedState').textContent,'Off');
    await click('armNow');
    await click('armTravel',false);
    assert.ok(!$('armDialog').open);
    await click('armTravel');
    assert.equal($('armDialog').open,true);
    await click('armNow',false);
    assert.deepEqual(requests,[]);
    assert.equal($('armDialog').open,true);
    $('armOnStart').checked=true;
    await click('armNow');
    assert.equal($('armDialog').open,false);
    assert.deepEqual(structuredClone(requests),[{type:'arm',on:true,remember:true}]);
    await click('armNow');
    for(const armed of [true,false]){
      Object.assign(state,{armed,armOnStart:true});
      desktop.snapshot(state);
      assert.equal($('armTravel')['aria-checked'],'true');
      assert.equal($('armValue').textContent,'On');
      await click('armTravel');
      assert.ok(!$('armDialog').open);
    }
    // Disarm and disable auto-arm each send exactly one preference change.
    assert.deepEqual(structuredClone(requests.slice(1)),[{type:'arm',on:false},{type:'arm',on:false}]);
    state.armOnStart=false;
    desktop.snapshot(state);
    assert.equal($('armTravel')['aria-checked'],'false');
    assert.equal($('armedState').textContent,'Off');
    assert.equal($('nLive').textContent,'1');
  });

  test(browser+' links the first blocked live tab and requires a fresh acknowledgement for Armed',async()=>{
    const {$,desktop,requests,state,click}=await dashboard(browser,{loaded:'0.4.6',installed:'0.4.6'});
    Object.assign(state,{auth:'signedIn',armed:true});
    state.slots.a={...liveSlot(),grabber:true,allowed:false,linkedArm:true};
    state.slots.b=liveSlot();
    desktop.snapshot(state);
    assert.equal($('armTravel')['aria-checked'],'true');
    assert.equal($('armedState').textContent,'Needs link');
    assert.equal($('linkGrabber').hidden,false);
    assert.equal($('linkGrabber').dataset.cmd,'view');
    assert.equal($('linkGrabber').dataset.id,'a');
    assert.equal($('linkedCount').textContent,'0 / 2');
    assert.match($('travelHint').textContent,/Settings.*Allow Noki Trader to arm/i);
    state.slots.a.quickToggle=true;
    desktop.snapshot(state);
    assert.match($('travelHint').textContent,/switch Noki on.*Grabber bar/i);
    assert.doesNotMatch($('travelHint').textContent,/Settings/i);
    assert.equal($('armedState').textContent,'Needs link');
    assert.equal($('linkGrabber').textContent,'Link on Trade');
    await click('linkGrabber');
    Object.assign(state.slots.a,{allowed:true,linkedArm:true});
    desktop.snapshot(state);
    assert.equal($('armedState').textContent,'Partial');
    assert.equal($('linkedCount').textContent,'1 / 2');
    assert.match($('travelHint').textContent,/Tampermonkey/i);
    assert.equal($('linkGrabber').hidden,false);
    assert.equal($('linkGrabber').dataset.id,'b');
    await click('linkGrabber');
    assert.deepEqual(structuredClone(requests),[{type:'view',id:'a'},{type:'view',id:'b'}]);
    Object.assign(state.slots.b,{grabber:true,allowed:true,linkedArm:false});
    desktop.snapshot(state);
    assert.notEqual($('armedState').textContent,'Armed');
    Object.assign(state.slots.b,{linkedArm:true,grabberAt:Date.now()-120000});
    desktop.snapshot(state);
    assert.notEqual($('armedState').textContent,'Armed');
    state.slots.b.grabberAt=Date.now();
    desktop.snapshot(state);
    assert.equal($('armedState').textContent,'Armed');
    assert.equal($('linkGrabber').hidden,true);
    assert.equal($('linkedCount').textContent,'2 / 2');
    assert.equal($('nLive').textContent,'2');
  });
}
