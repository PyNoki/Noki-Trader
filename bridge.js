// Isolated content script. Page messages can only report bounded feed telemetry.
(() => {
  'use strict';
  const child=!!window.top && window.top!==window;
  const frameKey=child ? window.name.match(/^noki-search-([a-f0-9]{32})$/)?.[1] : null;
  if(child){
    try{
      if(!frameKey || window.parent!==window.top || window.parent.location.origin!==location.origin ||
         !/^#noki-host-[0-9a-f]{32}$/.test(window.parent.location.hash))return;
    }catch{return;}
  }else if(/^#noki-host-[0-9a-f]{32}$/.test(location.hash))return;
  const firefox = typeof browser !== 'undefined' && browser.runtime.getURL('').startsWith('moz-extension:');
  const ext = firefox ? browser : chrome;
  const docNonce = firefox ? crypto.randomUUID() : null;
  let managed = false, auth = '', address = '', host, send, back, note, reset, watch;
  const call = async request => {
    if(frameKey)request={...request,frameKey};
    const response = await ext.runtime.sendMessage(docNonce ? {...request,docNonce} : request);
    if (!response?.ok) throw Error(response?.error || 'Reload this Trade page to reconnect.');
    return response.value;
  };
  let activateBy=0, readyTimer, started=false, stopped=false, feed='waiting', requireNonce=false;
  // Only pass a short-lived Arm preference. The optional userscript owns the
  // trusted opt-in, the shared lock, the listing and its travel controls.
  const grabKey=frameKey||crypto.randomUUID().replaceAll('-','');
  let lastFilter='',lastReply='',lastControl,ackTimer,lastReady=0,retry,attempts=0,revision=0,suspended=false;
  let activeRoute='',readyRetries=0,lastCounters={};
  function canonical(){
    try{return TradeLinks.route(location.href).liveUrl;}catch{return '';}
  }
  function sendControl(){
    if(!lastControl || lastControl.lease<=Date.now())return;
    if((lastControl.armed || lastControl.prepare) && (!activeRoute || canonical()!==activeRoute))return;
    window.dispatchEvent(new CustomEvent('noki:grabber-control',{detail:JSON.stringify(lastControl)}));
  }
  function notifyGrabber(cfg){
    clearTimeout(ackTimer);
    lastReply='';
    lastControl={type:'sync',key:grabKey,armed:cfg?.armed===true,prepare:cfg?.prepare===true,
      until:cfg?.until||0,armSince:cfg?.armSince||0,lease:Date.now()+110000};
    sendControl();
    // The script might still be mounting or suppress an identical quick reply.
    // Retry the same lease once. Only the worker can renew it.
    if(managed && !lastReply && (lastControl.armed || lastControl.prepare)){
      ackTimer=setTimeout(()=>{if(managed && !lastReply && !suspended)sendControl();},1300);
    }
  }
  window.addEventListener('noki:grabber-ready',()=>{
    if(!managed || suspended || Date.now()-lastReady<500)return;
    lastReady=Date.now();
    // The user can toggle linking after an idle, disarmed lease expired.
    // Only the worker can renew it for the current search document.
    if(lastControl?.lease<=lastReady)handshake();
    else sendControl();
  });
  window.addEventListener('noki:grabber-state',event=>{
    if(!managed || typeof event.detail!=='string' || event.detail.length>512)return;
    let result;
    try{result=JSON.parse(event.detail);}catch{return;}
    if(result?.key!==grabKey || typeof result.allowed!=='boolean' || typeof result.armed!=='boolean')return;
    const {allowed,armed,auto,until,interval,limited}=result;
    const current=!!(lastControl?.armed && lastControl.lease>Date.now() && activeRoute && canonical()===activeRoute);
    const state={type:'grabber',quickToggle:result.quickToggle===true,
      armSince:lastControl?.armSince||0,allowed,armed:armed && current,auto:auto===true,until:Number.isSafeInteger(until)?until:0,
      interval:Number.isFinite(interval)?interval:0,limited:limited===true};
    const reply=JSON.stringify(state);
    if(reply===lastReply)return;
    clearTimeout(ackTimer);
    lastReply=reply;
    call(state).catch(()=>{lastReply='';});
  });
  function seekButton() {
    clearTimeout(readyTimer);
    if (!managed || started || stopped || !activateBy || Date.now()>=activateBy || feed!=='waiting') return;
    if (activeRoute!==canonical()) { sync(); return; }
    if (document.readyState!=='loading' && TradeSession.detect(document,location)!=='signedOut' &&
        ['start','stop'].includes(TradeControl.inspect(document))) {
      const deadline=activateBy, generation=revision;
      activateBy=0;
      call({type:'controlReady'}).then(reply=>{
        if (reply?.retry) throw Error('Waiting for the Trade tab to finish loading.');
        if (reply?.waitUntil && managed && generation===revision) {
          // The worker validates the deadline and rate hold again before any click.
          activateBy=reply.waitUntil+5000;
          readyTimer=setTimeout(seekButton,Math.max(0,reply.waitUntil-Date.now()));
        }
      }).catch(()=>{
        // Reacquire the worker's authorization. Never repeat an actual click.
        if(generation!==revision || !managed || suspended || started || stopped ||
           Date.now()>=deadline || readyRetries>=2)return;
        clearTimeout(retry);
        retry=setTimeout(handshake,300*++readyRetries);
      });
      return;
    }
    readyTimer=setTimeout(seekButton,350);
  }
  function press(msg) {
    if (!managed || typeof msg.target!=='boolean' || !Number.isFinite(msg.deadline) ||
        Date.now()>msg.deadline || stopped || (msg.target && started)) return 'blocked';
    try {
      if (TradeLinks.route(location.href).liveUrl!==msg.liveUrl) return 'blocked';
      if (msg.target && (feed!=='waiting' || TradeSession.detect(document,location)==='signedOut')) return 'blocked';
      if (msg.target) started=true; else stopped=true;
      clearTimeout(readyTimer);
      return TradeControl.apply(document,msg.target);
    } catch { return 'error'; }
  }
  function configure(cfg) {
    const wasManaged=managed;
    managed = cfg?.managed === true;
    const {activateBy:deadline,requireNonce:bound,...filter}=cfg||{};
    if (bound) requireNonce=true;
    if(managed||wasManaged)notifyGrabber(managed?filter:null);
    // Keep the private control lease and handshake state out of filter reports.
    const {prepare,armSince,...limits}=filter;
    const detail=JSON.stringify(managed?limits:{managed:false});
    if(detail!==lastFilter){
      lastFilter=detail;
      window.dispatchEvent(new CustomEvent('noktd:config',{detail}));
    }
    if (!managed) {clearTimeout(readyTimer);activateBy=0;}
    else if (deadline && !started && !stopped) {
      activateBy=deadline;
      clearTimeout(readyTimer);
      readyTimer=setTimeout(seekButton,250);
    }
    display();
  }
  ext.runtime.onMessage.addListener((msg,sender,reply)=>{
    if (sender?.id !== ext.runtime.id || (msg?.docNonce != null && msg.docNonce !== docNonce)) return;
    if (msg?.type==='liveControl') {
      if (requireNonce && msg.docNonce !== docNonce) return;
      const outcome = press(msg);
      if (firefox) return Promise.resolve(outcome);
      reply(outcome);
      return;
    }
    if (msg?.type === 'config' && !suspended && managed) {
      if(!activeRoute || activeRoute!==canonical()){configure({managed:false});sync();return;}
      configure(msg.cfg);
    }
  });
  window.addEventListener('noktd:feed', e=>{
    if (!managed || typeof e.detail !== 'string' || e.detail.length>1024) return;
    let data;
    try {data = JSON.parse(e.detail);} catch {return;}
    if (!data || typeof data.status !== 'string') return;
    const {status,passed,skipped,lastAt,until,reason} = data;
    feed=status;
    lastCounters={passed,skipped,lastAt};
    call({type:'feed',report:{status,passed,skipped,lastAt,until,reason}}).catch(()=>{});
  });
  function build() {
    host = document.createElement('div');
    host.style.cssText='all:initial;position:fixed;left:15px;bottom:16px;z-index:2147483640';
    const root = host.attachShadow({mode:'closed'});
    root.innerHTML = '<style>div{display:flex;align-items:center;gap:4px;padding:4px;border:1px solid #3c544e;border-radius:11px;background:#101c20;box-shadow:0 6px 26px #0008}button,span{font:600 13px/1.3 system-ui,sans-serif;color:#d8ede8}button{border:0;background:none;cursor:pointer;padding:9px;border-radius:7px}button:hover{background:#2d4249}button:first-child{color:#132624;background:#80edc1}button:first-child:hover{background:#aaf4d6}span{max-width:310px}span:empty{display:none}</style><div><button>＋ Send to trade dashboard</button><span role="status"></span><button>Trade dashboard ↗</button></div>';
    [send,back] = root.querySelectorAll('button');
    note = root.querySelector('span');
    send.addEventListener('click',async e=>{
      if (!e.isTrusted) return;
      send.disabled = true;
      try {
        const out = await call({type:'send',url:location.href});
        note.textContent = out.duplicate?'Already saved':'Preset saved';
        send.hidden = true;
        back.hidden = false;
      } catch (err) {note.textContent = err.message;}
      finally {
        send.disabled = false;
        clearTimeout(reset);
        reset = setTimeout(display,5000);
      }
    });
    back.addEventListener('click',e=>{
      if (e.isTrusted) call({type:'home'}).catch(err=>{note.textContent=err.message;});
    });
    document.documentElement.append(host);
  }
  function display() {
    if (child || !document.documentElement) return;
    const trade = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?trade2?(?:\/|$)/i.test(location.pathname);
    if (!trade) { if (host) host.hidden=true; return; }
    if (!host) build();
    let ready = false;
    try { ready = !!TradeLinks.route(location.href); } catch {}
    host.hidden = false;
    send.hidden = managed || !ready;
    back.hidden = !send.hidden;
    back.textContent = managed?'← Back to dashboard':'Trade dashboard ↗';
    note.textContent = '';
  }
  function handshake(){
    clearTimeout(retry);
    const current=++revision, page=address;
    call({type:'hello'}).then(cfg=>{
      if(current!==revision || suspended || location.href!==page)return;
      // The worker can still see a blank tab or the interim league page.
      if((cfg?.retry || (child && !managed)) && !cfg?.managed && attempts<4)throw Error('Waiting for search owner.');
      attempts=0;
      activeRoute=cfg?.managed?canonical():'';
      configure(activeRoute?cfg:{managed:false});
    }).catch(()=>{
      if(current!==revision || suspended || !ext.runtime?.id)return;
      if(attempts<4)retry=setTimeout(handshake,250*2**attempts++);
      else {address='';attempts=0;}
    });
  }
  function sync() {
    if(suspended)return;
    if (!ext.runtime?.id) {
      clearInterval(watch);
      configure({managed:false});
      host?.remove();
      return;
    }
    if (address !== location.href) {
      if(managed && activeRoute!==canonical())configure({managed:false});
      address = location.href;
      auth = '';
      display();
      attempts=0;
      handshake();
    }
    const next = TradeSession.detect(document,location);
    if (next !== 'unknown' && next !== auth) {
      auth = next;
      call({type:'session',auth}).catch(()=>{auth='';});
    }
  }
  function resume(){
    if(suspended){address=auth='';suspended=false;}
    sync();
  }
  function suspend(){
    suspended=true;
    ++revision;
    clearTimeout(retry);
    clearTimeout(ackTimer);
    if(managed){
      // Revoke the dashboard acknowledgement even when only this document
      // goes to sleep. The feed must confirm Live again after restoration.
      feed='closed';
      call({type:'feed',report:{...lastCounters,status:feed}}).catch(()=>{});
      configure({managed:false});
    }
  }
  window.addEventListener('pageshow',resume);
  window.addEventListener('pagehide',suspend);
  document.addEventListener('freeze',suspend);
  document.addEventListener('resume',resume);
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) sync();});
  document.addEventListener('DOMContentLoaded',()=>{
    sync();
    if(managed && lastControl)sendControl();
  });
  sync();
  watch=setInterval(sync,child?10000:2000);
})();
