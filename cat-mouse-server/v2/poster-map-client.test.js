'use strict';
// Page-level tests use only fake tracks, fake map bytes, and a fake canvas.
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.resolve(__dirname,'../../room-tools/pages/share/share.js'),'utf8');
const next=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(mapId='seu-jiulonghu-v1',mapLayer){
 let def,viewer='me';
 const calls=[],removed=[],stored=new Set();
 const raw={schema:'tracks-v1',scope:'self',coordinateSystem:'gcj02',matchId:'m',venue:{mapId},players:[{id:'me',points:[{lat:31.883,lng:118.82,accuracy:5,sampledAt:100,recordedAt:100,phase:'CHASING',segment:0}]}]};
 const api={session:async()=>{},tracks:async(id,scope)=>{assert.equal(id,'m');assert.equal(scope,'self');return raw;},posterMap:async()=>{calls.push('map');return mapResponse();}};
 const wx={env:{USER_DATA_PATH:'/tmp'},getStorageSync:key=>key==='v2UserId'?viewer:'',getFileSystemManager:()=>({writeFileSync:(p,b,enc)=>{assert.equal(enc,'base64');stored.add(p);},unlinkSync:p=>{removed.push(p);stored.delete(p);}}),canvasToTempFilePath:({success})=>success({tempFilePath:'/out'+calls.length+'.png'})};
 const catalog={get:id=>id==='native-gcj02-v1'?{id,nativeOnly:true}:id==='seu-jiulonghu-v1'?{id}:null};
 const poster={render:async(c,r,i,o)=>{calls.push(o?.kind||'pixel');return {notice:'ok'};}};
 vm.runInNewContext(source,{Page:x=>def=x,wx,Set,Promise,Error,Date,Number,require:id=>id.includes('/v2')?api:id.includes('presentation')?{metrics:()=>({})}:id.includes('track-export')?require('../../room-tools/utils/track-export'):id.includes('venue-catalog')?catalog:id.includes('venue-resources')?{ensure:async()=>{}}:poster});
 const p={...def,data:JSON.parse(JSON.stringify(def.data)),setData(o){Object.assign(this.data,o);}};
 p.onLoad({matchId:'m',mapLayer});p.active=true;p.viewer='me';p.canvas=async()=>({});
 return {p,api,raw,calls,stored,removed,setViewer:v=>viewer=v};
}
function mapResponse(){return {pngBase64:'iVBORw0KGgoAAAA',center:{lat:32,lng:118},zoom:15,width:800,height:800};}
test('every venue and incoming game layer exports the authorized Tencent image and releases it',async()=>{
 for(const venue of ['seu-jiulonghu-v1','native-gcj02-v1','unknown']){
  for(const input of ['pixel','model','standard',undefined]){
   const f=fixture(venue,input);await f.p.load();
   assert.equal(f.p.data.error,'');assert.deepEqual(f.calls,['map','standard']);assert.equal(f.p.data.sourceLabel,'腾讯地图');
   assert.ok(f.p.data.posterPath);assert.equal(f.stored.size,0);assert.ok(f.removed.some(x=>x.includes('poster-map-')));
  }
 }
});
test('AMap posters show the provider from the service',async()=>{
 const f=fixture();
 f.api.posterMap=async()=>({...mapResponse(),provider:'amap'});
 await f.p.load();
 assert.equal(f.p.data.sourceLabel,'高德地图');
 assert.ok(f.p.data.posterPath);
});
test('an unavailable basemap produces an actionable error and no substitute export',async()=>{
 for(const fault of [{status:404,code:'NOT_FOUND'},{code:'POSTER_MAP_NOT_CONFIGURED'},{code:'POSTER_MAP_UNAVAILABLE'},{errMsg:'request:fail timeout'}]){
  const f=fixture();f.api.posterMap=async()=>{throw Object.assign(Error('map failed'),fault);};
  await f.p.load();assert.ok(f.p.data.error);assert.equal(f.p.data.posterPath,'');assert.deepEqual(f.calls,[]);assert.equal(f.stored.size,0);
  if(fault.code)assert.match(f.p.data.error,/底图/);
  f.api.posterMap=async()=>mapResponse();await f.p.load();assert.ok(f.p.data.posterPath);assert.equal(f.p.data.error,'');
 }
});
test('a missing or foreign track, an auth rejection or an empty route can never authorize local drawing',async()=>{
 for(const fail of ['empty','foreign','all','track404','forbidden','expired']){
  const f=fixture('native-gcj02-v1');
  if(fail==='empty')f.raw.players[0].points=[];
  if(fail==='foreign')f.raw.players[0].id='someone-else';
  if(fail==='all')f.raw.scope='all';
  if(fail==='track404')f.api.tracks=async()=>{throw Object.assign(Error('missing'),{status:404});};
  if(fail==='forbidden'||fail==='expired')f.api.posterMap=async()=>{throw Object.assign(Error('denied'),fail==='forbidden'?{status:403}:{code:'TRACK_EXPIRED'});};
  await f.p.load();assert.equal(f.p.data.posterPath,'');assert.ok(f.p.data.error);assert.equal(f.stored.size,0);assert.deepEqual(f.calls,[]);
 }
});
test('duplicate generation is ignored and a late result after unload is discarded',async()=>{
 const f=fixture('native-gcj02-v1');let done;f.api.posterMap=()=>new Promise(resolve=>{done=resolve;});const work=f.p.load();await next();assert.equal(f.p.data.loading,true);await f.p.load();f.p.onUnload();done(mapResponse());await work;assert.equal(f.p.data.posterPath,'');assert.equal(f.stored.size,0);assert.deepEqual(f.calls,[]);
});
test('late map response after identity changes is discarded',async()=>{
 const f=fixture('native-gcj02-v1');let done;f.api.posterMap=()=>new Promise(resolve=>{done=resolve;});const work=f.p.load();await next();f.setViewer('other');done(mapResponse());await work;assert.equal(f.p.data.posterPath,'');assert.equal(f.stored.size,0);assert.deepEqual(f.calls,[]);
});
