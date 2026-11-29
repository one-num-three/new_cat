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
  return {page,requests,get fixes(){return fixes;},confirm:()=>{confirmed=true;},start:()=>{phase='HIDING';}};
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
