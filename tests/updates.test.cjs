'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
require('../updates.js');
const U=globalThis.TradeUpdates;
test('validates and normalizes public GitHub source links',()=>{
  for(const url of ['ABC/desk','https://github.com/ABC/desk.git','https://github.com/ABC/desk/releases/latest/']){
    assert.equal(U.repository(url),'ABC/desk');
  }
  for(const url of ['','../other','abc/..','abc/./foo','https://github.com.evil.org/user/name','user/name?token=ab','https://user:secret@github.com/user/name','owner/repo#tag','github.com/user/repo','https://example.com/abc/repo','org/%2e%2e','user/repo/other']) {
    assert.throws(()=>U.repository(url),/GitHub/);
  }
});
test('numeric comparison never offers downgrades, invalid tags or equal versions',()=>{
  assert(U.newer('0.10.0','0.9.1'));
  assert(U.newer('1.0.0.1','1.0.0'));
  assert(!U.newer('1.0.0','1.0.0.0'));
  assert(!U.newer('1.5.9','2.0.0'));
  for (const v of ['1.2.3-beta','1.2.03','0.0.65536','1.2.3/../../file','raw','0.1']) assert.throws(()=>U.newer(v,'0.0.1'));
});
const repo='test-org/desk';
const asset={name:'NokiTrader.exe',state:'uploaded',browser_download_url:'https://github.com/test-org/desk/releases/download/v0.10.0/NokiTrader.exe'};
const response=data=>({ok:true,status:200,json:async()=>({tag_name:'v0.10.0',assets:[asset],...data})});
test('reads anonymous release metadata and derives links only from the configured repo and validated version',async()=>{
  const result=await U.check(repo,async(url,opts)=>{
    assert.equal(url,'https://api.github.com/repos/test-org/desk/releases/latest');
    assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');
    assert.equal(opts.referrerPolicy,'no-referrer');
    return response({body:'do not execute me'});
  });
  assert.deepEqual(result,{repository:repo,version:'0.10.0'});
  assert.equal(U.links(repo,result.version).zip,asset.browser_download_url);
});
test('malformed, private, missing and diverted release assets fail safely',async()=>{
  for(const data of [{assets:[]},{draft:true},{prerelease:true},{tag_name:'v1'},{assets:[{...asset,browser_download_url:'https://evil.org/extension.zip'}]}]){
    await assert.rejects(U.check(repo,async()=>response(data)));
  }
  await assert.rejects(U.check(repo,async()=>({status:404})),/public release/);
  await assert.rejects(U.check(repo,async()=>({status:429})),/later/);
  await assert.rejects(U.check(repo,async()=>{throw Error('network');}),/reach/);
});
