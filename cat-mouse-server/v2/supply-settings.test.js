'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const markup=read('room-tools/pages/settings/settings.wxml');

function fixture(owner=true){
  const room={owner,version:3,match:null,settings:{mouseTeamVision:false},supplySetup:{enabled:false,siteCount:0}};
  const writes=[];
  function commit(body){
    assert.equal(body.expectedVersion,room.version);
    room.supplySetup.enabled=body.action==='enable';
    return {statusCode:200,data:{version:++room.version}};
  }
  const server={write:commit};
  const wx={
    getStorageSync:key=>({v2Token:'token',v2UserId:'member'}[key]||''),
    request:async req=>{
      if(req.method==='GET'){
        assert.equal(req.url,'/api/v2/rooms/room');
        req.success({statusCode:200,data:structuredClone(room)});
        return;
      }
      assert.equal(req.method,'PUT');
      assert.equal(req.url,'/api/v2/rooms/room/supply');
      writes.push(req.data);
      try{req.success(await server.write(req.data));}catch(e){req.fail(e);}
    }
  };
  const module={exports:{}};
  vm.runInNewContext(read('utils/v2.js'),{wx,module,require:()=>({mode:'direct',baseUrl:''})});
  let page;
  vm.runInNewContext(read('room-tools/pages/settings/settings.js'),{
    wx,Page:def=>{page=def;},require:p=>{
      if(p==='../../../utils/v2')return module.exports;
      if(p==='../../../utils/presentation')return {metrics:()=>({})};
      throw Error('Unexpected dependency: '+p);
    }
  });
  page.setData=patch=>Object.assign(page.data,patch);
  page.onLoad({roomId:'room'});page.active=true;
  return {page,room,writes,server,commit};
}

test('a host can enable roadside supply from a new lobby with only the switch and no GPS',async()=>{
  const {page,room,writes}=fixture();
  const button=markup.match(/<button[^>]*bindtap="toggleSupplyBtn"[^>]*>/)?.[0];
  assert.ok(button);
  assert.match(button,/disabled="{{!canManageSupply \|\| saving \|\| loading}}"/);
  assert.doesNotMatch(markup,/addHere|siteCount|changeSupply|siteConfirmOpen/);
  assert.match(markup,/公共主路.*人行道自动生成/);
  await page.load();
  assert.equal(page.data.canManageSupply,true);
  await page.toggleSupplyBtn();
  assert.equal(room.supplySetup.enabled,true);
  assert.equal(page.data.supplyChecked,true);
  assert.equal(writes.length,1);
  assert.deepEqual(Object.keys(writes[0]).sort(),['action','commandId','expectedVersion']);
  assert.equal(writes[0].action,'enable');
  assert.match(page.data.supplyMessage,/已保存/);
  await page.toggleSupplyBtn();
  assert.equal(page.data.supplyChecked,false);
  assert.equal(writes[1].action,'disable');
});

test('members and hosts in a live match can inspect but cannot change supply',async()=>{
  for(const owner of [true,false]){
    const {page,room,writes}=fixture(owner);
    room.supplySetup.enabled=true;
    if(owner)room.match={phase:'HIDING'};
    await page.load();
    assert.equal(page.data.canManageSupply,false);
    assert.equal(page.data.supplyChecked,true);
    await page.toggleSupplyBtn();
    assert.equal(writes.length,0);
  }
});

test('a pending switch prevents duplicate taps and a late reply cannot update a hidden page',async()=>{
  const {page,writes,server,commit}=fixture();
  let release;
  server.write=async body=>{await new Promise(resolve=>{release=resolve;});return commit(body);};
  await page.load();
  const pending=page.toggleSupplyBtn();await page.toggleSupplyBtn();
  assert.equal(writes.length,1);
  assert.equal(page.data.supplySetup.enabled,false);
  assert.equal(page.data.saving,true);
  page.onHide();release();await pending;
  assert.equal(page.data.supplySetup,null);
  assert.equal(page.data.supplyMessage,'');
  page.active=true;await page.load();
  assert.equal(page.data.supplyChecked,true);
});

test('an interrupted switch reuses the same receipt when retried',async()=>{
  const {page,writes,server,commit}=fixture();
  server.write=()=>{throw Error('offline');};
  await page.load();await page.toggleSupplyBtn();
  assert.equal(page.data.supplyChecked,false);
  assert.match(page.data.error,/未收到服务器响应/);
  server.write=commit;
  await page.toggleSupplyBtn();
  assert.equal(page.data.supplyChecked,true);
  assert.equal(writes[0].commandId,writes[1].commandId);
});

test('a lost acknowledgement is reconciled with the committed room snapshot',async()=>{
  const {page,writes,server,commit}=fixture();
  server.write=body=>{commit(body);throw Error('reply lost');};
  await page.load();await page.toggleSupplyBtn();
  assert.equal(writes.length,1);
  assert.equal(page.data.supplyChecked,true);
  assert.equal(page.data.error,'');
  assert.match(page.data.supplyMessage,/同步/);
});

test('field and road data errors give actionable feedback without enabling supply',async()=>{
  for(const [code,message] of [
    ['SUPPLY_NO_WALKABLE_ROAD',/调整活动范围/],
    ['SUPPLY_ROADS_UNAVAILABLE',/道路数据.*稍后/],
    ['SUPPLY_SITE_REQUIRED',/更新服务/]
  ]){
    const {page,server}=fixture();
    server.write=()=>({statusCode:400,data:{error:code}});
    await page.load();await page.toggleSupplyBtn();
    assert.equal(page.data.supplyChecked,false);
    assert.match(page.data.error,message);
    assert.doesNotMatch(page.data.error,/踩点|登记/);
  }
});
