// This dialog runs only on extension-owned dashboard pages, never on Trade.
(() => {
  'use strict';
  if(!connected && !desktop)return;
  const U=TradeUpdates, current=desktop?'':webext.runtime.getManifest().version;
  let info={repository:'',automatic:true,checked:0,latest:'',failed:false};
  let busy=false;
  const message=msg=>label('releaseStatus',msg);
  const clearError=()=>{$('maintenance').querySelector('.error').textContent='';};
  const fail=err=>{$('maintenance').querySelector('.error').textContent=err.message;};
  function reflect(){
    const {repository:repo,latest,failed,checked}=info;
    const upgrade=!!(repo && latest && U.newer(latest,current));
    label('version',upgrade?'Update '+latest:'v'+current);
    $('version').classList.toggle('available',upgrade);
    $('releases').hidden=!repo;
    $('releaseZip').hidden=!upgrade;
    if(repo){
      const links=U.links(repo,latest||current);
      $('releases').href=links.releases;
      if(upgrade){
        $('releaseZip').href=links.zip;
        label('releaseZip','Download Noki Trader v'+latest);
      }
    }
    if(!repo) message('Open Noki Trader to check for desktop updates.');
    else if(failed) message('The last check failed. Check again or open Releases.');
    else if(!checked)message('Release source saved.');
    else message((upgrade?'An update is available.':'You have the latest version or newer.')+' Checked '+new Date(checked).toLocaleString()+'.');
  }
  function controls(){
    $('repository').value=info.repository;
    $('daily').checked=info.automatic;
    $('checkNow').disabled=busy||!info.repository;
    $('saveSource').disabled=busy;
    $('repository').disabled=busy;
    $('daily').disabled=busy;
  }
  async function store(){
    await webext.storage.local.set({releaseChannel:info});
    reflect();
  }
  async function check(manual){
    if(busy || !info.repository) return;
    busy=true;controls();message('Checking GitHub Releases…');
    const source=info.repository;
    try{
      const result=await U.check(source);
      if (info.repository!==source) return;
      info={...info,latest:result.version,checked:Date.now(),failed:false};
      await store();
    }catch(err){
      if(info.repository!==source)return;
      info={...info,failed:true,checked:Date.now()};
      await store();
      if(manual)fail(err);
    }finally{busy=false;controls();}
  }
  async function save(alsoCheck){
    clearError();
    const repo=$('repository').value.trim();
    const repository=repo?U.repository(repo):'';
    if(repository!==info.repository)info={repository,checked:0,latest:'',failed:false};
    info.automatic=$('daily').checked;
    await store();
    controls();
    if(alsoCheck)await check(true);
    else message(repository?'Release preferences saved.':'Checks are off. You can still install an update manually.');
  }
  if(!desktop)$('version').onclick=()=>{
    clearError();label('backupStatus','');label('installed','v'+current);
    controls();reflect();$('upgradeHelp').open=!$('releaseZip').hidden;
    $('maintenance').showModal();
  };
  $('repository').oninput=()=>{
    $('checkNow').disabled=busy||!$('repository').value.trim();
    $('releases').hidden=true;$('releaseZip').hidden=true;
    message('Save to apply this source.');
  };
  $('saveSource').onclick=()=>save(false).catch(fail);
  $('checkNow').onclick=()=>save(true).catch(fail);
  $('reloadExtension').onclick=async()=>{
    clearError();
    try {
      const {state}=await call({type:'get'});
      if(state.queue.length||Object.keys(state.slots).length)throw Error('Use Stop all before reloading to avoid leaving live searches behind.');
      webext.runtime.reload();
    }catch(err){fail(err);}
  };
  $('exportFile').onclick=()=>{
    clearError();
    try{
      const data=TradeBackup.exportData(s);
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([data],{type:'application/json'}));
      a.download='Trade-Presets-'+new Date().toISOString().slice(0,10)+'.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      label('backupStatus','Backup prepared for '+plural(s.presets.length,'preset')+'.');
    }catch(err){fail(err);}
  };
  $('restoreFile').onclick=()=>{$('backupFile').click();};
  $('backupFile').onchange=async e=>{
    const file=e.target.files[0];
    e.target.value='';
    if(!file)return;
    clearError();
    $('restoreFile').disabled=true;
    label('backupStatus','');
    try{
      if(file.size>TradeBackup.maxBytes)throw Error('Choose a JSON backup of up to 4 MiB.');
      const out=await call({type:'restore',text:await file.text()});
      label('backupStatus',out.added+' added · '+out.existing+' already saved');
      clearFilter();
    }catch(err){fail(err);}
    finally{$('restoreFile').disabled=false;}
  };
  if(desktop)return;
  async function initChannel(){
    const {releaseChannel}=await webext.storage.local.get('releaseChannel');
    if(releaseChannel){
      info={...info,...releaseChannel};
    }else{
      const data=await (await fetch(webext.runtime.getURL('channel.json'))).json();
      if(data.repository)info.repository=U.repository(data.repository);
    }
    reflect();
    if(info.repository && info.automatic && Date.now()-info.checked>=86400000)await check(false);
  }
  webext.storage.onChanged.addListener((changes,area)=>{
    if(area!=='local'||!changes.releaseChannel?.newValue)return;
    info=changes.releaseChannel.newValue;
    if(!$('maintenance').open)reflect();
  });
  initChannel().catch(error=>toast(error.message)).finally(()=>{$('version').hidden=false;});
})();
