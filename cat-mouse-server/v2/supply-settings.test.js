'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../../room-tools/pages/settings/settings.js'),'utf8');
function fixture(owner=true){
  let page,confirmed=false,attempts=0,fixes=0,version=3,phase=null;
  const requests=[],sites=[];
  const wx={getStorageSync:()=>'',showModal:o=>o.success({confirm:confirmed})};
  const api={session:async()=>{},room:async()=>({owner,version,match:phase?{phase}:null,settings:{mouseTeamVision:false},
    venue:{lat:32,lng:118},supplySetup:{enabled:false,sites,siteCount:sites.length}}),
    supplySettings:async(id,b)=>{requests.push(b);if(++attempts===1)throw Error('offline');sites.push({id:'center',lat:32,lng:118});return {version:++version};}};
  const loc={once:async(id,current)=>{assert.equal(id,'room');assert.equal(current(),true);fixes++;}};
  vm.runInNewContext(source,{Page:p=>page=p,wx,require:s=>s.includes('presentation')?{metrics:()=>({})}:s.includes('location-v2')?loc:api});
  page.setData=patch=>Object.assign(page.data,patch);page.onLoad({roomId:'room'});page.active=true;
  return {page,api,sites,requests,get fixes(){return fixes;},confirm:()=>{confirmed=true;},start:()=>{phase='HIDING';}};
}
test('host survey requires affirmative on-site consent, fresh GPS and a stable retry receipt',async()=>{
  const f=fixture(),p=f.page;await p.load();assert.equal(p.data.canManageSupply,true);
  const tap={currentTarget:{dataset:{action:'addHere'}}};await p.changeSupply(tap);
  assert.equal(f.fixes,0);assert.deepEqual(f.requests,[]);f.confirm();await p.changeSupply(tap);
  assert.equal(f.fixes,1);assert.equal(p.data.error,'offline');
  await p.changeSupply(tap);assert.equal(f.fixes,1);assert.equal(f.requests[0].commandId,f.requests[1].commandId);
  assert.equal(p.data.supplyCircles[0].radius,50);assert.equal(f.requests[1].lat,undefined);
  f.start();await p.load();assert.equal(p.data.canManageSupply,false);await p.changeSupply(tap);assert.equal(f.requests.length,2);
  p.onHide();assert.equal(p.data.supplySetup,null);assert.deepEqual(Array.from(p.data.supplyCircles),[]);
});
test('an ordinary member can read the rules but cannot request registration',async()=>{
  const f=fixture(false);await f.page.load();assert.equal(f.page.data.canManageSupply,false);
  await f.page.changeSupply({currentTarget:{dataset:{action:'enable'}}});assert.deepEqual(f.requests,[]);
});

test('the switch waits for a registered site and a server snapshot, locks during a write, and clears on hide',async()=>{
  const f=fixture(),p=f.page,on={detail:{value:true}},off={detail:{value:false}};
  await p.load();await p.toggleSupply(on);assert.equal(f.requests.length,0);
  f.sites.push({id:'bridge',lat:32,lng:118});
  let enabled=false,release;
  const read=f.api.room;
  f.api.room=async()=>{const s=await read();s.supplySetup.enabled=enabled;return s;};
  f.api.supplySettings=async(id,b)=>{
    f.requests.push(b);await new Promise(resolve=>{release=resolve;});enabled=b.action==='enable';
  };
  await p.load();const write=p.toggleSupply(on);await p.toggleSupply(off);
  assert.equal(p.data.saving,true);assert.equal(p.data.supplySetup.enabled,false);
  assert.deepEqual(f.requests.map(b=>b.action),['enable']);release();await write;
  assert.equal(p.data.supplyChecked,true);assert.equal(p.data.supplySetup.enabled,true);
  const closing=p.toggleSupply(off);p.onHide();release();await closing;
  assert.equal(p.data.supplySetup,null);
  p.active=true;await p.load();assert.equal(p.data.supplyChecked,false);assert.equal(p.data.supplySetup.siteCount,1);
  f.start();await p.load();await p.toggleSupply(on);assert.equal(f.requests.length,2);
});

test('an interrupted switch rolls back to the observed state and retries the same receipt',async()=>{
  const f=fixture(),p=f.page;f.sites.push({id:'bridge',lat:32,lng:118});await p.load();
  const on={detail:{value:true}};await p.toggleSupply(on);assert.equal(p.data.supplyChecked,false);
  assert.equal(p.data.error,'offline');await p.toggleSupply(on);
  assert.equal(f.requests.length,2);assert.equal(f.requests[0].commandId,f.requests[1].commandId);
  assert.equal(p.data.supplyChecked,p.data.supplySetup.enabled);
  const member=fixture(false);await member.page.load();await member.page.toggleSupply(on);
  assert.equal(member.requests.length,0);
});

test('a lost acknowledgement adopts the committed switch from a fresh room snapshot',async()=>{
  const f=fixture(),p=f.page;f.sites.push({id:'bridge',lat:32,lng:118});
  const read=f.api.room;let committed=false,writes=0;
  f.api.room=async()=>{const s=await read();s.supplySetup.enabled=committed;return s;};
  f.api.supplySettings=async()=>{writes++;committed=true;throw Error('reply lost');};
  await p.load();await p.toggleSupply({detail:{value:true}});await p.toggleSupply({detail:{value:true}});
  assert.equal(writes,1);assert.equal(p.data.supplyChecked,true);assert.equal(p.data.error,'');assert.equal(p.supplyRetry,null);
});
