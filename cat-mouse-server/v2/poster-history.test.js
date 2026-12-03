const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const local=require('../../room-tools/utils/poster-local-map'),poster=require('../../room-tools/utils/track-poster');
const root=path.resolve(__dirname,'../..');
const id=randomUUID(),viewer=randomUUID(),other=randomUUID(),now=Date.now();
const fix=(lat,lng,t=now)=>({lat,lng,sampledAt:t,recordedAt:t,accuracy:8,phase:'CHASING',segment:0});
const native=require('../../utils/native-venue');

test('offline ordinary maps follow GPS in both axes, carry attribution, and never substitute a nearby campus',()=>{
 for(const [site,lat,lng] of [['xuanwu-v4',32.068,118.795],['seu-jiulonghu-v1',31.884,118.824],['seu-sipailou-v1',32.054,118.793],['',31.304,121.48]]){
  const points=[fix(lat,lng),fix(lat+.00002,lng+.00003,now+2000)],layer=local.layerFor(points);
  assert.equal(layer.kind,site?'streets':'trace');
  if(site){const image=fs.readFileSync(path.join(root,layer.path));assert.ok(layer.path.endsWith(site+'.png'));assert.ok(image.includes(Buffer.from('OpenStreetMap')));}
  const raw={schema:'tracks-v1',scope:'self',coordinateSystem:'gcj02',players:[{role:'cat',points}]};
  const data=poster.prepare(raw,native,layer),[a,b]=data.runs[0];
  assert.ok(a.x<b.x&&a.y>b.y);
  const printed=[],ctx=new Proxy({measureText:()=>({width:10}),fillText:t=>printed.push(t)},{get:(obj,key)=>obj[key]||(()=>{})});
  poster.paint(ctx,site?{}:null,{},data,native,{});
  assert.ok(printed.some(t=>site?/OpenStreetMap/.test(t):/本人 GPS 轨迹示意 · 无街道底图/.test(t)));
 }
 assert.equal(local.layerFor([fix(31.884,118.824),fix(31.304,121.48,now+2000)]).kind,'trace');
 assert.throws(()=>local.layerFor([]),/没有有效 GPS/);
 assert.throws(()=>local.layerFor([{...fix(32,118),accuracy:100}]),/没有有效 GPS/);
});

