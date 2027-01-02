'use strict';
// Firefox loads these in order via background.scripts. Chromium uses a service worker.
if (typeof importScripts === 'function') importScripts('links.js', 'engine.js', 'backup.js');
const firefox = typeof browser !== 'undefined' && browser.runtime.getURL('').startsWith('moz-extension:');
const ext = firefox ? browser : chrome;
const E = TradeEngine;
const home = ext.runtime.getURL('dashboard.html');
const panelUrl = home + '?panel=1';
const trade = 'https://pathofexile2.com/trade/search/poe2';
const hosts = ext.runtime.getManifest().host_permissions.filter(h=>h.startsWith('https://'));
const desktopOrigin='http://127.0.0.1:47853';
const desktopPorts=new Map();
const desktopDocuments=new WeakMap();
const canGroup = !!(ext.tabs.group && ext.tabGroups?.get && ext.tabGroups?.update);
const localPage=url=>url===desktopOrigin+'/' || url===desktopOrigin+'/dashboard.html';
const anchor=t=>validHome(t.url) || (localPage(t.url)&&desktopPorts.has(t.id));
const tradeTabs = () => ext.tabs.query({url: hosts});
const readTab = id => ext.tabs.get(id).catch(() => null);
const route = url => { try { return TradeLinks.route(url); } catch { return null; } };
const tabUrl = tab => tab?.pendingUrl || tab?.url;
const owner = (s,tab) => Object.keys(s.slots).find(id => s.slots[id].tab === tab);
const isLive = url => /\/live\/?(?:[?#]|$)|[?&]live=(?:true|1)(?:[&#]|$)/i.test(url || '');
const same = (p,url) => p && p.liveUrl === route(url)?.liveUrl;
function awaitingSearch(slot) {
  return slot && !slot.frameKey && slot.status==='waiting' && slot.activateBy>Date.now();
}
// Keep the reservation during Trade's initial navigation, including a brief
// league landing when switching Live on. This never authorizes a control.
function starting(p,slot,url) {
  if(!p || !slot || slot.frameKey || (!awaitingSearch(slot) &&
    !(slot.status==='connecting' && Date.now()-slot.since<20000)))return false;
  if(!url || url==='about:blank')return !slot.document;
  const page=TradeLinks.landing(url);
  return !!page && !page.hash && (!page.league || page.league===route(p.liveUrl)?.league);
}
function provisional(p,slot,tab) {
  if(!p || !awaitingSearch(slot) || !(tab.status==='loading' || tab.pendingUrl))return false;
  const pending=route(tabUrl(tab));
  return !!pending && pending.league===route(p.liveUrl)?.league;
}
const unverified='Trader could not verify the loaded search. Your saved filters are unchanged.';
// Keep a rewritten URL only on this running tab or frame. Never replace the saved
// preset or trust a different search just because its league or title matches.
function knownSearch(p,slot,url) {
  const current=route(url);
  return !!(p && current && (current.liveUrl===p.liveUrl || current.liveUrl===slot.resolvedLiveUrl));
}
async function verifySearch(p,slot,url) {
  const current=route(url);
  if(!p || !current || !slot)return false;
  if(current.liveUrl===p.liveUrl){delete slot.resolvedLiveUrl;return true;}
  if(current.liveUrl===slot.resolvedLiveUrl)return true;
  if(!await TradeLinks.equivalent(p.liveUrl,url))return false;
  slot.resolvedLiveUrl=current.liveUrl;
  return true;
}
const verifyDirect=(p,slot,url)=>!slot?.frameKey && verifySearch(p,slot,url);
async function countExternal(s, tabs) {
  if (!tabs) tabs = await tradeTabs();
  s.external = tabs.filter(t=>!owner(s,t.id) && isLive(tabUrl(t)) && route(tabUrl(t))).length;
}
const validHome = url => url?.split('#')[0] === home;
const official = url => /^https:\/\/(?:www\.)?pathofexile2?\.com\//i.test(url || '');
const api = hosts.flatMap(h => ['api/trade/*','api/trade2/*'].map(path => h.slice(0,-1) + path));
// Prefer a browser-issued document ID. Older Firefox versions lack it; bind
// both directions to a UUID created in the isolated top-level content script.
function documentKey(sender, msg) {
  if (sender.documentId) return sender.documentId;
  if (firefox && typeof msg?.docNonce === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(msg.docNonce))
    return 'nonce:' + msg.docNonce;
  return '';
}
function toDocument(tab, key, msg, frameId=0) {
  if (firefox && key?.startsWith('nonce:'))
    return ext.tabs.sendMessage(tab, {...msg,docNonce:key.slice(6)}, {frameId});
  return ext.tabs.sendMessage(tab, msg, key ? {documentId:key} : {frameId:0});
}
async function bounded(work,ms=2500) {
  let timeout;
  try {
    return await Promise.race([work,new Promise((_,reject)=>{
      timeout=setTimeout(()=>reject(Error('Trade host did not respond. Check the Trade tab.')),ms);
    })]);
  } finally { clearTimeout(timeout); }
}
const resultConfig = (tab,cfg,key,frame) => bounded(toDocument(tab,key,{type:'config',cfg},frame),1300).catch(() => {});
const compact = async (group) => {
  if (group == null || !canGroup) return;
  const tabs = await ext.tabs.query({groupId: group}).catch(()=>[]);
  if (tabs.length && !tabs.some(t=>t.active)) await ext.tabGroups.update(group,{collapsed:true}).catch(()=>{});
};
async function activate(tab) {
  if (canGroup && tab.groupId >= 0) await ext.tabGroups.update(tab.groupId,{collapsed:false}).catch(()=>{});
  await ext.tabs.update(tab.id,{active:true});
}
async function showHome(windowId) {
  const tabs=await ext.tabs.query({windowId});
  const tab = tabs.find(t=>localPage(t.url)&&desktopPorts.has(t.id)) || tabs.find(t=>validHome(t.url));
  if (tab) await activate(tab);
  else await ext.tabs.create({windowId,url:home});
}
// One real Trade document per live preset. Only the top-level container can
// manage its own same-origin frames. The tab and the frame both have to match.
const hubUrl=(key,league)=>trade+'/'+encodeURIComponent(league)+'#noki-host-'+key;
const hostError='The shared Trade tab left its league page. Restart the search or use individual tabs in Adjust limits.';
const signIn=url=>/^https:\/\/(?:www\.)?pathofexile2?\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:(?:account\/)?(?:login|sign-in)|oauth\/authorize)(?:[/?#]|$)/i.test(url||'');
// Browser tab events can be queued while the host is starting. Check the
// current tab and the original document before treating one as a navigation.
function hostRoute(hub,tab,probe=false){
  const url=tabUrl(tab);
  if(!hub || hub.tab!==tab?.id || !url?.startsWith(trade))return false;
  const route=TradeLinks.landing(url);
  return !!route && route.league===(hub.league||'') &&
    (route.hash==='#noki-host-'+hub.key || (probe && !route.hash));
}
const newKey=()=>crypto.randomUUID().replaceAll('-','');
const hubMatch=(s,t)=>hostRoute(s.hub,t);
const slotsFor=(s,tab)=>Object.keys(s.slots).filter(id=>s.slots[id].tab===tab);
async function hubMessage(hub,type,fields={}) {
  const answer=await bounded(ext.tabs.sendMessage(hub.tab,{type,hostKey:hub.key,...fields},{frameId:0}));
  if(!answer?.ok)throw Error(answer?.error||'Trade host unavailable. Check the Trade page.');
  return answer;
}
// Only an isolated host that started with this key can restore a stripped
// fragment. Never assign ownership to an arbitrary unmarked Trade document.
async function confirmHost(s,t,checkFrames=false){
  if(!checkFrames && hubMatch(s,t))return true;
  if(!hostRoute(s.hub,t,true))return false;
  try{
    const {keys}=await hubMessage(s.hub,'hostPing');
    const present=new Set(keys);
    if(!slotsFor(s,t.id).every(id=>present.has(s.slots[id].frameKey)))return false;
    return hubMatch(s,await readTab(t.id));
  }catch{return false;}
}
async function openPacked(p,s) {
  let hub=s.hub;
  const current=hub&&await readTab(hub.tab);
  if(current?.discarded || current?.frozen){
    suspended(s,current.id);
    throw Error('Trade tab is sleeping. Check it before resuming.');
  }
  if(!await confirmHost(s,current)){
    if(Object.values(s.slots).some(slot=>slot.frameKey)) throw Error('Trade host was closed. Check the watchlist.');
    const key=newKey(), league=TradeLinks.route(p.liveUrl).league;
    const tab=await ext.tabs.create({windowId:s.windowId,active:false,url:hubUrl(key,league)});
    hub=s.hub={tab:tab.id,key,league};
    const deadline=Date.now()+10000;
    for(let i=0;;i++){
      try{await hubMessage(hub,'hostPing');break;}
      catch{
        const current=await readTab(hub.tab);
        if(signIn(tabUrl(current))){
          s.auth='signedOut';
          s.armed=false;
          s.armSince=0;
          delete s.hub;
          s.held=true;
          return null;
        }
        if(!current || i>=50 || Date.now()>=deadline || (tabUrl(current)&&tabUrl(current)!=='about:blank'&&!hostRoute(hub,current,true))){
          if(hubMatch(s,current))await ext.tabs.remove(hub.tab).catch(()=>{});
          delete s.hub;
          throw Error('Trade host could not load. Check sign-in or switch to individual tabs.');
        }
        await new Promise(resolve=>setTimeout(resolve,200));
      }
    }
  }
  const frameKey=newKey();
  try{
    await hubMessage(hub,'hostAdd',{frameKey,name:p.name,url:p.liveUrl.slice(0,-5)});
  } catch(err){
    s.armed=false;
    s.armSince=0;
    if(!slotsFor(s,hub.tab).length && hubMatch(s,await readTab(hub.tab))){
      await ext.tabs.remove(hub.tab).catch(()=>{});
      delete s.hub;
    }
    throw err;
  }
  return {id:hub.tab,frameKey,groupId:null,control:true};
}
function suspended(s,tab) {
  s.held=true;
  s.armed=false;
  s.armSince=0;
  for(const id of slotsFor(s,tab)){
    Object.assign(s.slots[id],{status:'closed',activateBy:0,linkedArm:false,grabberAt:0});
    s.errors[id]='Trade tab is unavailable. Check it before resuming.';
  }
}
function lostHub(s,tab,reason) {
  if(s.hub?.tab!==tab)return;
  for(const id of slotsFor(s,tab)){
    disarmPage(s.slots[id]);
    E.forget(s,id);
    s.errors[id]=reason;
  }
  delete s.hub;
  s.armed=false;
  s.armSince=0;
  if(s.queue.length)s.held=true;
}
async function closeEmptyHost(hub) {
  if(!hub || !hostRoute(hub,await readTab(hub.tab),true))return;
  const check=await hubMessage(hub,'hostPing');
  if(check.keys?.length===0 && hostRoute(hub,await readTab(hub.tab)))await ext.tabs.remove(hub.tab);
}
async function closePacked(slot,p,t,bulk) {
  const hub=cache?.hub;
  if(!hostRoute(hub,t,true))return;
  if(!bulk)disarmPage(slot);
  await press(slot,p,false);
  await hubMessage(hub,'hostRemove',{frameKey:slot.frameKey});
  if(!bulk)await closeEmptyHost(hub);
}
function disarmPage(slot) {
  if(slot.document)resultConfig(slot.tab,{managed:true,prepare:false,armed:false,until:Number.MAX_SAFE_INTEGER},slot.document,slot.frameId);
}
function slotConfig(s,slot) {
  const config=E.config(s);
  if(s.auth==='signedOut' || s.held)config.until=Number.MAX_SAFE_INTEGER;
  const allowed=s.armed && !s.limited && !s.held && s.auth!=='signedOut';
  config.prepare=!!(allowed && ['waiting','connecting'].includes(slot.status));
  config.armed=!!(allowed && slot.status==='live' && s.auth==='signedIn');
  return config;
}
function sendConfig(s,slot) {
  if(slot.document)return resultConfig(slot.tab,slotConfig(s,slot),slot.document,slot.frameId);
}

// Only a managed document receives the narrowly scoped click request.
async function press(slot,p,target) {
  if (!slot.document) return 'missing';
  const deadline=Date.now()+(target?1200:400);
  let timer;
  try {
    const acknowledgement=toDocument(slot.tab,slot.document,
      {type:'liveControl',target,liveUrl:slot.resolvedLiveUrl||p.liveUrl,deadline},slot.frameId);
    return await Promise.race([acknowledgement,new Promise(resolve=>{
      timer=setTimeout(()=>resolve('timeout'),target?1250:450);
    })]);
  } catch { return 'missing'; }
  finally { clearTimeout(timer); }
}
const adapter = {
  now: () => Date.now(),
  async open(p,s) {
    if (!Number.isInteger(s.windowId) || !(await ext.tabs.query({windowId:s.windowId})).some(anchor))
      throw Error('Open the dashboard in this window to continue.');
    const open = await tradeTabs();
    await countExternal(s,open);
    if (Object.keys(s.slots).length + s.external >= s.settings.cap) return null;
    const existing = open.find(t=>isLive(tabUrl(t)) && same(p,tabUrl(t)));
    if (existing) throw Object.assign(Error('Already open on Trade. Close the original live page before starting here.'),{duplicate:true});
    if(s.settings.packed)return openPacked(p,s);
    // Load the search itself in the top frame. This keeps its filters and
    // lets existing userscripts mount exactly as on a manually opened link.
    const target=TradeLinks.route(p.url);
    if(target.liveUrl!==p.liveUrl)throw Error('This preset needs to be saved again before starting.');
    const t = await ext.tabs.create({windowId:s.windowId,active:false,url:target.liveUrl.slice(0,-'/live'.length)});
    const page={id:t.id,groupId:null,control:true};
    if (!canGroup) return page;
    try {
      let groupId;
      if (s.group != null) {
        const group = await ext.tabGroups.get(s.group).catch(()=>null);
        if (group?.windowId === t.windowId) groupId = group.id;
      }
      const id = await ext.tabs.group({tabIds:[t.id],...(groupId == null ? {createProperties:{windowId:t.windowId}} : {groupId})});
      page.groupId=id;
      if (groupId == null) await ext.tabGroups.update(id,{title:'Trade',color:'cyan'}).catch(()=>{});
      await compact(id);
    } catch {
      // Tab groups are cosmetic. A browser can reject the grouping operation
      // while a tab is moving or loading. Keep the original tab and its lease.
      if(page.groupId==null)page.groupId=s.group ?? null;
    }
    return page;
  },
  async close(slot,p,bulk=false) {
    const t = await readTab(slot.tab);
    if (!t) return;
    if(slot.frameKey)return closePacked(slot,p,t,bulk);
    // A tab reused by the user is no longer ours. Never close a whole group.
    if (!await verifyDirect(p,slot,tabUrl(t))) { await resultConfig(t.id,{managed:false}); return; }
    if(!bulk)disarmPage(slot);
    await press(slot,p,false);
    const after=await readTab(t.id);
    if (!after || !knownSearch(p,slot,tabUrl(after))) return;
    await ext.tabs.remove(t.id).catch(async () => {
      if (await readTab(t.id)) throw Error('Could not stop a search. Try Stop again.');
    });
  }
};
let timer, scheduled = 0, cache, serial = Promise.resolve();
async function state() {
  if (!cache) {
    const [{saved}, {runtime}] = await Promise.all([ext.storage.local.get('saved'),ext.storage.session.get('runtime')]);
    const {tabModeVersion,...data}=saved||{};
    const loaded=Object.assign(E.blank(),data,runtime);
    loaded.settings=E.readSettings(loaded.settings);
    // Old builds wrote packed:true even when the user never chose a mode.
    // Migrate once while idle. Preserve active hosts and subsequent choices.
    if(saved && !tabModeVersion && !loaded.queue.length && !Object.keys(loaded.slots).length) {
      loaded.settings.packed=false;
      await ext.storage.local.set({saved:durable(loaded)});
    }
    cache=loaded;
  }
  return cache;
}
function schedule(s) {
  const due = E.gate(s) === 'ready' ? Math.max(1,E.launchAt(s)) : 0;
  if (scheduled === due) return;
  clearTimeout(timer);
  scheduled = due;
  if (!due) { ext.alarms.clear('trade-start'); return; }
  const delay = Math.max(0,due - Date.now());
  timer = setTimeout(() => { scheduled = 0; enqueue(s => E.tick(s,adapter)); }, delay);
  // If Chromium suspends the worker it can start late, never in a burst.
  ext.alarms.create('trade-start',{when:Math.max(due,Date.now()+30000)});
}
const durable = s => (({presets,settings,limited,retryAt,nextAt,pressureUntil,armOnStart}) =>
  ({presets,settings,limited,retryAt,nextAt,pressureUntil,armOnStart,tabModeVersion:1}))(s);
function sessionState(s) {
  const runtime={...s};
  for (const k in durable(s)) delete runtime[k];
  return runtime;
}
function expireLinks(s) {
  const now=Date.now();
  for(const slot of Object.values(s.slots)){
    if(slot.linkedArm && (!slot.grabberAt || now-slot.grabberAt>=110000 || !slotConfig(s,slot).armed))slot.linkedArm=false;
  }
}
// Keep document IDs and isolated-world nonces out of dashboard messages.
function dashboardState(s) {
  const slots = Object.fromEntries(Object.entries(s.slots).map(([id,{document,frameKey,frameId,resolvedLiveUrl,...rest}])=>[id,rest]));
  const {hub,...state}=s;
  return {...state,slots};
}
// Large watchlists can produce many reports in the same instant.
let paintTimer;
function publish() {
  clearTimeout(paintTimer);
  paintTimer=0;
  const snapshot={type:'snapshot',state:dashboardState(cache)};
  ext.runtime.sendMessage(snapshot).catch(()=>{});
  for(const port of desktopPorts.values()){
    try{port.postMessage(snapshot);}catch{}
  }
}
// Counters are cumulative. Keep the latest counter and lease receipt per
// document. Flush before other operations. Rate and travel holds bypass this.
let reports=new Map(), reportTimer, badge;
function flushReports() {
  if(!reports.size)return;
  const pending=reports;
  reports=new Map();
  clearTimeout(reportTimer);
  reportTimer=0;
  transaction(async s=>{
    const reads=new Map();
    for(const {id,c,sender,at} of pending.values()){
      const slot=s.slots[id];
      if(!slot || slot.document!==documentKey(sender,c) ||
          (slot.status!=='live' && !(c.type==='feed' && slot.status==='connecting')))continue;
      if(!reads.has(sender.tab.id))reads.set(sender.tab.id,readTab(sender.tab.id));
      await content(s,c,sender,at,await reads.get(sender.tab.id));
    }
  },true).catch(()=>{});
}
function enqueue(operation,telemetry=false) {
  flushReports();
  return transaction(operation,telemetry);
}
function transaction(operation,telemetry=false) {
  const work = serial.then(async () => {
    const prev = await state();
    // Reports can change runtime, rate and authorisation flags, never presets.
    const s = telemetry ? {...prev,...structuredClone(sessionState(prev))} : structuredClone(prev);
    expireLinks(s);
    const value = await operation(s);
    expireLinks(s);
    const saved = durable(s);
    const runtime = sessionState(s);
    const changed = telemetry ? prev.limited!==s.limited || prev.retryAt!==s.retryAt :
      JSON.stringify(durable(prev)) !== JSON.stringify(saved);
    const runtimeChanged = (!!prev.hub!==!!s.hub) || Object.keys(runtime).some(k => JSON.stringify(prev[k]) !== JSON.stringify(s[k]));
    if (changed) await ext.storage.local.set({saved});
    if (runtimeChanged) await ext.storage.session.set({runtime});
    cache = s;
    schedule(s);
    if (changed || runtimeChanged) {
      if(s.armed!==prev.armed){
        if(s.armed)ext.alarms.create('noki-lease',{periodInMinutes:1});
        else ext.alarms.clear('noki-lease');
      }
      const changedConfig=JSON.stringify(E.config(s))!==JSON.stringify(E.config(prev)) || s.auth!==prev.auth || s.held!==prev.held;
      for(const [id,slot] of Object.entries(s.slots)){
        if(changedConfig || slot.status!==prev.slots[id]?.status) sendConfig(s,slot);
      }
      const n = Object.values(s.slots).filter(x=>x.status==='live').length;
      const label=s.limited?'!':n?String(n):'';
      if(badge!==label){
        ext.action.setBadgeBackgroundColor({color:s.limited?'#b45d36':'#16624c'});
        ext.action.setBadgeText({text:label});
        badge=label;
      }
      if(changed || changedConfig || Object.keys(s.slots).length<5)publish();
      else if(!paintTimer)paintTimer=setTimeout(publish,180);
    }
    return value;
  });
  serial = work.catch(err=>console.warn('Trade Dashboard:',err.message));
  return work;
}

async function importTabs(s) {
  let added=0, existing=0, failed=0;
  for (const tab of await tradeTabs()) {
    if (!route(tab.url)) continue;
    try {
      const out = await E.command(s,{type:'save',url:tab.url,dedupe:true},adapter);
      if (out.duplicate) existing++; else added++;
    } catch { failed++; }
  }
  return {added, existing, failed};
}
async function stopAll(s) {
  // Revoke all leases before waiting for any individual page to close.
  s.queue=[];
  s.held=false;
  s.armed=false;
  s.armSince=0;
  s.errors={};
  const ids=Object.keys(s.slots);
  for(const slot of Object.values(s.slots)){
    slot.linkedArm=false;
    slot.activateBy=0;
    disarmPage(slot);
  }
  await ext.storage.session.set({runtime:sessionState(s)});
  for(let i=0;i<ids.length;i+=12){
    await Promise.all(ids.slice(i,i+12).map(async id=>{
      try{
        await adapter.close(s.slots[id],E.find(s,id),true);
        E.forget(s,id);
      }catch{
        s.errors[id]='Could not close this search. Check Trade and try Stop again.';
        s.held=true;
      }
    }));
  }
  if(!Object.keys(s.slots).length && s.hub)await closeEmptyHost(s.hub).catch(()=>{});
}
async function dashboard(s,c,sender) {
  const windowId = sender.tab.windowId;
  if (['get','start','startAll','retryIndividual','resume','settings'].includes(c.type)) await countExternal(s);
  if (c.type === 'get') {
    await compact(s.group);
    let present;
    if(s.hub){
      const host=await readTab(s.hub.tab);
      if(!await confirmHost(s,host))lostHub(s,s.hub.tab,hostError);
      else if(host.frozen || host.discarded)suspended(s,host.id);
      else present=await hubMessage(s.hub,'hostPing').then(msg=>new Set(msg.keys)).catch(()=>{suspended(s,host.id);return null;});
    }
    for (const [id,slot] of Object.entries(s.slots)) {
      if(slot.frameKey){
        if(!present?.has(slot.frameKey)){slot.status='closed';slot.linkedArm=false;}
        continue;
      }
      const t = await readTab(slot.tab);
      const preset=E.find(s,id);
      if (t && (starting(preset,slot,tabUrl(t)) || provisional(preset,slot,t))) continue;
      if (!t || !await verifyDirect(preset,slot,tabUrl(t))) {
        disarmPage(slot);
        E.forget(s,id);
        if(t)s.errors[id]=unverified;
      }
      else if (t.discarded || t.frozen) suspended(s,t.id);
    }
    return {state:dashboardState(s)};
  }
  if (c.type === 'import') return importTabs(s);
  if (c.type === 'stopAll') return stopAll(s);
  if (c.type === 'restore') return TradeBackup.restore(s,c.text);
  if (c.type === 'trade' || c.type === 'login') {
    const recent = c.type === 'login' ? (await tradeTabs()).find(t =>
      t.windowId === windowId && /^https:\/\/(?:www\.)?pathofexile2?\.com\/(?:[a-z-]+\/)?(?:account\/)?login(?:[/?#]|$)/i.test(t.url)) : null;
    if (recent) await activate(recent);
    else await ext.tabs.create({windowId,url:trade});
    return;
  }
  if (c.type === 'view') {
    const id = s.slots[c.id]?.tab;
    const t = id && await readTab(id);
    if(s.slots[c.id]?.frameKey && await confirmHost(s,t)) await hubMessage(s.hub,'hostView',{frameKey:s.slots[c.id].frameKey});
    else if (!t || !await verifyDirect(E.find(s,c.id),s.slots[c.id],tabUrl(t))) throw Error('No running page for this search.');
    await activate(t);
    return;
  }
  if (c.type==='retryIndividual'){
    // Opt-in only. Never turn a failed shared start into a burst of tabs.
    if(!s.settings.packed || Object.keys(s.errors).length!==1 || !s.errors[c.id] || !E.find(s,c.id) || s.queue.length ||
       Object.keys(s.slots).length || s.limited || s.auth==='signedOut')
      throw Error('Check the search status before retrying in individual tabs.');
    s.settings={...s.settings,packed:false};
    s.held=false;
    c={type:'start',id:c.id};
  }
  if (['start','startAll','resume','save'].includes(c.type)) s.windowId = windowId;
  const outcome=await E.command(s,c,adapter);
  if(c.type==='stop' && !Object.keys(s.slots).length && !s.queue.length){
    s.armed=false;
    s.armSince=0;
  }
  return outcome;
}
async function content(s,c,sender,received=Date.now(),knownTab) {
  const tab = knownTab===undefined ? await readTab(sender.tab.id) : knownTab;
  if (!tab) return;
  const child=sender.frameId>0;
  const id=child ? slotsFor(s,tab.id).find(id=>s.slots[id].frameKey===c.frameKey) : owner(s,tab.id);
  const slot=id && s.slots[id], preset=id && E.find(s,id);
  // A content script may already see the rewritten result while tabs.get
  // still sees the previous address. Retry the handshake, never the click.
  const opening=!child && awaitingSearch(slot) && (c.type==='hello' || c.type==='controlReady');
  if(opening && (starting(preset,slot,tab.url) || (tab.pendingUrl && tab.pendingUrl!==tab.url)) &&
      route(sender.url))return {managed:false,retry:true};
  if(!official(tab.url))return;
  const managed = id && (child ? (hubMatch(s,tab) || (c.type==='hello' && await confirmHost(s,tab))) &&
    (slot.frameId==null || slot.frameId===sender.frameId) &&
    await verifySearch(preset,slot,sender.url) :
    tabUrl(tab)===tab.url && await verifyDirect(preset,slot,tab.url));
  const currentSender=managed && knownSearch(preset,slot,sender.url);
  if(opening && !currentSender && (managed || provisional(preset,slot,tab)) &&
      await TradeLinks.equivalent(preset.liveUrl,sender.url))
    return {managed:false,retry:true};
  if(child && !managed)return;
  if(managed && (tab.frozen || tab.discarded)){suspended(s,tab.id);return;}
  if(!child && (c.frameKey!=null || (hubMatch(s,tab) && c.type!=='home')))return;
  const key = documentKey(sender,c);
  if (c.type === 'home') { await showHome(tab.windowId); await compact(s.group); return; }
  if (c.type === 'send' && !child) {
    if (!route(tab.url) || route(c.url)?.url !== route(tab.url).url) throw Error('Wait for the search to finish loading.');
    return E.command(s,{type:'save',url:tab.url,dedupe:true},adapter);
  }
  if (c.type === 'hello') {
    if (!key || !currentSender) return {managed:false};
    const slot=s.slots[id];
    if(slot.document && slot.document!==key){
      Object.assign(slot,{activateBy:0,status:'waiting',since:Date.now(),linkedArm:false,grabber:false,grabberAt:0,allowed:false});
    }
    slot.document = key;
    if(child)slot.frameId=sender.frameId;
    return {...slotConfig(s,slot),activateBy:slot.activateBy || 0,...(key.startsWith('nonce:')?{requireNonce:true}:{})};
  }
  if (c.type === 'controlReady' && managed) {
    const slot=s.slots[id], p=E.find(s,id), now=Date.now();
    if (!key || slot.document!==key || !currentSender || !(slot.activateBy>now) || slot.status!=='waiting') return;
    if (s.auth==='signedOut' || s.limited || s.held || Math.max(s.pressureUntil,s.travelUntil)>now) {
      if (s.limited || s.auth==='signedOut') slot.status=s.limited?'limited':'signedOut';
      else if (!s.held) {
        const waitUntil=Math.max(s.pressureUntil,s.travelUntil);
        slot.activateBy=Math.max(slot.activateBy,waitUntil+5000);
        return {waitUntil};
      }
      slot.activateBy=0;
      return;
    }
    slot.activateBy=0;
    const outcome=await press(slot,p,true);
    s.nextAt=Math.max(s.nextAt,Date.now()+5000);
    if (outcome==='clicked'||outcome==='already') {
      slot.status='connecting';
      slot.since=Date.now();
    } else {
      slot.status='error';
    }
    return {outcome};
  }
  if (c.type === 'session') {
    if (!/^https:\/\/(?:www\.)?pathofexile2\.com\//i.test(tab.url)) return;
    if (managed && s.slots[id].document && s.slots[id].document !== key) return;
    if (c.auth === 'signedOut') {
      s.auth = 'signedOut';
      if (managed) s.slots[id].status = 'signedOut';
    } else if (c.auth === 'signedIn') {
      if (s.auth === 'signedOut') s.held = true;
      s.auth = 'signedIn';
    }
    return;
  }
  if(managed && key && c.type==='grabber' && s.slots[id].document===key && currentSender){
    const slot=s.slots[id], now=Date.now();
    if(c.armSince!=null && c.armSince!==(s.armSince||0))return;
    if(received<(s.armSince||0) || now-received>=110000)return;
    slot.grabberAt=received;
    slot.grabber=true;
    slot.allowed=c.allowed===true;
    slot.quickToggle=c.quickToggle===true;
    slot.auto=c.auto===true;
    slot.linkedArm=slotConfig(s,slot).armed && slot.allowed && c.armed===true;
    if(Number.isFinite(c.interval) && c.interval>=0 && c.interval<=3600)slot.interval=c.interval;
    if(Number.isSafeInteger(c.until) && c.until>now && c.until<=now+3600000 && c.until>s.travelUntil){
      s.travelUntil=c.until;
      s.lastTravel={id,time:now};
    }
    if(c.limited===true && !s.limited)E.holdRate(s,0,now);
    return;
  }
  if (managed && key && c.type === 'feed' && s.slots[id].document === key && currentSender) {
    E.report(s,id,c.report,received);
    if(s.slots[id].status!=='live')s.slots[id].linkedArm=false;
  }
}
function respond(work,reply) {
  const result = work.then(value=>({ok:true,value}),err=>({ok:false,error:err.message}));
  if (firefox) return result;
  result.then(reply);
  return true;
}
async function openFirefoxDock() {
  try { await ext.sidebarAction.open(); }
  catch { throw Error('Click Noki Trader in the Firefox toolbar to open the sidebar.'); }
}
ext.runtime.onMessage.addListener((c,sender,reply)=>{
  if (sender.id !== ext.runtime.id || !c?.type) return;
  if(c.type==='openDock' && sender.tab && sender.frameId===0 && localPage(sender.url)) {
    const key = documentKey(sender,c);
    if (!key || desktopDocuments.get(desktopPorts.get(sender.tab.id)) !== key) return;
    // Firefox may require the toolbar action instead of a relayed page gesture.
    if (firefox) return respond(openFirefoxDock(),reply);
    return respond(ext.sidePanel.open({windowId:sender.tab.windowId}),reply);
  }
  if (sender.url === panelUrl && Number.isInteger(c.panelWindow)) {
    return respond(enqueue(async s=>{
      const windowId = c.panelWindow;
      if (['start','startAll','resume','save'].includes(c.type) &&
          !(await ext.tabs.query({windowId})).some(anchor)) {
        await ext.tabs.create({windowId,url:home,active:false});
      }
      return dashboard(s,c,{tab:{windowId}});
    }),reply);
  }
  if (!sender.tab || (sender.frameId !== 0 && !(sender.frameId>0 && /^[0-9a-f]{32}$/.test(c.frameKey) && official(sender.url) && ['home','hello','session','controlReady','feed','grabber'].includes(c.type)))) return;
  const admin = validHome(sender.url);
  if (!admin && !official(sender.url)) return;
  const received=Date.now();
  const counter=c.type==='feed' && c.report?.status==='live';
  const receipt=c.type==='grabber' && c.limited!==true && !(c.until>Math.max(received,cache?.travelUntil||0)) &&
    (c.armSince==null || c.armSince===cache?.armSince);
  if(!admin && (counter || receipt) && cache && !cache.held && !cache.limited && cache.auth==='signedIn'){
    const key=documentKey(sender,c);
    const id=key && Object.keys(cache.slots).find(id=>{
      const x=cache.slots[id];
      return x.tab===sender.tab.id && x.document===key && (x.frameId||0)===sender.frameId && x.frameKey===c.frameKey;
    });
    if(id && cache.slots[id].status==='live' && knownSearch(E.find(cache,id),cache.slots[id],sender.url)){
      reports.set(c.type+':'+key,{id,c,sender,at:received});
      if(!reportTimer)reportTimer=setTimeout(flushReports,120);
      return respond(Promise.resolve(),reply);
    }
  }
  return respond(enqueue(s=>admin ? dashboard(s,c,sender) : content(s,c,sender,received),
    !admin && ['feed','grabber','session','hello'].includes(c.type)),reply);
});
ext.action.onClicked.addListener(t=>{
  if (firefox && ext.sidebarAction?.open) return openFirefoxDock().catch(()=>showHome(t.windowId));
  return showHome(t.windowId);
});
ext.alarms.onAlarm.addListener(a=>{
  if(a.name==='noki-lease')enqueue(s=>{if(s.armed)for(const slot of Object.values(s.slots))sendConfig(s,slot);});
  if (a.name === 'trade-start') { scheduled=0; enqueue(s=>E.tick(s,adapter)); }
});
ext.tabs.onRemoved.addListener(tab=>enqueue(s=>{
  if(s.hub?.tab===tab){
    if(slotsFor(s,tab).length)lostHub(s,tab,'Trade host closed. Restart the searches to reconnect.');
    else delete s.hub;
    return;
  }
  const id = owner(s,tab);
  if(id){
    E.forget(s,id);
    if(!Object.keys(s.slots).length && !s.queue.length){s.armed=false;s.armSince=0;}
  }
  if (s.external) return countExternal(s);
}));
ext.tabs.onActivated.addListener(({tabId})=>enqueue(async s=>{
  if (s.group != null && (desktopPorts.has(tabId) || validHome((await readTab(tabId))?.url))) await compact(s.group);
}));
ext.tabs.onUpdated.addListener((tabId,change,tab)=>{
  if (!change.url && !change.discarded && !change.frozen && change.status !== 'loading' &&
      !(change.status==='complete' && (cache?.hub?.tab===tabId || (cache && owner(cache,tabId))))) return;
  enqueue(async s=>{
    const id = owner(s,tabId);
    if(!id && s.hub?.tab!==tabId && signIn(change.url) && signIn(tabUrl(await readTab(tabId))))s.auth='signedOut';
    if(s.hub?.tab===tabId){
      if(change.discarded || change.frozen){suspended(s,tabId);return;}
      if(change.url || change.status==='loading' || change.status==='complete'){
        const current=await readTab(tabId);
        const url=tabUrl(current);
        if(signIn(url)){
          const ids=slotsFor(s,tabId);
          s.auth='signedOut';
          lostHub(s,tabId,'Sign in to Trade before resuming.');
          for(const id of ids)delete s.errors[id];
          s.queue.unshift(...ids);
          s.held=true;
        }else if(!await confirmHost(s,current,true)){
          lostHub(s,tabId,hostError);
        }else if(!hubMatch(s,current)){
          // Re-establish any leases withdrawn during a same-document rewrite.
          for(const id of slotsFor(s,tabId))sendConfig(s,s.slots[id]);
        }
      }
      return;
    }
    if (!id) {
      if (change.url && (s.external || isLive(change.url))) await countExternal(s);
      return;
    }
    const current = await readTab(tabId);
    if(!current)return; // onRemoved owns cleanup.
    const slot=s.slots[id], url=tabUrl(current);
    if(current.discarded || current.frozen){suspended(s,tabId);return;}
    const preset=E.find(s,id);
    if(starting(preset,slot,url) || provisional(preset,slot,current))return;
    // tabs.onUpdated can arrive out of order. A late about:blank, login or
    // loading event must not retire the current search or reset a live feed.
    // New documents are detected by their own hello and document key.
    if(!await verifyDirect(preset,slot,url)) {
      disarmPage(slot);
      E.forget(s,id);
      if(signIn(url)) {
        s.auth='signedOut';
        if(!s.queue.includes(id))s.queue.unshift(id);
      } else {
        s.errors[id] = unverified;
      }
      await countExternal(s);
      await resultConfig(tabId,{managed:false});
    }
  });
});
ext.webRequest.onHeadersReceived.addListener(d=>{
  const {pause,restricted} = E.headroom(d.responseHeaders);
  if (!pause && !restricted && d.statusCode !== 429 && d.statusCode !== 401) return;
  const header = d.responseHeaders?.find(h=>h.name.toLowerCase()==='retry-after');
  enqueue(s=>{
    const now=Date.now();
    if (d.statusCode === 429 || restricted) E.holdRate(s,Math.max(restricted,E.retryMs(header?.value,now)),now);
    else if (pause) {
      s.pressureUntil=Math.max(s.pressureUntil,now+pause);
      s.nextAt=Math.max(s.nextAt,s.pressureUntil);
    }
    if (d.statusCode === 401 && owner(s,d.tabId)) {
      s.auth='signedOut';
      const id=s.hub?.tab===d.tabId ? slotsFor(s,d.tabId).find(id=>s.slots[id].frameId===d.frameId) : owner(s,d.tabId);
      if(id)Object.assign(s.slots[id],{status:'signedOut',linkedArm:false});
    }
  });
},{urls:api},['responseHeaders']);
ext.runtime.onInstalled.addListener(()=>{
  ext.storage.local.setAccessLevel?.({accessLevel:'TRUSTED_CONTEXTS'});
});

// Isolated content script on the EXE's fixed loopback page. Require proof from the
// running host and bind the connection to this exact top-level document.
ext.runtime.onConnect?.addListener(port=>{
  const sender=port.sender;
  if (port.name!=='noki-local' || !sender?.tab || sender.id!==ext.runtime.id ||
      sender.frameId!==0 || !localPage(sender.url)) {port.disconnect();return;}
  const tabId=sender.tab.id;
  let ended=false;
  port.onDisconnect.addListener(()=>{
    ended=true;
    if(desktopPorts.get(tabId)===port)desktopPorts.delete(tabId);
  });
  port.onMessage.addListener(async msg=>{
    if(ended)return;
    if (msg?.type==='hello') {
      try {
        const key=documentKey(sender,msg);
        if(!key || ended || typeof msg.proof!=='string' || !/^[a-f0-9]{64}$/.test(msg.proof)) throw Error();
        const manifest=ext.runtime.getManifest();
        const persistent=firefox && manifest.permissions.includes('nativeMessaging');
        if(persistent) {
          // Signed packages are immutable. The Firefox host compares against
          // this run's local file without returning the file or accepting commands.
          const answer=await ext.runtime.sendNativeMessage('com.pynoki.noki_trader',{proof:msg.proof});
          if(answer?.verified!==true)throw Error();
        } else {
          const r=await fetch(ext.runtime.getURL('noki-install.json'),{cache:'no-store'});
          const local=await r.json();
          if(msg.proof!==local.proof)throw Error();
        }
        if(ended)throw Error();
        desktopPorts.set(tabId,port);
        desktopDocuments.set(port,key);
        port.postMessage({type:'ready',version:manifest.version,persistent});
      } catch {port.disconnect();}
      return;
    }
    if (desktopPorts.get(tabId)!==port || !Number.isSafeInteger(msg?.id)) return;
    try{
      const value=await enqueue(async s=>{
        const tab=await readTab(tabId);
        if(ended || !localPage(tabUrl(tab)) || desktopPorts.get(tabId)!==port)throw Error('Reconnect Noki Trader.');
        if(msg.cmd?.type==='reloadConnector'){
          if(s.queue.length||Object.keys(s.slots).length)throw Error('Stop all searches before refreshing the connector.');
          setTimeout(()=>ext.runtime.reload(),200);
          return;
        }
        return dashboard(s,msg.cmd,{tab});
      });
      if(!ended)port.postMessage({id:msg.id,value});
    } catch(err) {if(!ended)port.postMessage({id:msg.id,error:err.message});}
  });
});
