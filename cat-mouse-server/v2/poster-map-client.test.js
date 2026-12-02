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
 const raw={schema:'tracks-v1',scope:'self',matchId:'m',venue:{mapId},players:[{id:'me',points:[]}]};
 const api={session:async()=>{},tracks:async(id,scope)=>{assert.equal(id,'m');assert.equal(scope,'self');return raw;},posterMap:async()=>{calls.push('map');return mapResponse();}};
 const wx={env:{USER_DATA_PATH:'/tmp'},getStorageSync:key=>key==='v2UserId'?viewer:'',getFileSystemManager:()=>({writeFileSync:(p,b,enc)=>{assert.equal(enc,'base64');stored.add(p);},unlinkSync:p=>{removed.push(p);stored.delete(p);}}),canvasToTempFilePath:({success})=>success({tempFilePath:'/out'+calls.length+'.png'})};
 const catalog={get:id=>id==='native-gcj02-v1'?{id,nativeOnly:true}:id==='seu-jiulonghu-v1'?{id}:null};
 const poster={render:async(c,r,i,o)=>{calls.push(o?.kind||'pixel');return {notice:'ok'};}};
 vm.runInNewContext(source,{Page:x=>def=x,wx,Set,Promise,Error,Date,Number,require:id=>id.includes('/v2')?api:id.includes('presentation')?{metrics:()=>({})}:id.includes('venue-catalog')?catalog:id.includes('venue-resources')?{ensure:async()=>{}}:poster});
 const p={...def,data:JSON.parse(JSON.stringify(def.data)),setData(o){Object.assign(this.data,o);}};
 p.onLoad({matchId:'m',mapLayer});p.active=true;p.viewer='me';p.canvas=async()=>({});
 return {p,api,calls,stored,removed,setViewer:v=>viewer=v};
}
function mapResponse(){return {pngBase64:'iVBORw0KGgoAAAA',center:{lat:32,lng:118},zoom:15,width:800,height:800};}
test('pixel venue defaults to pixel, switches to ordinary map, and cleans temporary files',async()=>{
 const f=fixture();await f.p.load();assert.equal(f.p.data.mapLayer,'pixel');assert.equal(f.p.data.canPixel,true);assert.deepEqual(f.calls,['pixel']);assert.equal(f.p.data.posterPath,'/out1.png');
 f.p.selectLayer({currentTarget:{dataset:{layer:'standard'}}});await next();assert.deepEqual(f.calls,['pixel','map','standard']);assert.equal(f.p.data.mapLayer,'standard');assert.equal(f.stored.size,0);assert.ok(f.removed.includes('/out1.png'));assert.ok(f.removed.some(x=>x.includes('poster-map-')));
});
test('native and unknown venues use only ordinary map',async()=>{
 for(const mapId of ['native-gcj02-v1','unknown']){const f=fixture(mapId);await f.p.load();assert.equal(f.p.data.mapLayer,'standard');assert.equal(f.p.data.canPixel,false);assert.deepEqual(f.calls,['map','standard']);}
});
test('poster honors the game layer and explains the 3D fallback',async()=>{
 for(const [input,expected,threeD] of [['pixel','pixel',false],['standard','standard',false],['model','standard',true],['invalid','pixel',false]]){const f=fixture('seu-jiulonghu-v1',input);await f.p.load();assert.equal(f.p.data.mapLayer,expected);assert.equal(f.p.data.source3D,threeD);}
 const f=fixture('native-gcj02-v1','pixel');await f.p.load();assert.equal(f.p.data.mapLayer,'standard');
});
test('map request failure shows useful error and leaves no poster',async()=>{
 const f=fixture('native-gcj02-v1');f.api.posterMap=async()=>{throw new Error('普通地图服务尚未配置');};await f.p.load();assert.match(f.p.data.error,/尚未配置/);assert.equal(f.p.data.posterPath,'');assert.equal(f.stored.size,0);
});
test('switch is disabled during map generation and a late result after unload is discarded',async()=>{
 const f=fixture('native-gcj02-v1');let done;f.api.posterMap=()=>new Promise(resolve=>{done=resolve;});const work=f.p.load();await next();assert.equal(f.p.data.loading,true);f.p.selectLayer({currentTarget:{dataset:{layer:'pixel'}}});assert.equal(f.p.data.mapLayer,'standard');f.p.onUnload();done(mapResponse());await work;assert.equal(f.p.data.posterPath,'');assert.equal(f.stored.size,0);assert.deepEqual(f.calls,[]);
});
test('late map response after identity changes is discarded',async()=>{
 const f=fixture('native-gcj02-v1');let done;f.api.posterMap=()=>new Promise(resolve=>{done=resolve;});const work=f.p.load();await next();f.setViewer('other');done(mapResponse());await work;assert.equal(f.p.data.posterPath,'');assert.equal(f.stored.size,0);assert.deepEqual(f.calls,[]);
});
