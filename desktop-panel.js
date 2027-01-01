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
  const signedFirefox=()=>current==='firefox' && desktop.persistent===true;
  let selected=current, expanded=null, selection=0;
  const validVersion=value=>typeof value==='string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value);
  function newer(target,loaded){
    if(!validVersion(target)||!validVersion(loaded))return false;
    const a=target.split('.').map(Number),b=loaded.split('.').map(Number);
    for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i];
    return false;
  }
  let reportTimer=null,refreshTimer=null,refreshing=false;
  async function refreshConnector(automatic){
    if(refreshing)return;
    if(active()){
      if(!automatic)problem(Error('Use Stop all before refreshing the connector.'));
      return;
    }
    // The worker rechecks active searches before it accepts the reload.
    // Never loop on an unchanged version, or interrupt an open editor.
    if(automatic){
      if(!connected || current==='firefox' || !newer(app.version,desktop.version) ||
         app.status==='updating' || document.querySelector('dialog[open]'))return;
      try{
        const key='noki:connector-refresh';
        if(sessionStorage.getItem(key)===app.version)return;
        sessionStorage.setItem(key,app.version);
      }catch{return;} // Keep the manual button available without storage.
    }
    refreshing=true;
    try{
      await desktop.call({type:'reloadConnector'});
      setTimeout(()=>location.reload(),1400);
    }catch(err){
      refreshing=false;
      reportLink();
      if(!automatic)problem(err);
    }
  }
  // Send only a browser family, connector version and whether a search is
  // active. The desktop host forgets the report when the dashboard goes away.
  function reportLink(){
    if(!connected || !app || !validVersion(desktop.version)){
      clearTimeout(reportTimer);
      clearTimeout(refreshTimer);
      reportTimer=refreshTimer=null;
      return;
    }
    if(reportTimer!==null)return;
    reportTimer=setTimeout(()=>{reportTimer=null;reportLink();},10000);
    const loaded=desktop.version;
    const verb='link-'+current+'-'+loaded.replaceAll('.','_')+'-'+(active()?'busy':'idle')+(signedFirefox()?'-signed':'');
    desktop.host(verb).then(async reply=>{
      if(!reply.ok || !validVersion(reply.version) || !connected || desktop.version!==loaded)return;
      if(reply.version!==app.version)await poll();
      if(reply.version!==app.version || current==='firefox' || active() || refreshing ||
         refreshTimer!==null || !newer(app.version,loaded))return;
      refreshTimer=setTimeout(()=>{refreshTimer=null;refreshConnector(true);},1500);
    }).catch(()=>{}); // A closed host or an older EXE should not interrupt the dashboard.
  }
  // The extension and the Windows app answer independently. Brief worker
  // restarts should not insert setup steps above the watchlist.
  let helpTimer=null, helpDue=false, hostFailed=false;
  function showConnector(){
    const ready=connected && !!app;
    reportLink();
    if(ready || hostFailed){
      clearTimeout(helpTimer);
      helpTimer=null;
      helpDue=false;
    }else if(!helpDue && helpTimer===null){
      helpTimer=setTimeout(()=>{
        helpTimer=null;
        helpDue=true;
        showConnector();
      },2500);
    }
    // Keep the last version and guide text in place through a short retry.
    // A manual choice takes precedence over automatic first-run help.
    const known=ready || (!!app && desktop.wasLinked && !helpDue);
    const stale=known && (!desktop.version || app.version!==desktop.version);
    const olderApp=stale && newer(desktop.version,app.version);
    const reconnect=helpDue && !connected && desktop.wasLinked;
    const guide=!stale && (expanded ?? (helpDue && !connected && !desktop.wasLinked));
    const needsAttention=stale || hostFailed || reconnect || (helpDue && connected);
    const loaded=desktop.version?'v'+desktop.version:'an unknown version';
    $('browserSetup').hidden=!!stale;
    $('browserSetup').setAttribute('aria-expanded',String(guide));
    $('connection').hidden=!guide && !needsAttention;
    $('connectGuide').hidden=!guide;
    $('reloadBridge').hidden=!stale || signedFirefox() || !!olderApp;
    const updateTitle=olderApp?'Update Noki Trader':signedFirefox()?'Update your connector':'Refresh your connector';
    label('connectionName',hostFailed?'Desktop app unavailable':stale?updateTitle:reconnect?'Reconnect to Trade':known||guide?'Browser setup':'Checking connector');
    label('connectionText',hostFailed?'Start NokiTrader.exe and refresh this browser page.':
      olderApp?browsers[current].name+' loaded '+loaded+'. Use Stop all, then update Noki Trader v'+app.version+' in PoeNoki or the Windows app.':
      stale && signedFirefox()?'Firefox loaded '+loaded+'. Noki Trader requires v'+app.version+'. Use Stop all, then update through Firefox Add-ons Manager or PoeNoki → Noki Trader → Browser. Reload the dashboard and Trade pages.':
      stale?browsers[current].name+' loaded '+loaded+'. Noki Trader requires v'+app.version+'. Use Stop all, then Refresh connector and reload your Trade pages. New searches are disabled until the versions match.':
      known?browsers[current].name+' loaded Noki Trader Connector '+loaded+'. Use the steps below to connect another browser.':
      connected?'Checking the desktop version before enabling searches.':
      reconnect?'Trying to reconnect. If the connector stays offline, refresh this page or open Browser setup.':
      'Use the browser where you sign in to Trade for live searches and imports.');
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
    label('setupTitle',firefox?'2  Temporary Firefox setup':'2  Load the connector folder');
    label('setupHint',firefox?'For a persistent Firefox install, check PoeNoki → Noki Trader → Browser for a signed add-on. For temporary setup, paste the address above into Firefox.':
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
      else if(key==='firefox')label('setupHint','For a persistent install, check PoeNoki → Noki Trader → Browser for a signed add-on. If This Firefox didn’t open, paste the address into Firefox.');
    }catch(err){if(seq===selection)label('setupHint',err.message+' '+hint);}
  }
  for(const [key,browser] of Object.entries(browsers)){
    $('setup'+browser.name).onclick=()=>setup(key,true);
  }
  choose(current);
  window.addEventListener('noki:status',showConnector);
  $('browserSetup').onclick=()=>{expanded=$('connectGuide').hidden;showConnector();};
  $('connectAgain').onclick=()=>location.reload();
  $('openFolder').onclick=()=>desktop.host(selected==='firefox'?'firefoxFolder':'folder').catch(problem);
  $('extensionPage').onclick=()=>setup(selected,false);
  $('copyFolder').onclick=async()=>toast(await copy('connectorPath')?'Connector path copied.':'Press Ctrl+C to copy the selected path.');
  $('reloadBridge').onclick=()=>refreshConnector(false);
  $('extensionUpdates').hidden=true;
  $('windowsUpdates').hidden=false;
  $('startupDesktop').onchange=()=>request($('startupDesktop').checked?'startupOn':'startupOff').catch(problem);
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
    hostFailed=false;
    const changed=desktop.requiredVersion!==app.version;
    desktop.requiredVersion=app.version;
    showPath();
    $('version').hidden=false;
    label('version',app.latest?'Update '+app.latest:'v'+app.version);
    $('version').classList.toggle('available',!!app.latest);
    label('installed','v'+app.version);
    const working=['checking','updating'].includes(app.status);
    $('checkDesktop').disabled=working;
    $('startupDesktop').checked=!!app.startupCheck;
    $('startupDesktop').disabled=working;
    const meter=$('appProgress');
    meter.hidden=!working;
    const determinate=app.phase==='downloading' && Number.isInteger(app.percent) && app.percent>=0;
    if(determinate)meter.value=app.percent;
    else if(working)meter.removeAttribute('value');
    $('applyDesktop').hidden=!app.latest||working;
    const messages={
      checking:'Checking GitHub Releases…',
      confirming:'Confirm the update in the Noki Trader window.',
      downloading:'Downloading Noki Trader'+(determinate?' · '+app.percent+'%':'…'),
      verifying:'Verifying the download…',
      installing:'Installing the update. Your dashboard will reopen automatically.',
      updated:'Update installed. Your dashboard is ready.',
      checked:'Noki Trader is up to date.'
    };
    label('appStatus',app.error || (!working && app.latest?'Noki Trader '+app.latest+' is available.':
      messages[app.phase] || 'Updates come from PyNoki/Noki-Trader on GitHub.'));
    showConnector();
    if(changed && connected)render();
    if(working)timer=setTimeout(()=>poll().catch(()=>{
      meter.hidden=true;
      label('appStatus',app.status==='updating'?'Follow the update in Noki Trader. Your browser will reopen when it’s ready.':
        'Could not reach Noki Trader. Start the app and refresh this page.');
    }),650);
  }
  async function poll(){
    clearTimeout(timer);
    reflect(await desktop.host('state'));
  }
  desktop.checkVersion=poll;
  async function request(verb){
    if(checking)return;
    if(verb==='update'&&active())throw Error('Use Stop all before updating.');
    checking=true;
    try{
      clearTimeout(timer);
      await desktop.host(verb);
      await new Promise(resolve=>setTimeout(resolve,300));
      await poll();
    }finally{checking=false;}
  }
  $('checkDesktop').onclick=()=>request('check').catch(problem);
  $('applyDesktop').onclick=()=>request('update').catch(problem);
  showConnector();
  poll().then(()=>{
    // Import an older opt-out once, without overwriting an explicit tray choice.
    if(app.startupConfigured===false && localStorage.getItem('noki:daily')==='off')return request('startupOff');
  }).catch(()=>{
    if(!app){hostFailed=true;showConnector();}
    else label('appStatus','Could not save your startup preference. Check the app and try again.');
  });
})();
