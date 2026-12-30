// Only the top-level desktop dashboard on our exact loopback port can connect.
(() => {
  if (window!==top || location.origin!=='http://127.0.0.1:47853' ||
      !['/','/dashboard.html'].includes(location.pathname) || location.search || location.hash) return;
  let port, ready=false, pending=false, failures=0;
  const signal=value=>window.dispatchEvent(new CustomEvent('noki:answer',{detail:JSON.stringify(value)}));
  function retry(){
    ready=false;pending=false;port=null;
    signal({type:'disconnected'});
    if(chrome.runtime?.id)setTimeout(connect,Math.min(15000,1000*++failures));
  }
  async function connect(){
    if(pending || port || !chrome.runtime?.id)return;
    pending=true;
    try {
      const res=await fetch('/api/proof',{cache:'no-store',credentials:'omit',redirect:'error'});
      const {proof}=await res.json();
      if(!/^[0-9a-f]{64}$/.test(proof))throw Error();
      port=chrome.runtime.connect({name:'noki-local'});
      port.onDisconnect.addListener(()=>{void chrome.runtime.lastError;retry();});
      port.onMessage.addListener(data=>{
        if(data.type==='ready'){ready=true;failures=0;}
        if(ready)signal(data);
      });
      port.postMessage({type:'hello',proof});
    }catch {retry();}
  }
  window.addEventListener('noki:request',e=>{
    if(typeof e.detail!=='string'||e.detail.length>9*1024*1024)return;
    let msg;
    try{msg=JSON.parse(e.detail);}catch{return;}
    if(msg.type==='connect') {
      if(ready)signal({type:'ready',version:chrome.runtime.getManifest().version});
      else connect();
      return;
    }
    if(!ready||!Number.isSafeInteger(msg.id)||!msg.cmd)return;
    if(msg.cmd.type==='dock'){
      chrome.runtime.sendMessage({type:'openDock'}).then(
        response=>signal({id:msg.id,error:response?.error}),
        error=>signal({id:msg.id,error:error.message})
      );
    }else port.postMessage({id:msg.id,cmd:msg.cmd});
  });
})();
