// The EXE owns the version, channel and update decision. No remote scripts.
(() => {
  if(!desktop)return;
  let app, timer, checking=false;
  const active=()=>Object.keys(s.slots).length+s.queue.length;
  const browsers={
    chrome:{name:'Chrome',address:'chrome://extensions/'},
    edge:{name:'Edge',address:'edge://extensions/'},
    firefox:{name:'Firefox',address:'about:debugging#/runtime/this-firefox'}
  };
  const current=/Firefox\//.test(navigator.userAgent)?'firefox':/Edg\//.test(navigator.userAgent)?'edge':'chrome';
  let selected=current, expanded=false, selection=0;
  function showConnector(){
    const stale=connected && app && app.version!==desktop.version;
    const optional=connected&&!stale;
    $('browserSetup').hidden=!optional;
    $('browserSetup').setAttribute('aria-expanded',String(expanded));
    $('connection').hidden=optional&&!expanded;
    $('connectGuide').hidden=!!stale;
    $('reloadBridge').hidden=!stale;
    label('connectionName',stale?'Refresh your connector':optional?'Browser setup':desktop.wasLinked?'Reconnect to Trade':'Connect PoE 2 Trade');
    label('connectionText',stale?'Stop all searches, refresh the connector and reload Trade pages to finish updating.':
      optional?'Connected in this browser. Use the steps below to connect another browser.':
      desktop.wasLinked?'Your browser connection was interrupted. Refresh this page.':'Use the browser where you sign in to Trade for live searches and imports.');
  }
  function showPath(){
    const path=selected==='firefox'?(app?.firefoxFolder?app.firefoxFolder+'\\manifest.json':''):app?.folder||'';
    $('connectorPath').title=$('connectorPath').value=path;
    $('copyFolder').disabled=$('openFolder').disabled=!path;
  }
  function choose(key){
    selected=key;
    for(const [id,browser] of Object.entries(browsers)){
      $('setup'+browser.name).setAttribute('aria-pressed',String(id===key));
    }
    const firefox=key==='firefox';
    $('setupAddress').title=$('setupAddress').value=browsers[key].address;
    $('firefoxGuide').hidden=$('firefoxNote').hidden=!firefox;
    $('unpackedGuide').hidden=firefox;
    label('setupTitle',firefox?'2  Load the Firefox add-on':'2  Load the connector folder');
    label('setupHint',firefox?'Click Firefox to open setup. If needed, paste the address above into Firefox.':
      'Click '+browsers[key].name+' to copy the address. Paste it into a new tab and press Enter.');
    showPath();
  }
  async function copy(id){
    const field=$(id);
    try{
      await navigator.clipboard.writeText(field.value);
      return true;
    }catch{
      field.focus();
      field.select();
      return false;
    }
  }
  async function setup(key,launch){
    const seq=++selection;
    choose(key);
    const copied=await copy('setupAddress');
    if(seq!==selection)return;
    const name=browsers[key].name;
    const hint=copied?'Address copied. Paste it into a new '+name+' tab and press Enter.':
      'Copy the selected address with Ctrl+C and paste it into a new '+name+' tab.';
    label('setupHint',hint);
    if(!launch || (key===current&&key!=='firefox'))return;
    try{
      const result=await desktop.host(key==='firefox'&&current!==key?'firefoxDashboard':key);
      if(seq!==selection)return;
      if(!result.ok)label('setupHint',result.error||hint);
      else if(key==='firefox')label('setupHint','If This Firefox didn’t open, paste the setup address into Firefox.');
    }catch(err){if(seq===selection)label('setupHint',err.message+' '+hint);}
  }
  for(const [key,browser] of Object.entries(browsers)){
    $('setup'+browser.name).onclick=()=>setup(key,true);
  }
  choose(current);
  window.addEventListener('noki:status',()=>{expanded=false;showConnector();});
  $('browserSetup').onclick=()=>{expanded=!expanded;showConnector();};
  $('connectAgain').onclick=()=>location.reload();
  $('openFolder').onclick=()=>desktop.host(selected==='firefox'?'firefoxFolder':'folder').catch(problem);
  $('extensionPage').onclick=()=>setup(selected,false);
  $('copyFolder').onclick=async()=>toast(await copy('connectorPath')?'Connector path copied.':'Press Ctrl+C to copy the selected path.');
  $('reloadBridge').onclick=async()=>{
    try{
      if(active())throw Error('Use Stop all before refreshing the connector.');
      await desktop.call({type:'reloadConnector'});
      setTimeout(()=>location.reload(),1400);
    }catch(err){problem(err);}
  };
  $('extensionUpdates').hidden=true;
  $('windowsUpdates').hidden=false;
  $('dailyDesktop').checked=localStorage.getItem('noki:daily')!=='off';
  $('dailyDesktop').onchange=()=>localStorage.setItem('noki:daily',$('dailyDesktop').checked?'on':'off');
  $('releases').href='https://github.com/PyNoki/Noki-Trader/releases/latest';
  $('releases').hidden=false;
  $('version').onclick=()=>{
    $('maintenance').querySelector('.error').textContent='';
    label('backupStatus','');
    $('maintenance').showModal();
    poll().catch(problem);
  };
  function reflect(state){
    app=state;
    showPath();
    $('version').hidden=false;
    label('version',app.latest?'Update '+app.latest:'v'+app.version);
    $('version').classList.toggle('available',!!app.latest);
    label('installed','v'+app.version);
    const working=['checking','updating'].includes(app.status);
    $('checkDesktop').disabled=working;
    $('applyDesktop').hidden=!app.latest||working;
    label('appStatus',app.error || (working?(app.status==='checking'?'Checking GitHub Releases…':'Waiting for the Windows updater…'):
      app.latest?'Noki Trader '+app.latest+' is available.':app.status==='checked'?'Noki Trader is up to date.':'Updates come from PyNoki/Noki-Trader on GitHub.'));
    showConnector();
    if(working)timer=setTimeout(()=>poll().catch(()=>label('appStatus','Restarting Noki Trader. Open the new dashboard when ready.')),1200);
  }
  async function poll(){
    clearTimeout(timer);
    reflect(await desktop.host('state'));
  }
  async function request(verb){
    if(checking)return;
    if(verb==='update'&&active())throw Error('Use Stop all before updating.');
    checking=true;
    try{
      if(verb==='check')localStorage.setItem('noki:lastCheck',String(Date.now()));
      await desktop.host(verb);
      await new Promise(resolve=>setTimeout(resolve,300));
      await poll();
    }finally{checking=false;}
  }
  $('checkDesktop').onclick=()=>request('check').catch(problem);
  $('applyDesktop').onclick=()=>request('update').catch(problem);
  showConnector();
  poll().then(()=>{
    if($('dailyDesktop').checked && Date.now()-Number(localStorage.getItem('noki:lastCheck')||0)>86400000) {
      return request('check');
    }
  }).catch(()=>label('connectionText','Start NokiTrader.exe and refresh this browser page.'));
})();
