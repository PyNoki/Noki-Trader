// Isolated top-level container for worker-owned, same-origin trade pages.
(() => {
  'use strict';
  if (window !== window.top) return;
  const key = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
  const initial = TradeLinks.landing(location.href);
  const hostKey = initial?.hash.match(/^#noki-host-([a-f0-9]{32})$/)?.[1];
  if (!hostKey) return; // Never turn an unmarked document into a host.
  const origin = location.origin;
  let league = initial.league;

  const firefox = typeof browser !== 'undefined' && browser.runtime.getURL('').startsWith('moz-extension:');
  const runtime = (firefox ? browser : chrome).runtime;
  const frames = new Map();
  let panel, stage, select, count, selected, watch, retired = false;
  let loading = document.readyState === 'loading';
  if (loading) document.addEventListener('DOMContentLoaded', () => { loading = false; }, {once:true});

  function here() {
    if (retired) return false;
    const page = TradeLinks.landing(location.href);
    if (!runtime.id || !page || location.origin !== origin || (league && league !== page.league) ||
        (page.hash && page.hash !== initial.hash) || (panel && !panel.isConnected)) return clear();
    for (const {frame} of frames.values()) if (!frame.isConnected) return clear();
    // Older hosts started at the bare landing page. Bind its first selected
    // league, then reject navigation to any other league or search.
    if (!league) league = page.league;
    if (!page.hash) {
      // Trade's router can drop the fragment during same-document startup.
      // Keep its history state, path and spelling. Child scripts check this
      // marker at document_start, so repair it before attaching any frames.
      try {
        history.replaceState(history.state, '', location.href + initial.hash);
      } catch { return clear(); }
      if (location.hash !== initial.hash) return clear();
    }
    return true;
  }

  // The worker also probes on URL changes. Handle the rewrite synchronously
  // where the Navigation API is available, before a child can start loading.
  window.navigation?.addEventListener('currententrychange', () => { if (panel) here(); });
  window.addEventListener('pagehide', clear, {once:true});

  function element(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }

  // Overlap full-size browsing contexts. Never detach, resize or mark an
  // inactive page hidden when the user chooses another search.
  function surface(frame, active) {
    if (!active && frame.getRootNode().activeElement === frame) frame.blur();
    frame.style.zIndex = active ? '1' : '0';
    frame.style.pointerEvents = active ? 'auto' : 'none';
    frame.tabIndex = active ? 0 : -1;
  }

  function show(id) {
    if (!frames.has(id)) throw Error('This search is no longer open.');
    if (selected !== id && frames.has(selected)) surface(frames.get(selected).frame, false);
    selected = select.value = id;
    surface(frames.get(id).frame, true);
  }

  function total() {
    count.textContent = frames.size + (frames.size === 1 ? ' search' : ' searches');
    select.disabled = !frames.size;
  }

  function clear() {
    retired = true;
    clearInterval(watch);
    panel?.remove();
    panel = selected = stage = select = count = null;
    frames.clear();
    return false;
  }

  function mount() {
    if (panel) return;
    panel = element('div');
    panel.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;display:block!important;z-index:2147483647!important';
    const shadow = panel.attachShadow({mode:'closed'});
    const style = element('style', `
      main{display:flex;flex-direction:column;height:100%;background:#101c20;color:#d8ede8;font:500 13px/1.4 system-ui,sans-serif;color-scheme:dark}
      header{display:flex;align-items:center;gap:10px;padding:6px 10px;border-bottom:1px solid #334c49}
      strong{color:#89edc5;white-space:nowrap}
      select,button{font:inherit;cursor:pointer;padding:5px 9px;border-radius:6px}
      select{min-width:0;flex:1;max-width:36rem;color:inherit;background:#18282e;border:1px solid #45625d}
      span{color:#b6ccc8;white-space:nowrap}
      button{margin-left:auto;font-weight:650;border:0;background:#83e7bd;color:#122624;white-space:nowrap}
      button:hover{background:#b2f6d8}
      section{position:relative;flex:1;display:grid;place-items:center}
      section:has(iframe)>p{display:none}
      iframe{position:absolute;inset:0;display:block;width:100%;height:100%;border:0;background:#101416}
      @media(max-width:520px){strong,span{display:none}}
    `);
    const main = element('main'), bar = element('header');
    const home = element('button', 'Dashboard ↗');
    select = element('select');
    select.setAttribute('aria-label', 'Show trade search');
    select.addEventListener('change', e => {
      if (e.isTrusted && frames.has(select.value)) show(select.value);
    });
    home.addEventListener('click', async e => {
      if (!e.isTrusted || !here()) return;
      try {
        const response = await runtime.sendMessage({type:'home'});
        if (!response?.ok) throw Error();
      } catch { home.textContent = 'Retry dashboard ↗'; }
    });
    count = element('span');
    total();
    stage = element('section');
    stage.append(element('p', 'Start a search in the dashboard to see it here.'));
    bar.append(element('strong', 'Noki Trader'), select, count, home);
    main.append(bar, stage);
    shadow.append(style, main);
    document.documentElement.append(panel);
    watch = setInterval(here, 2000);
  }

  function handle(msg) {
    if (msg.hostKey !== hostKey || !here()) throw Error('Trade host changed.');
    // The worker retries this handshake. No search can be acknowledged
    // before its parent document and router have finished parsing.
    if (loading || !document.documentElement) throw Error('Trade host is still loading.');
    const id = msg.frameKey;
    if (msg.type !== 'hostPing' && !key(id)) throw Error('Invalid search key.');
    if (msg.type === 'hostAdd') {
      if (typeof msg.name !== 'string' || !msg.name.trim() || msg.name.length > 256)
        throw Error('Invalid search name.');
      if (TradeLinks.route(msg.url).url !== msg.url || new URL(msg.url).origin !== location.origin)
        throw Error('Expected a static search on this trade site.');
    }
    mount();
    if (msg.type === 'hostPing') return {ok:true,keys:[...frames.keys()]};
    const item = frames.get(id);
    if (msg.type === 'hostAdd') {
      if (item && item.url !== msg.url) throw Error('Search key already in use.');
      if (item) {
        item.frame.title = item.option.textContent = msg.name;
      } else {
        const option = element('option', msg.name);
        option.value = id;
        const frame = element('iframe');
        frame.name = 'noki-search-' + id;
        frame.title = msg.name;
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
        frame.src = msg.url;
        frames.set(id, {frame,option,url:msg.url});
        select.append(option);
        if (selected) surface(frame, false);
        else show(id);
        stage.append(frame);
        total();
      }
    } else if (msg.type === 'hostView') {
      show(id);
    } else if (msg.type === 'hostRemove' && item) {
      item.frame.remove();
      item.option.remove();
      frames.delete(id);
      if (id === selected) {
        selected = null;
        if (frames.size) show(frames.keys().next().value);
      }
      total();
    }
    return {ok:true};
  }

  runtime.onMessage.addListener((msg, sender, reply) => {
    if (!runtime.id || sender?.id !== runtime.id || sender.tab ||
        (sender.url && !sender.url.startsWith(runtime.getURL('')))) return;
    if (!['hostPing','hostAdd','hostView','hostRemove'].includes(msg?.type)) return;
    let result;
    try { result = handle(msg); }
    catch (err) { result = {ok:false,error:err.message}; }
    if (firefox) return Promise.resolve(result);
    reply(result);
  });
})();
