'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const code = new vm.Script(fs.readFileSync(require.resolve('../bridge.js'),'utf8'),{filename:'bridge.js'});
const key = 'a'.repeat(32);
const origin = 'https://pathofexile2.com';
const url = origin+'/trade/search/poe2/Standard/sample';
const settle = ()=>new Promise(r=>setImmediate(r));
const prepare = {managed:true,prepare:true,armed:false,until:0,armSince:1000};
const live = {...prepare,prepare:false,armed:true};

async function page(answer=()=>live) {
  const events={}, calls=[], controls=[], filters=[], timers=new Map();
  let listener, now=5000, id=0, clicks=0;
  const location={href:url,origin};
  const top={location:{origin,hash:'#noki-host-'+key}};
  function emit(type,detail){events[type]?.({type,detail:JSON.stringify(detail)});}
  const listen=(name,handler)=>{events[name]=handler;};
  const window={top,parent:top,name:'noki-search-'+key,addEventListener:listen,
    dispatchEvent({type,detail}){
      if(type==='noki:grabber-control')controls.push(JSON.parse(detail));
      if(type==='noktd:config')filters.push(JSON.parse(detail));
    }};
  const runtime={id:'extension',onMessage:{addListener(fn){listener=fn;}},
    async sendMessage(cmd){calls.push(cmd);return {ok:true,value:await answer(cmd)};}};
  const document={readyState:'complete',addEventListener:listen};
  const send=msg=>listener(msg,{id:runtime.id},()=>{});
  const config=cfg=>send({type:'config',cfg});
  const run=async ms=>{
    const jobs=[...timers].filter(([,t])=>t.ms===ms);
    assert(jobs.length,'No pending timer for '+ms);
    for(const [n,t] of jobs){timers.delete(n);t.fn();}
    await settle();
  };
  code.runInNewContext({
    chrome:{runtime},window,document,location,Date:{now:()=>now},
    CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail;}},
    setTimeout(fn,ms){timers.set(++id,{fn,ms});return id;},clearTimeout(n){timers.delete(n);},
    setInterval(){},clearInterval(){},
    TradeSession:{detect:()=> 'signedIn'},
    TradeLinks:{route:s=>({liveUrl:s.replace(/\/live$/,'')+'/live'})},
    TradeControl:{inspect:()=> 'start',apply:()=>{clicks++;return 'clicked';}}
  });
  await settle();
  return {calls,controls,filters,config,emit,location,send,run,timers,clicks:()=>clicks,advance:ms=>{now+=ms;}};
}

test('late Grabber receives the current lease and only fresh acknowledgements count',async()=>{
  const b=await page(()=>prepare);
  assert.equal(b.controls.at(-1).prepare,true);
  assert.equal(b.filters[0].prepare,undefined);
  assert.equal(b.filters[0].armSince,undefined);
  b.config(live);
  const lease=b.controls.at(-1).lease;
  b.advance(800);
  b.emit('noki:grabber-ready');
  assert.equal(b.controls.at(-1).lease,lease);
  const reply={key,allowed:true,armed:true};
  b.emit('noki:grabber-state',reply);
  b.emit('noki:grabber-state',reply);
  assert.equal(b.calls.filter(c=>c.type==='grabber').length,1);
  assert.equal(b.calls.at(-1).armed,true);
  assert.equal(b.calls.at(-1).armSince,1000);
  b.advance(110000);
  b.emit('noki:grabber-state',reply);
  assert.equal(b.calls.at(-1).armed,false);
  assert.equal([...b.timers.values()].some(t=>t.ms===1300),false);
});

test('page freeze withdraws Arm and reports the last counts, then rechecks the live feed',async()=>{
  let state=live;
  const b=await page(()=>state);
  b.emit('noktd:feed',{status:'live',passed:4,skipped:7});
  b.emit('freeze');
  assert.equal(b.controls.at(-1).armed,false);
  assert.equal(b.calls.at(-1).report.status,'closed');
  assert.equal(b.calls.at(-1).report.passed,4);
  assert.equal(b.calls.at(-1).report.skipped,7);
  b.config(live);
  assert.equal(b.controls.at(-1).armed,false);
  state={...prepare,prepare:false};
  b.emit('pageshow');
  await settle();
  assert.equal(b.controls.at(-1).armed,false);
  b.config(live);
  assert.equal(b.controls.at(-1).armed,true);
});

test('an SPA transition to Live keeps the search but another query cannot reuse its Arm',async()=>{
  const b=await page();
  b.location.href+='/live';
  b.config(live);
  assert.equal(b.controls.at(-1).armed,true);
  b.location.href=url+'Other';
  b.emit('noki:grabber-ready');
  assert.equal(b.controls.length,2);
  b.config(live);
  assert.equal(b.controls.at(-1).armed,false);
});

test('lost controlReady response retries through the worker without a second click',async()=>{
  let n=0;
  const b=await page(cmd=>{
    if(cmd.type==='hello')return {...prepare,activateBy:20000};
    if(cmd.type==='controlReady' && !n++)throw Error('worker restarting');
  });
  await b.run(250);
  await b.run(300);
  await b.run(250);
  assert.equal(n,2);
  const click={type:'liveControl',deadline:20000,liveUrl:url+'/live',target:true};
  b.send(click); b.send(click);
  assert.equal(b.clicks(),1);
  assert.equal(b.calls.filter(c=>c.type==='hello').length,2);
});
