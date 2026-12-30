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
  let lastFilter='', lastReply='', lastControl;
  function notifyGrabber(cfg){
    lastControl={type:'sync',key:grabKey,armed:cfg?.armed===true,until:cfg?.until||0,lease:Date.now()+110000};
    window.dispatchEvent(new CustomEvent('noki:grabber-control',{detail:JSON.stringify(lastControl)}));
  }
  window.addEventListener('noki:grabber-state',event=>{
    if(!managed || typeof event.detail!=='string' || event.detail.length>512)return;
    let result;
    try{result=JSON.parse(event.detail);}catch{return;}
    if(result?.key!==grabKey || typeof result.allowed!=='boolean' || typeof result.armed!=='boolean')return;
    const {allowed,armed,auto,until,interval,limited}=result;
    const state={type:'grabber',allowed,armed,auto:auto===true,until:Number.isSafeInteger(until)?until:0,
      interval:Number.isFinite(interval)?interval:0,limited:limited===true};
    const reply=JSON.stringify(state);
    if(reply===lastReply)return;
    lastReply=reply;
    call(state).catch(()=>{lastReply='';});
  });
  function seekButton() {
    clearTimeout(readyTimer);
    if (!managed || started || stopped || !activateBy || Date.now()>=activateBy || feed!=='waiting') return;
    if (document.readyState!=='loading' && TradeSession.detect(document,location)!=='signedOut' &&
        ['start','stop'].includes(TradeControl.inspect(document))) {
      activateBy=0;
      call({type:'controlReady'}).then(reply=>{
        if (reply?.waitUntil && managed) {
          // The worker validates the deadline and rate hold again before any click.
          activateBy=reply.waitUntil+5000;
          readyTimer=setTimeout(seekButton,Math.max(0,reply.waitUntil-Date.now()));
        }
      }).catch(()=>{});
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
    if(managed||wasManaged){
      if(!lastControl || lastControl.armed!==!!cfg?.armed || lastControl.until!==cfg?.until)lastReply='';
      notifyGrabber(managed?filter:null);
    }
    const detail=JSON.stringify(managed?filter:{managed:false});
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
    if (msg?.type === 'config') configure(msg.cfg);
  });
  window.addEventListener('noktd:feed', e=>{
    if (!managed || typeof e.detail !== 'string' || e.detail.length>1024) return;
    let data;
    try {data = JSON.parse(e.detail);} catch {return;}
    if (!data || typeof data.status !== 'string') return;
    const {status,passed,skipped,lastAt,until,reason} = data;
    feed=status;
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
  function sync() {
    if (!ext.runtime?.id) {
      clearInterval(watch);
      configure({managed:false});
      host?.remove();
      return;
    }
    if (address !== location.href) {
      address = location.href;
      auth = '';
      display();
      call({type:'hello'}).then(configure).catch(()=>{});
    }
    const next = TradeSession.detect(document,location);
    if (next !== 'unknown' && next !== auth) {
      auth = next;
      call({type:'session',auth}).catch(()=>{auth='';});
    }
  }
  window.addEventListener('pageshow',()=>{address=auth='';sync();});
  document.addEventListener('visibilitychange',()=>{if (!document.hidden) sync();});
  document.addEventListener('DOMContentLoaded',()=>{
    sync();
    if(managed && lastControl)notifyGrabber(lastControl);
  });
  window.addEventListener('pagehide',()=>{if(managed)notifyGrabber(null);});
  sync();
  watch=setInterval(sync,child?10000:2000);
})();
