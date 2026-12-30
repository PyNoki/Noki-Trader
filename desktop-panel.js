// The EXE owns the version, channel and update decision. No remote scripts.
(() => {
  if(!desktop)return;
  let app, timer, checking=false;
  const active=()=>Object.keys(s.slots).length+s.queue.length;
  const extensionAddress=navigator.userAgent.includes('Edg/')?'edge://extensions':'chrome://extensions';
  label('extensionPage',extensionAddress);
  function showConnector(){
    const stale=connected && app && app.version!==desktop.version;
    $('connection').hidden=!!connected&&!stale;
    $('connectGuide').hidden=!!stale;
    $('reloadBridge').hidden=!stale;
    label('connectionName',stale?'Refresh your connector':desktop.wasLinked?'Reconnect to Trade':'Connect PoE 2 Trade');
    label('connectionText',stale?'Stop all searches, refresh the connector and reload Trade pages to finish updating.':
      desktop.wasLinked?'Your browser connection was interrupted. Refresh this page.':'One-time setup in your signed-in browser enables live searches and imports. You can edit and save links now.');
  }
  window.addEventListener('noki:status',showConnector);
  $('connectAgain').onclick=()=>location.reload();
  $('openFolder').onclick=()=>desktop.host('folder').catch(problem);
  $('extensionPage').onclick=()=>navigator.clipboard.writeText(extensionAddress).then(()=>toast('Extensions address copied. Paste it into the address bar.')).catch(problem);
  $('copyFolder').onclick=()=>navigator.clipboard.writeText($('connectorPath').value).then(()=>toast('Connector folder copied.')).catch(problem);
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
    $('connectorPath').value=app.folder;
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
