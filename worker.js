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
function toDocument(tab, key, msg) {
  if (firefox && key?.startsWith('nonce:'))
    return ext.tabs.sendMessage(tab, {...msg,docNonce:key.slice(6)}, {frameId:0});
  return ext.tabs.sendMessage(tab, msg, key ? {documentId:key} : {frameId:0});
}
const resultConfig = (tab,cfg,key) => toDocument(tab,key,{type:'config',cfg}).catch(() => {});
const compact = async (group) => {
  if (group == null || !canGroup) return;
  const tabs = await ext.tabs.query({groupId: group});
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
// Only a managed top-level document receives the narrowly scoped click request.
async function press(slot,p,target) {
  if (!slot.document) return 'missing';
  const deadline=Date.now()+(target?1200:400);
  let timer;
  try {
    const acknowledgement=toDocument(slot.tab,slot.document,
      {type:'liveControl',target,liveUrl:p.liveUrl,deadline});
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
    // Keep the official site in control of every live search. Never open a new window.
    const t = await ext.tabs.create({windowId:s.windowId,active:false,url:p.liveUrl.slice(0,-'/live'.length)});
    if (firefox && !canGroup) return {id:t.id, groupId:null, control:true};
    try {
      let groupId;
      if (s.group != null) {
        const group = await ext.tabGroups.get(s.group).catch(()=>null);
        if (group?.windowId === t.windowId) groupId = group.id;
      }
      const id = await ext.tabs.group({tabIds:[t.id],...(groupId == null ? {createProperties:{windowId:t.windowId}} : {groupId})});
      if (groupId == null) await ext.tabGroups.update(id,{title:'Trade',color:'cyan'});
      await compact(id);
      return {id:t.id, groupId:id, control:true};
    } catch {
      await adapter.close({tab:t.id},p);
      throw Error('The browser could not group this search. Check tab group support and try again.');
    }
  },
  async close(slot,p) {
    const t = await readTab(slot.tab);
    if (!t) return;
    // A tab reused by the user is no longer ours. Never close a whole group.
    if (!same(p,tabUrl(t))) { await resultConfig(t.id,{managed:false}); return; }
    await press(slot,p,false);
    const after=await readTab(t.id);
    if (!after || !same(p,tabUrl(after))) return;
    await ext.tabs.remove(t.id).catch(async () => {
      if (await readTab(t.id)) throw Error('Could not stop a search. Try Stop again.');
    });
  }
};
let timer, scheduled = 0, cache, serial = Promise.resolve();
async function state() {
  if (!cache) {
    const [{saved}, {runtime}] = await Promise.all([ext.storage.local.get('saved'),ext.storage.session.get('runtime')]);
    cache = Object.assign(E.blank(),saved,runtime);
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
const durable = s => (({presets,settings,limited,retryAt,nextAt,pressureUntil}) =>
  ({presets,settings,limited,retryAt,nextAt,pressureUntil}))(s);
// Keep document IDs and isolated-world nonces out of dashboard messages.
function dashboardState(s) {
  const slots = Object.fromEntries(Object.entries(s.slots).map(([id,{document,...rest}])=>[id,rest]));
  return {...s,slots};
}
function enqueue(operation) {
  const work = serial.then(async () => {
    const prev = await state();
    const s = structuredClone(prev);
    const value = await operation(s);
    const saved = durable(s);
    const runtime = {...s};
    for (const k in saved) delete runtime[k];
    const changed = JSON.stringify(durable(prev)) !== JSON.stringify(saved);
    const runtimeChanged = Object.keys(runtime).some(k => JSON.stringify(prev[k]) !== JSON.stringify(s[k]));
    if (changed) await ext.storage.local.set({saved});
    if (runtimeChanged) await ext.storage.session.set({runtime});
    cache = s;
    schedule(s);
    if (changed || runtimeChanged) {
      if (JSON.stringify(E.config(s)) !== JSON.stringify(E.config(prev))) {
        for (const slot of Object.values(s.slots)) {
          if (slot.document) resultConfig(slot.tab,E.config(s),slot.document);
        }
      }
      const n = Object.values(s.slots).filter(x=>x.status==='live').length;
      ext.action.setBadgeBackgroundColor({color:s.limited?'#b45d36':'#16624c'});
      ext.action.setBadgeText({text:s.limited?'!':n?String(n):''});
      const snapshot={type:'snapshot',state:dashboardState(s)};
      ext.runtime.sendMessage(snapshot).catch(()=>{});
      for (const port of desktopPorts.values()) {
        try {port.postMessage(snapshot);} catch {}
      }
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
async function dashboard(s,c,sender) {
  const windowId = sender.tab.windowId;
  if (['get','start','startAll','resume','settings'].includes(c.type)) await countExternal(s);
  if (c.type === 'get') {
    await compact(s.group);
    for (const [id,slot] of Object.entries(s.slots)) {
      const t = await readTab(slot.tab);
      if (!t || !same(E.find(s,id),tabUrl(t))) E.forget(s,id);
      else if (t.discarded || t.frozen) slot.status='closed';
    }
    return {state:dashboardState(s)};
  }
  if (c.type === 'import') return importTabs(s);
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
    if (!same(E.find(s,c.id),tabUrl(t))) throw Error('No running page for this search.');
    await activate(t);
    return;
  }
  if (['start','startAll','resume','save'].includes(c.type)) s.windowId = windowId;
  return E.command(s,c,adapter);
}
async function content(s,c,sender) {
  const tab = await readTab(sender.tab.id);
  if (!tab || !official(tab.url)) return;
  const id = owner(s,tab.id);
  const managed = id && same(E.find(s,id),tab.url);
  const key = documentKey(sender,c);
  if (c.type === 'home') { await showHome(tab.windowId); await compact(s.group); return; }
  if (c.type === 'send') {
    if (!route(tab.url) || route(c.url)?.url !== route(tab.url).url) throw Error('Wait for the search to finish loading.');
    return E.command(s,{type:'save',url:tab.url,dedupe:true},adapter);
  }
  if (c.type === 'hello') {
    if (!managed || !key || !same(E.find(s,id),sender.url) || !same(E.find(s,id),tabUrl(tab))) return {managed:false};
    const slot=s.slots[id];
    if (slot.document && slot.document !== key) slot.activateBy=0;
    slot.document = key;
    return {...E.config(s),activateBy:slot.activateBy || 0,...(key.startsWith('nonce:')?{requireNonce:true}:{})};
  }
  if (c.type === 'controlReady' && managed) {
    const slot=s.slots[id], p=E.find(s,id), now=Date.now();
    if (!key || slot.document!==key || !same(p,sender.url) ||
        !same(p,tabUrl(tab)) || !(slot.activateBy>now) || slot.status!=='waiting') return;
    if (s.auth==='signedOut' || s.limited || s.held || s.pressureUntil>now) {
      if (s.limited || s.auth==='signedOut') slot.status=s.limited?'limited':'signedOut';
      else if (s.pressureUntil<slot.activateBy && !s.held) return {waitUntil:s.pressureUntil};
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
  if (managed && key && c.type === 'feed' && s.slots[id].document === key && same(E.find(s,id),sender.url)) {
    E.report(s,id,c.report,Date.now());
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
  if (!sender.tab || sender.frameId !== 0) return;
  const admin = validHome(sender.url);
  if (!admin && !official(sender.url)) return;
  return respond(enqueue(s=>admin ? dashboard(s,c,sender) : content(s,c,sender)),reply);
});
ext.action.onClicked.addListener(t=>{
  if (firefox && ext.sidebarAction?.open) return openFirefoxDock().catch(()=>showHome(t.windowId));
  return showHome(t.windowId);
});
ext.alarms.onAlarm.addListener(a=>{
  if (a.name === 'trade-start') { scheduled=0; enqueue(s=>E.tick(s,adapter)); }
});
ext.tabs.onRemoved.addListener(tab=>enqueue(s=>{
  const id = owner(s,tab);
  if (id) E.forget(s,id);
  if (s.external) return countExternal(s);
}));
ext.tabs.onActivated.addListener(({tabId})=>enqueue(async s=>{
  if (s.group != null && (desktopPorts.has(tabId) || validHome((await readTab(tabId))?.url))) await compact(s.group);
}));
ext.tabs.onUpdated.addListener((tabId,change,tab)=>{
  if (!change.url && !change.discarded && !change.frozen && change.status !== 'loading') return;
  enqueue(async s=>{
    const id = owner(s,tabId);
    if (/^https:\/\/(?:www\.)?pathofexile2\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:account\/)?(?:login|sign-in)(?:[/?#]|$)/i.test(change.url || '')) {
      s.auth='signedOut';
    }
    if (!id) {
      if (change.url && (s.external || isLive(change.url))) await countExternal(s);
      return;
    }
    if (change.url && !same(E.find(s,id),change.url)) {
      const login = official(change.url) && /\/(?:login|sign-in)(?:[/?#]|$)/i.test(change.url);
      E.forget(s,id);
      if (login) {
        s.auth='signedOut';
        if (!s.queue.includes(id)) s.queue.unshift(id);
      } else {
        s.errors[id] = 'Trade changed page. Start again when ready.';
      }
      await countExternal(s);
      await resultConfig(tabId,{managed:false});
    } else if (change.discarded || change.frozen) {
      s.slots[id].status = 'closed';
    } else if (change.status === 'loading' && !change.url) {
      Object.assign(s.slots[id],{status:'waiting',since:Date.now()});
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
      s.slots[owner(s,d.tabId)].status='signedOut';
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
        const r=await fetch(ext.runtime.getURL('noki-install.json'),{cache:'no-store'});
        const local=await r.json();
        const key=documentKey(sender,msg);
        if(!key || ended || !/^[a-f0-9]{64}$/.test(local.proof) || msg.proof!==local.proof) throw Error();
        desktopPorts.set(tabId,port);
        desktopDocuments.set(port,key);
        port.postMessage({type:'ready',version:ext.runtime.getManifest().version});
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
