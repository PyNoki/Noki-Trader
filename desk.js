'use strict';
const $ = id=>document.getElementById(id);
const E=TradeEngine;
const desktop=globalThis.NokiDesktop;
const webext=globalThis.browser??globalThis.chrome;
let connected=Boolean(webext?.runtime?.id);
let deskWindow;
const panel=connected && new URLSearchParams(location.search).get('panel')==='1';
if(panel)document.body.classList.add('panelView');
const paths={
  travel:'M2 10L22 3l-7 19-3-9-10-3zM12 13L22 3',
  refresh:'M4 10a8 8 0 1 1 1 7M4 4v6h6',
  folder:'M3 6h7l2 2h9v12H3z',
  dock:'M3 4h18v16H3zM14 4v16',
  play:'M6 4v16l14-8z',stop:'M5 5h14v14H5z',pause:'M8 5v14m8-14v14',add:'M5 12h14M12 5v14',
  close:'M6 6l12 12M6 18L18 6',edit:'M4 16L16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1zM14 6l4 4',
  pulse:'M2 12h5l3-8 4 16 3-8h5',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  layers:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  shield:'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8.5 11.5l2.5 2.5 5-5',
  tune:'M3 7h5m4 0h9M3 17h10m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  search:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0M15 15l6 6',
  import:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  out:'M14 4h6v6m-9 3 9-9M10 5H5v14h14v-5',
  link:'M10 8l2-2a4.5 4.5 0 0 1 6.4 6.4l-2 2M14 16l-2 2a4.5 4.5 0 1 1-6.4-6.4l2-2M8 16l8-8',
  copy:'M9 9h12v12H9zM15 5V3H3v12h2', eye:'M2 12q10-15 20 0-10 15-20 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'
};
const ico=k=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[k]+'"/></svg>';
document.querySelectorAll('[data-icon]').forEach(el=>el.insertAdjacentHTML('afterbegin',ico(el.dataset.icon)));
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const label=(id,text)=>{if ($(id).textContent!==String(text)) $(id).textContent=text;};
const setHTML=(el,html)=>{if(el._last!==html) {el.innerHTML=html;el._last=html;}};
const dot=(state,name)=>'<span class="dotText '+state+'"><span class="dot"></span>'+esc(name)+'</span>';
const plural=(n,word)=>n.toLocaleString()+' '+word+(n===1?'':'s');
const secs=ms=>Math.max(0,Math.ceil(ms/1000))+'s';
const amounts={divine:'div',exalted:'ex',chaos:'chaos',mirror:'mirror'};
let s=E.blank(), toastTimer, editing, parsed, revision=0, priceChanged=false;
function toast(message) {
  label('toast',message); $('toast').hidden=false; clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>{$('toast').hidden=true;},4000);
}
function problem(err) {
  const el=document.querySelector('dialog[open] .error');
  if(el) el.textContent=err.message; else toast(err.message);
}
const canStart=()=>connected && (!desktop || (!!desktop.requiredVersion && desktop.version===desktop.requiredVersion));
async function call(cmd) {
  if(connected && desktop) {
    const starts=['start','startAll','retryIndividual','resume'].includes(cmd.type) ||
      (cmd.type==='save' && (s.slots[cmd.id] || s.queue.includes(cmd.id)));
    // A dashboard can stay open while Windows replaces the connector files.
    // Check the running EXE before a start or a save that would restart a search.
    if(starts && canStart())await desktop.checkVersion();
    if((starts || (cmd.type==='arm' && cmd.on)) && !canStart())
      throw Error('Refresh the browser connector before starting searches.');
    return desktop.call(cmd);
  }
  if(connected) {
    const res=await webext.runtime.sendMessage(panel?{...cmd,panelWindow:deskWindow}:cmd);
    if(!res?.ok) throw Error(res?.error || 'Reload the dashboard to reconnect.');
    return res.value;
  }
  if(cmd.type==='trade'||cmd.type==='login') return window.open('https://pathofexile2.com/trade/search/poe2','_blank','noopener');
  if(desktop && desktop.wasLinked)throw Error('Refresh the page to reconnect to your browser.');
  if(!['save','delete','settings','restore'].includes(cmd.type)) throw Error('Load the extension to use live searches.');
  const out=cmd.type==='restore'?await TradeBackup.restore(s,cmd.text):await E.command(s,cmd,{now:()=>Date.now()});
  localStorage.setItem('preview',JSON.stringify({presets:s.presets,settings:s.settings,tabModeVersion:1}));
  render();
  return out;
}
function price(p) {
  if(!p.editable) return 'Short link';
  const {min,max,currency}=p.price;
  let range=min==null ? (max==null?'':'≤ '+max) : (max==null?'≥ '+min:min===max?min:min+'–'+max);
  return [range,amounts[currency]||currency].filter(v=>v!=='').join(' ')||'Any price';
}
function confirmed(slot) {
  return !!(s.armed && slot?.status==='live' && slot.grabber && slot.allowed && slot.linkedArm &&
    slot.grabberAt && Date.now()-slot.grabberAt<110000);
}
function displayState(p) {
  const slot=s.slots[p.id];
  if(s.queue.includes(p.id)) return ['queued','Queued #'+(s.queue.indexOf(p.id)+1)];
  if(s.errors[p.id]) return ['check','Check search'];
  if(!slot) return ['off','Off'];
  if(s.limited) return ['check','Rate hold'];
  if(slot.status==='live') {
    if(s.travelUntil>Date.now())return ['queued','Cooldown'];
    if(Math.max(s.until,s.pressureUntil)>Date.now()) return ['queued','Paused'];
    if(slot.until>Date.now() && ['manual','travel'].includes(slot.reason)) return ['queued','Cooldown'];
    if(s.armed && !confirmed(slot))return ['check',!slot.grabber?'No Grabber':!slot.allowed?'Link Grabber':'Arm pending'];
    return ['live',s.armed?'Armed':'Live'];
  }
  const issue={signedOut:'Sign in',limited:'Rate hold',closed:'Disconnected',error:'Check Trade'}[slot.status];
  if(issue || Date.now()-slot.since>20000) return ['check',issue||'Check Trade'];
  return ['starting',slot.status==='connecting'?'Connecting':'Starting'];
}
function tool(cmd,icon,title,disabled=false) {
  return '<button class="icon quiet" data-cmd="'+cmd+'" title="'+title+'" aria-label="'+title+'" '+(disabled?'disabled':'')+'>'+ico(icon)+'</button>';
}
const outbound=(url,text,css='')=>'<a class="btn quiet '+css+'" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer" title="Open saved search on Trade" aria-label="Open saved search on Trade">'+text+ico('out')+'</a>';
function row(p,state,text) {
  const slot=s.slots[p.id], on=!!slot||s.queue.includes(p.id);
  const error=s.errors[p.id], title=error||p.league;
  const status=text==='Link Grabber' || text==='No Grabber' ?
    '<button class="linkState" data-cmd="view" title="Open this search to link Grabber on Trade">'+esc(text)+ico('eye')+'</button>' :
    dot(state,text);
  const currency=p.price.currency;
  const coin=currency?'<i class="coin '+(currency==='divine'?'amber':currency==='exalted'?'blue':'lilac')+'"></i>':'';
  return '<div class="row" data-id="'+p.id+'"><div><button class="title ellipsis" data-cmd="edit" title="'+esc(p.name)+'">'+esc(p.name)+'</button>'+
    '<small class="ellipsis '+(error?'danger':'')+'" title="'+esc(title)+'">'+esc(title)+'</small></div>'+
    '<div class="price">'+coin+'<span class="ellipsis" title="'+esc(price(p))+'">'+esc(price(p))+'</span></div>'+
    '<div class="state">'+status+'</div><div class="passed" title="'+(slot?.skipped||0)+' filtered">'+(slot?slot.passed.toLocaleString():'—')+'</div>'+
    '<div class="flex toolsRow">'+tool('view','eye','View live results',!slot)+tool('edit','edit','Edit preset and links')+outbound(p.url,'','icon')+
    '<button class="switch" data-cmd="'+(on?'stop':'start')+'" aria-label="Toggle '+esc(p.name)+'" title="'+(on?'Stop':'Start')+' search" role="switch" aria-checked="'+on+'" '+((on?connected:canStart())?'':'disabled')+'></button></div></div>';
}
function renderRows() {
  const query=$('filter').value.trim().toLowerCase(),status=$('status').value;
  const visible=[];
  for(const p of s.presets) {
    const [key,text]=displayState(p);
    const slot=s.slots[p.id];
    const matches=status==='unarmed'?s.armed && slot?.status==='live' && !confirmed(slot):
      status==='live'?slot?.status==='live':!status || key===status;
    if(matches && (!query||[p.name,p.league,price(p),p.price.currency].join(' ').toLowerCase().includes(query))) visible.push(row(p,key,text));
  }
  $('empty').hidden=!!s.presets.length;
  $('noHits').hidden=!s.presets.length||!!visible.length;
  const el=$('rows'), focused=el.contains(document.activeElement)?document.activeElement:null;
  const id=focused?.closest('.row')?.dataset.id;
  setHTML(el,visible.join(''));
  if(id && !focused.isConnected) {
    const other=el.querySelector('[data-id="'+CSS.escape(id)+'"] [data-cmd="'+focused.dataset.cmd+'"]');
    other?.focus({preventScroll:true});
  }
}
function alerts() {
  const gate=E.gate(s), remaining=s.retryAt-Date.now(), queue=s.queue.length;
  const btn=(cmd,text,off=false)=>'<button data-cmd="'+cmd+'" '+(off || (['resume','retryIndividual'].includes(cmd) && !canStart())?'disabled':'')+'>'+text+'</button>';
  let html='';
  const box=(title,info,actions,warn=true)=>'<div class="notice '+(warn?'warning':'')+'"><div><b>'+esc(title)+'</b><p>'+esc(info)+'</p></div>'+actions+(queue?btn('cancel','Cancel queue'):'')+'</div>';
  const late=Object.values(s.slots).some(x=>['waiting','connecting','error','closed'].includes(x.status) && Date.now()-x.since>20000);
  const failed=Object.keys(s.errors);
  const retry=s.settings.packed && !Object.keys(s.slots).length && !queue && failed.length===1 &&
      /shared Trade tab|Trade host|individual tabs/i.test(s.errors[failed[0]]);
  if(gate==='rate') html=box('Rate limit detected',remaining>0?'Starts and results are paused for at least '+secs(remaining)+'.':'Cooldown complete. Resume when ready.',btn('resume','Resume',remaining>0));
  else if(gate==='login') html=box('Sign in to PoE 2 Trade','Use the official site in this browser profile. Come back and resume when signed in.',btn('login','Sign in on Trade')+btn('resume','Resume'));
  else if(retry) html=box('Shared tab could not open the search','Retry switches your watchlist to individual Trade tabs and starts only this preset. You can switch back in Adjust limits.',btn('retryIndividual','Retry in individual tabs'));
  else if(gate==='hold') html=box('Starts paused','Check the search status and resume the queue when ready.',btn('resume','Resume'));
  else if(s.pressureUntil>Date.now()) html=box('Near a Trade limit','Pausing new starts and listing batches for '+secs(s.pressureUntil-Date.now())+' based on the site’s usage headers. Resumes automatically.','',false);
  else if(s.travelUntil>Date.now()) html=box('Shared travel cooldown · '+secs(s.travelUntil-Date.now()),'Live searches stay connected. Starts and results resume together.','',false);
  else if(gate==='verify') html=box('Checking your Trade session','Waiting for the first search to confirm sign-in. Use the eye button to check the page.',btn('login','Open Trade'),false);
  else if(gate==='cap') html=box('At your search cap',plural(queue,'preset')+' waiting for a free slot. '+(s.external?plural(s.external,'outside live tab')+' counted toward the cap. ':'')+'Stop a search or adjust your limits.',btn('settings','Adjust limits'),false);
  else if(queue && E.launchAt(s)>Math.max(s.nextAt,Date.now())) html=box('Waiting for Live Search','The next preset starts at least five seconds after activation.','',false);
  else if(queue) html=box('Starting searches','Next up in '+secs(s.nextAt-Date.now())+' · '+(E.find(s,s.queue[0])?.name||'Saved search'),'',false);
  else if(Object.keys(s.errors).length) html=box('Some searches need attention',Object.values(s.errors)[0],'',true);
  else if(late) html=box('Check the trade page','Use the eye button to check sign-in or inspect the Live Search button. Ambiguous controls require a manual click.',btn('login','Open Trade'),false);
  if(!html && (connected || desktop?.wasLinked) && s.auth==='unknown' && !Object.keys(s.slots).length && s.presets.length>0) {
    html=box('Use your existing Trade login','Open Trade in this browser profile to check your session. Sign in there if prompted. No access key or session cookie is needed.',btn('login','Check session'),false);
  }
  setHTML($('alerts'),html);
}
function render() {
  const slots=Object.values(s.slots), live=slots.filter(x=>x.status==='live').length, cfg=s.settings;
  const paused=s.until>Date.now(), auth=s.auth;
  label('summary',plural(s.presets.length,'saved preset')+'  ·  '+(cfg.packed?'One Trade tab (experimental)':'Individual Trade tabs')+'  ·  5s between starts'+(s.external?'  ·  '+plural(s.external,'outside live tab'):''));
  label('nLive',live);label('limit','/ '+Math.max(0,cfg.cap-(s.external||0)));label('nQueue',s.queue.length);
  for(const [key,id] of [['passed','nPassed'],['skipped','nSkipped']]) label(id,slots.reduce((n,slot)=>n+slot[key],0).toLocaleString());
  setHTML($('session'),auth==='signedIn'?dot('live','Signed in'):auth==='signedOut'?dot('check','Sign in'):dot('off','Check sign-in'));
  $('startAll').disabled=!canStart()||!s.presets.some(p=>!s.slots[p.id]&&!s.queue.includes(p.id));
  $('stopAll').disabled=!(slots.length+s.queue.length);
  $('pause').disabled=!connected||s.limited||(!paused&&!slots.length);
  setHTML($('pause'),paused?ico('play')+'Resume · '+secs(s.until-Date.now()):ico('pause')+'Pause results');
  $('pause').title='Drop incoming listings for 30 seconds without disconnecting';
  $('smart').setAttribute('aria-checked',String(cfg.enabled));
  for(const [id,ms] of [['per',cfg.spacing],['allGap',cfg.globalGap]]) label(id,cfg.enabled&&ms?ms/1000+'s':'Off');
  label('repeats',cfg.enabled?'Skip for 60s':'Off');
  // Keep the last watchlist layout while the connector restores its port.
  $('travelPanel').hidden=!connected && !desktop?.wasLinked;
  const armed=!!s.armed, cooldown=(s.travelUntil||0)-Date.now();
  const linked=slots.filter(x=>x.grabber && x.allowed);
  const synced=linked.filter(confirmed);
  const interval=slots.find(x=>x.grabber && Number.isFinite(x.interval))?.interval;
  const blocked=Object.entries(s.slots).find(([,slot])=>slot.status==='live' && (!slot.grabber || !slot.allowed));
  const requested=armed || !!s.armOnStart;
  const needsLink=!!blocked && armed;
  const link=$('linkGrabber');
  link.hidden=!blocked;
  link.disabled=!connected;
  link.dataset.id=blocked?.[0]||'';
  label('linkGrabber',blocked?.[1].grabber?'Link on Trade':'Check Grabber on Trade');
  label('armedState',!armed?(s.armOnStart?'Auto':'Off'):synced.length===live && live?'Armed':synced.length?'Partial':needsLink?'Needs link':'Waiting');
  $('armedState').classList.toggle('needsLink',needsLink && !synced.length);
  $('armedState').classList.toggle('on',armed && synced.length>0);
  label('linkedCount',(armed?synced.length:linked.length)+' / '+slots.length);
  label('travelTimer',cooldown>0?secs(cooldown):interval==null?'—':interval+'s');
  $('travelTimer').classList.toggle('busy',cooldown>0);
  label('armLabel',!armed && s.armOnStart?'Auto-arm':'Arm Grabber');
  label('armValue',requested?'On':'Off');
  $('armTravel').title=requested?'Disarm Grabber and keep searches live':'Arm Grabber for managed searches';
  $('armTravel').disabled=!connected || (!canStart()&&!armed&&!s.armOnStart);
  $('armTravel').setAttribute('aria-checked',String(requested));
  const hint=!armed && s.armOnStart?'Grabber will arm when you start a search.':
    !slots.length && armed?'New live searches will arm as they connect.':
    !slots.length?'Start a search to check the Grabber connection.':
    blocked && !blocked[1].grabber?(cfg.packed?'Switch to individual Trade tabs if Grabber is missing.':'Check that Tampermonkey is running Poe Trade Grabber in this browser.'):
    blocked && blocked[1].quickToggle?'Switch Noki on in the Grabber bar at the top of Trade. This links all tabs on that site.':
    blocked?'Expand Grabber on Trade. Open Settings, turn on “Allow Noki Trader to arm” and save. Update Grabber for the quick switch.':
    !live?'Waiting for Live Search to connect.':
    !armed?'Uses the travel mode and interval you set in Grabber.':
    cooldown>0?'All linked searches share this cooldown.':
    synced.length<live?'Use the “Not armed” filter to see which live searches still need Arm.':
    synced.length?(synced.some(x=>x.auto)?'Auto travel is on. The first eligible listing gets the shared cooldown.':'Manual travel is on. Open the matching result to travel.'):'Waiting for a live search.';
  label('travelHint',hint);
  const matches=s.activity.slice(0,12).map(({id,count,time})=>{
    const p=E.find(s,id);if(!p)return '';
    const when=new Date(time).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
    return '<button class="quiet" data-id="'+id+'" data-cmd="'+(s.slots[id]?'view':'edit')+'"><span class="ellipsis">'+esc(p.name)+'</span><span class="mint">+'+count.toLocaleString()+'</span><small>'+esc(when)+' · '+(s.slots[id]?'View results':'Stopped')+'</small></button>';
  });
  setHTML($('activity'),matches.join('')||'<p>When a search finds a listing, select it here to see the results on Trade.</p>');
  alerts();
  renderRows();
}
function clearFilter() { $('filter').value=''; $('status').value=''; renderRows(); }
function linkVersion(title,url) {
  return '<div class="flex version"><span>'+esc(title)+'</span><button type="button" class="quiet push" data-cmd="copy" data-href="'+esc(url)+'">'+ico('copy')+' Copy</button>'+outbound(url,'Open')+'</div>';
}
async function decodeLink() {
  const current=++revision;
  parsed=null;
  $('prices').disabled=true;
  $('saveBtn').disabled=true;
  $('currency').replaceChildren();
  $('min').value=$('max').value='';
  label('linkHint','');
  priceChanged=false;
  if(!$('url').value.trim())return;
  try {
    const data=await TradeLinks.parse($('url').value);
    if(current!==revision) return;
    parsed=data;
    for(const c of TradeLinks.currencies) $('currency').add(new Option(c.label,c.id));
    const price=data.price;
    if(!TradeLinks.currencies.some(c=>c.id===price.currency)) $('currency').add(new Option(price.currency,price.currency));
    $('currency').value=price.currency;
    $('min').value=price.min??'';
    $('max').value=price.max??'';
    $('name').placeholder=data.title;
    label('linkHint',data.league+(data.editable?' · '+data.title:' · Short ID. Paste a full search URL with filters to change the price.'));
    $('prices').disabled=!data.editable;
    $('saveBtn').disabled=false;
  } catch(err) { if(current===revision)label('linkHint',err.message); }
}
async function editor(p) {
  editing=p?.id;
  $('save').reset();
  $('edit').querySelector('.error').textContent='';
  $('url').value=p?.url||'';
  $('name').value=p?.name||'';
  $('remove').hidden=!p;
  $('remove').textContent='Delete';
  $('restart').hidden=!s.slots[editing];
  label('editHeading',p?'Edit preset':'Add preset');
  $('versions').innerHTML=p?linkVersion('Current search',p.url)+
    (p.previousUrl?linkVersion('Previous search',p.previousUrl):'')+
    (p.originalUrl!==p.url&&p.originalUrl!==p.previousUrl?linkVersion('Original search',p.originalUrl):''):'';
  $('edit').showModal();
  (p?$('name'):$('url')).focus();
  await decodeLink();
}
$('url').addEventListener('input',decodeLink);
$('prices').addEventListener('input',()=>priceChanged=true);
$('save').addEventListener('submit',async e=>{
  e.preventDefault();
  if(!parsed || $('saveBtn').disabled) return;
  $('saveBtn').disabled=true;
  try {
    const price=priceChanged?{min:$('min').value,max:$('max').value,currency:$('currency').value}:null;
    const out=await call({type:'save',id:editing,url:parsed.url,name:$('name').value,price});
    $('edit').close();clearFilter();
    toast(out.restart?'Updated and queued to restart.':'Preset saved.');
  } catch(err){problem(err);}
  finally{$('saveBtn').disabled=false;}
});
function settings() {
  $('prefs').querySelector('.error').textContent='';
  const cfg=s.settings;
  $('packed').checked=cfg.packed===true;
  $('packed').disabled=!!(Object.keys(s.slots).length+s.queue.length);
  $('cap').value=cfg.cap;$('enabled').checked=cfg.enabled;
  $('spacing').value=cfg.spacing/1000;$('globalGap').value=cfg.globalGap/1000;
  $('prefs').showModal();
}
$('limits').addEventListener('submit',async e=>{
  e.preventDefault();
  try {
    await call({type:'settings',packed:$('packed').checked,enabled:$('enabled').checked,cap:Number($('cap').value),spacing:Math.round(Number($('spacing').value)*1000),globalGap:Math.round(Number($('globalGap').value)*1000)});
    $('prefs').close();toast('Limits updated.');
  } catch(err){problem(err);}
});
$('filter').addEventListener('input',renderRows);
$('status').addEventListener('change',renderRows);
document.addEventListener('click',async e=>{
  const b=e.target.closest('[data-cmd]'); if(!b || b.disabled) return;
  const type=b.dataset.cmd,id=b.closest('[data-id]')?.dataset.id;
  try {
    switch(type){
      case 'arm':
        if(!e.isTrusted || !connected)return;
        if(s.armed || s.armOnStart)return await call({type:'arm',on:false});
        return $('armDialog').showModal();
      case 'confirmArm':
        if(!e.isTrusted || !$('armDialog').open || !connected)return;
        $('armDialog').close();
        return await call({type:'arm',on:true,remember:$('armOnStart').checked});
      case 'dock':
        if(desktop)await desktop.call({type:'dock'});
        else if(webext.sidebarAction?.open)await webext.sidebarAction.open();
        else await webext.sidePanel.open({windowId:deskWindow});
        return;
      case 'new':return await editor();
      case 'edit':return await editor(E.find(s,id));
      case 'clear':return clearFilter();
      case 'close':return b.closest('dialog').close();
      case 'settings':return settings();
      case 'retryIndividual':
        if(!e.isTrusted || !connected || Object.keys(s.errors).length!==1)return;
        return await call({type,id:Object.keys(s.errors)[0]});
      case 'copy':
        await navigator.clipboard.writeText(b.dataset.href);
        b.textContent='Copied';return;
      case 'remove':
        if(b.textContent==='Delete'){b.textContent='Confirm delete';return;}
        await call({type:'delete',id:editing});$('edit').close();toast('Preset deleted.');return;
      case 'smart':return await call({type:'settings',...s.settings,enabled:!s.settings.enabled});
      case 'pause':return await call({type:'pause',on:s.until<=Date.now()});
      case 'import':{
        const {added,existing,failed}=await call({type});
        clearFilter();
        toast(added+existing+failed?added+' added · '+existing+' already saved'+(failed?' · '+failed+' unsupported':''):'No open PoE 2 item searches found.');
        return;
      }
      default:await call({type,id});
    }
  }catch(err){problem(err);}
});
async function init(){
  if(connected) {
    deskWindow=(await webext.windows.getCurrent()).id;
    $('dock').hidden=panel||!(webext.sidePanel?.open||webext.sidebarAction?.open);
    webext.runtime.onMessage.addListener(m=>{if(m?.type==='snapshot'){s=m.state;if(!document.hidden)render();}});
    s=(await call({type:'get'})).state;
  } else {
    $('local').hidden=!!desktop;
    for(const id of ['session','bulk','import']) $(id).hidden=true;
    const stored=JSON.parse(localStorage.getItem('preview')||'{}');
    if(stored.presets) s.presets=stored.presets;
    // Older previews saved packed=true by default. Only carry that mode over
    // after the user has chosen it in the new individual-tab dashboard.
    if(stored.settings)s.settings=E.readSettings({...stored.settings,packed:stored.tabModeVersion===1 && stored.settings.packed===true});
    if(desktop) {
      let connectionId=0;
      desktop.start(async (linked,version)=>{
        const id=++connectionId;
        if(!linked){
          connected=false;
          window.dispatchEvent(new CustomEvent('noki:status'));
          render();
          return;
        }
        try{
          const localWatch=localStorage.getItem('preview');
          if(localWatch && !desktop.wasLinked){
            const data=TradeBackup.exportData(s);
            await desktop.call({type:'restore',text:data});
            if(id!==connectionId)return;
            localStorage.removeItem('preview');
          }
          const result=await desktop.call({type:'get'});
          if(id!==connectionId)return;
          s=result.state;
          connected=true;
          desktop.wasLinked=true;
          desktop.version=version;
          for(const id of ['session','bulk','import','dock']) $(id).hidden=false;
          window.dispatchEvent(new CustomEvent('noki:status'));
          render();
        }catch(err){if(id===connectionId)problem(err);}
      },state=>{if(connected){s=state;if(!document.hidden)render();}});
    }
  }
  render();
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)render();});
  setInterval(()=>{if(!document.hidden)render();},1000);
}
init().catch(problem);
