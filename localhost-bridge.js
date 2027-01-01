// Only the top-level desktop dashboard on our exact loopback port can connect.
(() => {
  if (window!==top || location.origin!=='http://127.0.0.1:47853' ||
      !['/','/dashboard.html'].includes(location.pathname) || location.search || location.hash) return;
  const firefox = typeof browser !== 'undefined' && browser.runtime.getURL('').startsWith('moz-extension:');
  const ext = firefox ? browser : chrome;
  const docNonce = firefox ? crypto.randomUUID() : null;
  let port, ready=false, pending=false, failures=0, persistent=false;
  const signal=value=>window.dispatchEvent(new CustomEvent('noki:answer',{detail:JSON.stringify(value)}));
  function retry(){
    ready=false;pending=false;port=null;
    signal({type:'disconnected'});
    if(ext.runtime?.id)setTimeout(connect,Math.min(15000,1000*++failures));
  }
  async function connect(){
    if(pending || port || !ext.runtime?.id)return;
    pending=true;
    try {
      const res=await fetch(location.origin+'/api/proof',{cache:'no-store',credentials:'omit',redirect:'error'});
      if (!res.ok) throw Error();
      const {proof}=await res.json();
      if(!/^[0-9a-f]{64}$/.test(proof))throw Error();
      const current=ext.runtime.connect({name:'noki-local'});
      port=current;
      current.onDisconnect.addListener(()=>{
        if (!firefox) void ext.runtime.lastError;
        if (current===port) retry();
      });
      current.onMessage.addListener(data=>{
        if (current!==port) return;
        if(data.type==='ready'){ready=true;failures=0;persistent=data.persistent===true;}
        if(ready)signal(data);
      });
      current.postMessage({type:'hello',proof,docNonce});
    }catch {retry();}
  }
  // A synthetic dashboard event cannot opt a user into a travel session.
  let armClick=false;
  window.addEventListener('click',event=>{
    if(!event.isTrusted || event.target?.closest?.('button')?.id!=='armNow')return;
    armClick=true;
    setTimeout(()=>{armClick=false;},0);
  },true);
  window.addEventListener('noki:request',e=>{
    if(typeof e.detail!=='string'||e.detail.length>9*1024*1024)return;
    let msg;
    try{msg=JSON.parse(e.detail);}catch{return;}
    if(msg.type==='connect') {
      if(ready)signal({type:'ready',version:ext.runtime.getManifest().version,persistent});
      else connect();
      return;
    }
    if(!ready||!Number.isSafeInteger(msg.id)||!msg.cmd)return;
    if(msg.cmd.type==='arm' && msg.cmd.on===true) {
      if(!armClick)return signal({id:msg.id,error:'Confirm Arm in the dashboard.'});
      armClick=false;
    }
    if(msg.cmd.type==='dock'){
      ext.runtime.sendMessage({type:'openDock',docNonce}).then(
        response=>signal({id:msg.id,error:response?.ok?undefined:response?.error||'Reconnect Noki Trader.'}),
        error=>signal({id:msg.id,error:error.message})
      );
    }else port.postMessage({id:msg.id,cmd:msg.cmd});
  });
})();
