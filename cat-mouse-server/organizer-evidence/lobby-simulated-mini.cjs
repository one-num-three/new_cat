'use strict';
// Run by lobby-simulated-browser.py against its disposable service. The wx transport
// uses real HTTP and loses one successful response before the page retries.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {origin,host,roomId}=JSON.parse(fs.readFileSync(0,'utf8'));
assert.equal(new URL(origin).hostname,'127.0.0.1');
const store=new Map([['v2Token',host.token],['v2UserId',host.id]]),commands=[];
global.wx={
  getStorageSync:key=>store.get(key),setStorageSync:(key,v)=>store.set(key,v),removeStorageSync:key=>store.delete(key),
  showToast(){},setNavigationBarTitle(){},
  async request(options){
    assert.equal(new URL(options.url).origin,origin);
    const write=options.method!=='GET';
    try{
      const result=await fetch(options.url,{method:options.method,headers:options.header,...(write?{body:JSON.stringify(options.data)}:{})});
      const data=await result.json();
      if(options.url.endsWith('/simulated-players')){
        commands.push(options.data.commandId);
        if(commands.length===1&&result.ok){options.fail(new Error('lost response'));return;}
      }
      options.success({statusCode:result.status,data});
    }catch(e){options.fail(e);}
  }
};
require('../../utils/config').baseUrl=origin;
let page;
global.Page=value=>{page=value;};
require('../../pages/room/room');
page.data={...page.data,roomId:'',owner:true};
page.active=true;page.setData=changes=>Object.assign(page.data,changes);
page.updateLocationSignal=()=>{};
async function run(){
  const native=require('../../utils/venue-catalog').options.findIndex(x=>x.id==='native-gcj02-v1');
  page.selectVenueMap({detail:{value:native}});
  let saved;
  wx.navigateTo=options=>{saved=options.events.venueSaved;};
  page.openVenueEditor();
  const venue={mapId:'native-gcj02-v1',lat:32,lng:118,radiusM:130,confirmed:true};
  saved({venue});
  assert.equal(page.data.nativeOnly,true);
  assert.equal(page.data.mapPreviewCircles[0].radius,130);
  assert.equal(page.data.mapPreviewMarkers[0].latitude,32);
  const boundary=[{lat:31.999,lng:117.999},{lat:32.001,lng:118},{lat:31.999,lng:118.001}];
  saved({venue:{...venue,boundary}});
  assert.equal(page.data.mapPreviewLat,32);assert.equal(page.data.mapPreviewLng,118);
  assert.equal(page.data.mapPreviewPolygons[0].points.length,3);assert.ok(page.data.mapPreviewScale>0);
  const template=fs.readFileSync(require.resolve('../../pages/room/room.wxml'),'utf8');
  assert.match(template,/<map [^>]*id="createVenueMap"[^>]*polygons="{{mapPreviewPolygons}}"[^>]*markers="{{mapPreviewMarkers}}"/);
  console.log('PASS custom venue editor return: create-page native map bound to circle, polygon, center, scale and meeting marker');
  page.data.roomId=roomId;
  await Promise.all([page.addSimulatedPlayer(),page.addSimulatedPlayer()]);
  assert.equal(commands.length,1);
  await page.addSimulatedPlayer();
  assert.equal(commands.length,2);assert.equal(commands[0],commands[1]);
  const until=Date.now()+12000;
  while(Date.now()<until){
    await page.refresh();
    if(page.data.mapPreviewMarkers.some(m=>m.callout?.content.includes('测试模拟'))&&page.data.readyCount===1)break;
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  assert.equal(page.data.roster.filter(p=>p.simulated).length,1);
  assert.equal(page.data.readyCount,1);
  assert.equal(page.data.mapPreviewMarkers.filter(m=>m.callout?.content.includes('测试模拟')).length,1);
  console.log('PASS WeChat preparation page handler: double tap, committed response loss, idempotent retry, ready roster and native map marker');
}
run().catch(e=>{console.error(e);process.exitCode=1;});
