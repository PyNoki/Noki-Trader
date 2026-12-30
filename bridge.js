// Isolated content script. Page messages can only report bounded feed telemetry.
(() => {
  'use strict';
  const firefox = typeof browser !== 'undefined' && browser.runtime.getURL('').startsWith('moz-extension:');
  const ext = firefox ? browser : chrome;
  const docNonce = firefox ? crypto.randomUUID() : null;
  let managed = false, auth = '', address = '', host, send, back, note, reset, watch;
  const call = async request => {
    const response = await ext.runtime.sendMessage(docNonce ? {...request,docNonce} : request);
    if (!response?.ok) throw Error(response?.error || 'Reload this Trade page to reconnect.');
    return response.value;
  };
  let activateBy=0, readyTimer, started=false, stopped=false, feed='waiting', requireNonce=false;
  function seekButton() {
    clearTimeout(readyTimer);
    if (!managed || started || stopped || !activateBy || Date.now()>=activateBy || feed!=='waiting') return;
    if (document.readyState!=='loading' && TradeSession.detect(document,location)!=='signedOut' &&
        ['start','stop'].includes(TradeControl.inspect(document))) {
      activateBy=0;
      call({type:'controlReady'}).then(reply=>{
        if (reply?.waitUntil && managed) {
          // The worker validates the deadline and rate hold again before any click.
          readyTimer=setTimeout(()=>call({type:'controlReady'}).catch(()=>{}),Math.max(0,reply.waitUntil-Date.now()));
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
    managed = cfg?.managed === true;
    const {activateBy:deadline,requireNonce:bound,...filter}=cfg||{};
    if (bound) requireNonce=true;
    window.dispatchEvent(new CustomEvent('noktd:config',{detail:JSON.stringify(managed?filter:{managed:false})}));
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
    if (!document.documentElement) return;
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
  document.addEventListener('DOMContentLoaded',sync);
  sync();
  watch=setInterval(sync,2000);
})();
