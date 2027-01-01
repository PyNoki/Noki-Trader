(() => {
  if(location.origin!=='http://127.0.0.1:47853')return;
  const requests=new Map();
  let id=0,ready=false,change=()=>{},snapshot=()=>{};
  const emit=msg=>window.dispatchEvent(new CustomEvent('noki:request',{detail:JSON.stringify(msg)}));
  window.addEventListener('noki:answer',e=>{
    if(typeof e.detail!=='string')return;
    let message;
    try{message=JSON.parse(e.detail);}catch{return;}
    if(message.type==='ready'){
      if(!ready){ready=true;globalThis.NokiDesktop.persistent=message.persistent===true;change(true,message.version);}
    } else if(message.type==='disconnected'){
      if(ready){ready=false;globalThis.NokiDesktop.persistent=false;change(false);}
      for(const r of requests.values())r.reject(Error('Connector disconnected. Refresh the dashboard.'));
      requests.clear();
    } else if(message.type==='snapshot'&&ready)snapshot(message.state);
    else if(requests.has(message.id)){
      const task=requests.get(message.id);
      requests.delete(message.id);
      if(message.error)task.reject(Error(message.error));else task.resolve(message.value);
    }
  });
  globalThis.NokiDesktop={
    start(status,onSnapshot){
      change=status;snapshot=onSnapshot;
      emit({type:'connect'});
      setInterval(()=>{if(!ready&&!document.hidden)emit({type:'connect'});},4000);
    },
    call(cmd){
      if(!ready)return Promise.reject(Error('Connect your Trade browser first.'));
      return new Promise((resolve,reject)=>{
        const n=++id;
        const timer=setTimeout(()=>{requests.delete(n);reject(Error('The connector did not respond. Refresh this page.'));},30000);
        requests.set(n,{resolve:v=>{clearTimeout(timer);resolve(v);},reject:err=>{clearTimeout(timer);reject(err);}});
        emit({id:n,cmd});
      });
    },
    async host(verb){
      const response=await fetch('/api/'+verb,{method:'POST',headers:{'X-Noki-Trader':'1'},credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
      if(!response.ok)throw Error('Open NokiTrader.exe and refresh this page.');
      return await response.json();
    }
  };
})();