function history(records, tracks) {
 let def,current=viewer;const calls=[],urls=[],storage=new Map([['v2MatchHistory',records]]);
 const wx={getStorageSync:k=>k==='v2UserId'?current:storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),navigateTo:o=>urls.push(o.url)};
 const api={session:async()=>{},tracks:async(id,scope)=>{calls.push([id,scope]);return tracks(id,scope);}};
 vm.runInNewContext(fs.readFileSync(path.join(root,'room-tools/pages/history/history.js'),'utf8'),{
  Page:p=>def=p,wx,require:id=>id.endsWith('/v2')?api:id.includes('venue-catalog')?{get:()=>native}:{metrics:()=>({})}
 });
 const p={...def,data:{...def.data},setData(d){Object.assign(this.data,d);}};p.onShow();
 return {p,calls,urls,storage,switchTo:v=>{current=v;}};
}
test('failure to decode a bundled street map still renders an attributed-as-schematic personal route',async()=>{
 const points=[fix(31.884,118.824),fix(31.88402,118.82403,now+2000)];
 const raw={schema:'tracks-v1',scope:'self',coordinateSystem:'gcj02',players:[{role:'cat',points}]};
 const drawn=[],ctx=new Proxy({measureText:()=>({width:10}),fillText:t=>drawn.push(t)},{get:(o,k)=>o[k]||(()=>{})});
 const canvas={getContext:()=>ctx,createImage:()=>({set src(value){
  if(value.includes('poster-streets')){this.onerror();return;}
  this.width=value.includes('track-share-frame')?941:192;this.height=this.width===941?1672:192;this.onload();
 }})};
 const data=await poster.render(canvas,raw,native,local.layerFor(points));
 assert.equal(data.kind,'trace');assert.ok(drawn.some(s=>s.includes('无街道底图')));
});
function record(matchId=id,extra={}){return {matchId,viewerId:viewer,endedAt:now-1000,myRole:'mouse',outcome:'mouse_win',nativeOnly:true,trackVersion:'tracks-v1',...extra};}
const click=id=>({currentTarget:{dataset:{id,owner:true}}});
test('native history links use the actual account and scope, hide expired records, and do not leak another account on logout',()=>{
 const old=randomUUID();const f=history([record(),record(other,{viewerId:other}),record(old,{endedAt:now-8*86400000})]);
 assert.equal(f.p.data.records.length,2);assert.ok(f.p.data.records[0].canPoster);assert.equal(f.p.data.records[1].trackValid,false);
 f.p.openTracks(click(id));f.p.openPoster(click(id));f.p.openPoster(click(other));f.p.openPoster(click(old));
 assert.deepEqual(f.urls,['/room-tools/pages/tracks/tracks?matchId='+id+'&scope=self','/room-tools/pages/share/share?matchId='+id]);
 f.switchTo('');f.p.openTracks(click(id));f.p.onShow();assert.equal(f.p.data.records.length,0);assert.equal(f.urls.length,2);
});
test('legacy unbound records stay hidden until the current user is verified; old labels, role and owner are never inherited',async()=>{
 const foreign=randomUUID(),raw={matchId:id,schema:'tracks-v1',scope:'self',outcome:'mouse_win',endedAt:now-500,venue:{mapId:native.id},players:[{id:viewer,role:'mouse'}]};
 const f=history([record(id,{viewerId:'',myRole:'cat',owner:true,venueName:'private-other'}),record(foreign,{viewerId:''})],async key=>{
  if(key===foreign)throw Object.assign(Error('FORBIDDEN'),{status:403});return raw;
 });
 assert.equal(f.p.data.records.length,0);assert.equal(f.p.data.canRecover,true);await f.p.recoverLegacy();
 assert.deepEqual(f.calls,[[id,'self'],[foreign,'self']]);const recovered=f.p.data.records[0];
 assert.equal(f.p.data.records.length,1);assert.equal(recovered.myRole,'mouse');assert.equal(recovered.venueName,native.label);
 assert.equal(recovered.owner,false);assert.ok(recovered.canPoster);
 f.p.confirmClear();f.p.onShow();assert.equal(f.p.data.records.length,0);assert.equal(f.storage.get('v2MatchHistory').some(r=>r.matchId===id),false);
});
test('a late legacy-track response after identity change cannot claim a record',async()=>{
 let resolve;const f=history([record(id,{viewerId:''})],()=>new Promise(r=>{resolve=r;}));
 const progress=f.p.recoverLegacy();await new Promise(setImmediate);f.switchTo(other);
 resolve({matchId:id,schema:'tracks-v1',scope:'self',endedAt:now,players:[{id:viewer}]});await progress;
 f.p.onShow();assert.equal(f.p.data.records.length,0);assert.equal(f.storage.get('v2MatchHistory')[0].viewerId,'');
});
test('an archived referee-owner can read the all-team file, never an invented self track',async()=>{
 const tracks=require('./tracks'),result={ownerId:viewer,trackVersion:'tracks-v1',endedAt:now,participants:[{id:other,role:'cat'}]};
 const store={query:async sql=>({rows:sql.includes('FROM match_results')?[{result}]:[]})};
 assert.equal((await tracks.read(store,id,viewer,'all',now)).players[0].id,other);
 await assert.rejects(tracks.read(store,id,viewer,'self',now),/FORBIDDEN/);
 await assert.rejects(tracks.read(store,id,other,'all',now),/FORBIDDEN/);
 await assert.rejects(tracks.read(store,id,randomUUID(),'self',now),/FORBIDDEN/);
});
