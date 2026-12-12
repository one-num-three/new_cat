const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
function fixture(){
 let p,id=0;const timeouts=new Map(),timers=new Map(),files=new Map(),calls=[],api={config:{},token:async()=>({expiresAt:Date.now()+15000,qrPngBase64:'server-png'})};
 const wx={getStorageSync:()=> 'me',env:{USER_DATA_PATH:'/local'},getFileSystemManager:()=>({writeFileSync:(p,b)=>files.set(p,b),unlinkSync:p=>files.delete(p)})};
 const loc={start:()=>calls.push('start'),stop:()=>calls.push('stop')};
 vm.runInNewContext(fs.readFileSync(path.join(root,'pages/map/map.js'),'utf8'),{Page:d=>p=d,require:n=>['../../utils/play-camera-fit','../../utils/play-boundary'].includes(n)?require(n):n.endsWith('/native-map-camera')?require('../../utils/native-map-camera'):n.endsWith('/vision-fog')?require('../../utils/vision-fog'):n.includes('room-live')?require('../../utils/room-live'):n.includes('venue-boundary')?require('../../utils/venue-boundary'):n.includes('venue-catalog')?require('../../utils/venue-catalog'):n.includes('venue-resources')?require('../../utils/venue-resources'):n.includes('map-markers')?require('../../utils/map-markers'):n.includes('capture-flow')?require('../../utils/capture-flow'):n.includes('qr-protocol')?require('../../utils/qr-protocol'):n.includes('capture-proof')?require('../../utils/capture-proof'):n.includes('presentation')?require('../../utils/presentation'):n.includes('snapshot-v2')?require('../../utils/snapshot-v2'):n.includes('location-v2')?loc:api,wx,Date,Math,Number,Error,Promise,JSON,encodeURIComponent,setInterval:fn=>{timers.set(++id,fn);return id;},clearInterval:id=>timers.delete(id),setTimeout:fn=>{timeouts.set(++id,fn);return id;},clearTimeout:id=>timeouts.delete(id)});
 p.selectComponent=()=>null;p.setData=x=>Object.assign(p.data,x);p.active=true;p.data.roomId='r';p.realPoll=p.poll;p.poll=async()=>{};
 return {p,api,timers,timeouts,files,calls};
}
function snap(version=1,phase='CHASING') {return {version,serverTime:Date.now()+version,owner:false,venue:{lat:32,lng:118,radiusM:200},roster:[{id:'me',role:'mouse'},{id:'hidden',role:'cat',lat:99,lng:99}],visiblePositions:phase==='CHASING'?[{id:'me',lat:32.001,lng:118.001,accuracy:7}]:[],intel:[],match:{id:'match',phase,myRole:'mouse',myStatus:'active',captured:1,target:4,remainingMs:50000}};}
const settle=()=>new Promise(r=>setImmediate(r));

test('the short personal animation can be dismissed and removes its timer on detach',()=>{
  let component;const callbacks=new Map();
  vm.runInNewContext(fs.readFileSync(path.join(root,'components/capture-moment/capture-moment.js'),'utf8'),{
    Component:c=>component=c,setTimeout:(f,ms)=>{callbacks.set(ms,f);return ms;},clearTimeout:t=>callbacks.delete(t)
  });
  for(const action of ['tap','expire','detach']){
    const ctx={...component.methods,...component.lifetimes,...component.data,setData(x){Object.assign(this,x);}};
    ctx.attached();assert.equal(callbacks.size,1);
    if(action==='tap')ctx.dismiss();
    if(action==='expire')callbacks.get(2100)();
    if(action!=='detach')assert.equal(ctx.visible,false);
    ctx.detached();assert.equal(callbacks.size,0);
  }
});

test('native camera returning after the success callback keeps the in-flight capture alive',()=>{
  const {p}=fixture();
  p.captureEpoch=2;
  p.submittingCapture=true;
  p.setData({loading:true,checkingCode:true});
  p.onShow();
  assert.equal(p.captureEpoch,2);assert.equal(p.data.checkingCode,true);assert.equal(p.data.loading,true);
});

test('capture motion is personal, follows live events once and skips old snapshots, rulings and other rounds',async()=>{
  const initial={...snap(),roomId:'r',viewerId:'me'};
  initial.match.eventSeq=4;
  const at=initial.serverTime+100;
  const event={seq:5,kind:'CAPTURE',at,payload:{catId:'hunter',mouseId:'me'}};
  const captured={...initial,version:2,serverTime:at,events:[event],
    match:{...initial.match,myStatus:'captured',eventSeq:5,captured:2,capturedSpectate:true}};
  const {p,files}=fixture();
  p.apply(initial);p.showCode();await settle();assert.equal(files.size,1);
  p.apply(captured);
  assert.equal(files.size,0);assert.equal(p.data.codeOpen,false);
  assert.equal(p.data.captureMoments[0].key,'match-5');
  assert.equal(p.data.captureMoments[0].spectate,true);
  p.clearCaptureMotion();
  p.apply({...captured,serverTime:at+1});p.apply(initial);
  assert.equal(p.data.captureMoments.length,0);
  for(const patch of [
    {events:[]},{events:[{...event,kind:'RULING'}]},
    {events:[{...event,payload:{mouseId:'another'}}]},
    {serverTime:at+9000},{match:{...captured.match,id:'next'}},
    {match:{...captured.match,phase:'CANCELLED'}},
    {match:{...captured.match,myStatus:'active'}}
  ]){
    const {p}=fixture();p.apply(initial);p.apply({...captured,...patch});
    assert.ok(!p.data.captureMoments?.length);
  }
  const resumed=fixture().p;
  resumed.apply(initial);resumed.cleanup(false,true);resumed.active=true;
  resumed.apply(captured);assert.ok(!resumed.data.captureMoments?.length);
  for(const reconnect of [false,true]){
    const {p}=fixture();
    if(reconnect){p.apply(initial);p.setOffline('断线');}
    p.apply(captured);assert.ok(!p.data.captureMoments?.length);
  }
});

function lastScan(role){
  const cat=role==='cat',at=Date.now(),payload={catId:cat?'me':'hidden',mouseId:cat?'hidden':'me',captured:4};
  const start={...snap(),roomId:'r',viewerId:'me',serverTime:at};
  Object.assign(start.match,{eventSeq:10,captured:3,myRole:role});
  start.roster=[{id:'me',role,nickname:'小茶'},{id:'hidden',role:cat?'mouse':'cat',nickname:'花生'}];
  const result={outcome:'cat_win',reason:'capture_target'};
  const finish={...start,version:2,serverTime:at+1,visiblePositions:[],
    events:[{seq:11,kind:'CAPTURE',at,payload},{seq:12,kind:'RESULT',at,payload:result}],
    match:{...start.match,...result,phase:'FINISHED',endedAt:at,eventSeq:12,myStatus:cat?'active':'captured',captured:4}};
  return {start,finish};
}

test('final scan is a single terminal report for both players; review survives duplicates and stale play',async()=>{
  for(const role of ['cat','mouse']){
    const {p,files}=fixture(),{start,finish}=lastScan(role);
    p.apply(start);
    if(role==='mouse'){p.showCode();await settle();assert.equal(files.size,1);}
    p.apply(finish);
    assert.equal(p.data.terminal,true);
    assert.match(p.data.lastCaptureText,/花生/);
    assert.match(p.data.lastCaptureText,/4\/4/);
    assert.equal(p.data.captureMoments.length,0);
    assert.equal(files.size,0);
    p.openDrawer();
    assert.equal(p.data.drawerTab,'events');
    p.selectDrawerTab({currentTarget:{dataset:{tab:'team'}}});
    p.apply(finish);p.apply({...finish,serverTime:finish.serverTime+2});
    p.apply({...start,version:3,serverTime:finish.serverTime+4});
    assert.equal(p.data.match.phase,'FINISHED');
    assert.equal(p.data.drawer,true);
    assert.equal(p.data.drawerTab,'team');
    p.closeDrawer();p.drawerAnimationEnd({detail:{animationName:'sheetExit'}});
    assert.equal(p.data.drawer,false);
    assert.equal(p.data.match.id,'match');
    assert.equal(p.data.terminal,true);
  }
});

test('a live non-final scan arriving before HTTP plays for the cat once and retires the pending command',async()=>{
  const {p,api}=fixture(),{start,finish}=lastScan('cat');
  start.match.target=5;
  p.apply(start);
  let resolve;
  api.capture=()=>new Promise(ok=>{resolve=ok;});
  p.pendingCapture={matchId:'match',roomId:'r',eventSeq:10,commandId:'early',viewerId:'me'};
  const job=p.submitCapture();await settle();
  const live={...finish,events:finish.events.slice(0,1),match:{...start.match,captured:4,eventSeq:11}};
  p.apply(live);
  assert.equal(p.data.captureMoments[0].cat,true);
  assert.equal(p.pendingCapture,null);
  resolve({accepted:true,matchId:'match'});await job;
  p.clearCaptureMotion();p.apply({...live,serverTime:live.serverTime+1});
  assert.equal(p.data.captureMoments.length,0);
  assert.equal(p.data.captureRetry,false);
});

test('a ruling, missing result or cancellation never credits a final scan',()=>{
  const proof=require('../../utils/capture-proof').create();
  const {finish}=lastScan('cat');
  const [capture,result]=finish.events;
  for(const patch of [
    {events:[{...capture,kind:'RULING'},result]},
    {events:[{...capture,seq:12}]},
    {match:{...finish.match,reason:'host_finish'}},
    {match:{...finish.match,phase:'CANCELLED',outcome:'cancelled'}},
    {events:[{...capture,seq:8},result]}
  ])assert.equal(proof.finalCapture({...finish,...patch}),'');
});

test('lost response retries the same scan once; confirmed command retries reads only; result beats late HTTP',async()=>{
  const {p,api}=fixture(),{start,finish}=lastScan('cat');
  p.apply(start);
  const sent=[];
  api.capture=async(_,body)=>{
    sent.push(body.commandId);
    if(sent.length===1)throw Error('network timeout');
    return {accepted:true,matchId:'match',outcome:'cat_win'};
  };
  p.pendingCapture={matchId:'match',roomId:'r',token:'opaque',commandId:'same',eventSeq:10,viewerId:'me'};
  await Promise.all([p.submitCapture(),p.submitCapture()]);
  assert.equal(p.data.captureRetry,true);
  assert.deepEqual(sent,['same']);
  await p.retryCapture();
  assert.equal(p.data.captureRetry,true);
  p.poll=async()=>{p.apply(finish);};
  await p.retryCapture();
  assert.deepEqual(sent,['same','same']);
  assert.equal(p.data.captureRetry,false);
  assert.equal(p.data.terminal,true);
  assert.equal(p.pendingCapture,null);
  const other=fixture();
  other.p.apply(start);
  let reject;
  other.api.capture=()=>new Promise((_,no)=>{reject=no;});
  other.p.pendingCapture={matchId:'match',roomId:'r',commandId:'late',eventSeq:10,viewerId:'me'};
  const submit=other.p.submitCapture();await settle();
  other.p.apply(finish);reject(Error('response timeout'));await submit;
  assert.equal(other.p.data.terminal,true);
  assert.equal(other.p.data.checkingCode,false);
  assert.equal(other.p.data.error,'');
  assert.equal(other.p.data.captureRetry,false);
});

test('loss freezes only last authorized pins; alerts, camera, fog and card distances never use the held fixes',()=>{
 const {p}=fixture(),s=mouseSnapshot(1,49);
 s.roomId='r';s.roster=[{id:'me',role:'mouse',status:'active'},{id:'friend',role:'mouse',status:'active'},{id:'cat',role:'cat',status:'active'}];
 s.visiblePositions.push({id:'friend',lat:32.002,lng:118.002});p.apply(s);
 const known=p.data.geoData.points.find(p=>p.piece.key==='p/cat');
 const loss=(v,permissions)=>({...s,version:v,serverTime:s.serverTime+v*1000,visiblePositions:[],retainedEnemyIds:permissions});
 p.apply(loss(2,['cat','never-seen']));
 assert.equal(p.data.locationUnavailable,true);assert.equal(p.data.hasSelf,true);assert.equal(p.data.nearbyCat,false);assert.equal(p.encounterTarget,null);
 assert.equal(p.data.sharedEnemyCount,0);assert.equal(p.data.geoData.vision.centers.length,0);assert.equal(p.data.accuracyLines.length,0);
 for(const id of ['me','friend','cat']){
   const pin=p.data.geoData.points.find(p=>p.piece.key==='p/'+id);
   assert.equal(pin.piece.lastKnown,true);assert.equal(pin.piece.range,'');
 }
 assert.equal(p.data.geoData.points.some(p=>p.piece.key==='p/never-seen'),false);
 assert.equal(p.data.geoData.points.find(p=>p.tone==='enemy').lat,known.lat);
 p.setOffline('lost');assert.equal(p.data.geoData.points.every(p=>p.piece.lastKnown),true);assert.equal(p.data.supply,null);
 const old=p.data.geoData.points.find(p=>p.tone==='enemy');old.seenAt=Date.now()-31000;
 p.pinHistory.pins.get(old.piece.key).seenAt=old.seenAt;p.updateClock();
 assert.equal(p.data.geoData.points.some(p=>p.tone==='enemy'),false);
 p.apply(loss(3,[]));p.apply(loss(2,['cat']));assert.equal(p.data.geoData.points.some(p=>p.tone==='enemy'),false);
 const recovered={...s,version:4,serverTime:s.serverTime+4000};p.apply(recovered);
 assert.equal(p.data.locationUnavailable,false);assert.equal(p.data.geoData.points.some(p=>p.piece.lastKnown),false);
 const paused=loss(5,[]);paused.match={...s.match,phase:'PAUSED',pauseReason:'lost_position'};p.apply(paused);
 assert.ok(p.data.geoData.points.some(p=>p.piece.key==='p/me'&&p.piece.lastKnown));assert.equal(p.data.nearbyCat,false);
 const switched=loss(6,['cat']);switched.match={...s.match,id:'another-round'};p.apply(switched);
 assert.equal(p.data.geoData.points.some(p=>p.piece.kind!=='flag'),false);
 p.apply({...s,version:7,serverTime:s.serverTime+7000});p.setOffline('invalid','身份失效');assert.equal(p.data.geoData.points.length,0);
});

test('the last-pin cache never crosses a viewer, room, role, terminal result or spectator transition',()=>{
 const board=require('../../utils/board-pieces'),s=mouseSnapshot(1,40);
 s.roster=[{id:'me',role:'mouse',status:'active'},{id:'cat',role:'cat',status:'active'}];
 const cache=board.rememberPins(s,'me','r',board.scene(s,'me').points,null);
 for(const [viewer,room,patch] of [['other','r',{}],['me','other',{}],['me','r',{myRole:'cat'}],['me','r',{myStatus:'captured'}],['me','r',{myStatus:'left'}],['me','r',{phase:'CANCELLED'}]]){
   const view={...s,visiblePositions:[],retainedEnemyIds:['cat'],match:{...s.match,...patch}};
   const pins=[];board.rememberPins(view,viewer,room,pins,cache);assert.equal(pins.length,0);
 }
});

function mouseSnapshot(version,metres){
 const s=snap(version),me=s.visiblePositions[0];
 s.serverTime=100000+version*100;
 s.match.vision={mouseM:200,catM:300,mouseTeamShare:true};
 if(metres!=null)s.visiblePositions.push({id:'cat',role:'cat',relation:'enemy',visibility:'team',lat:me.lat+metres/6371000*180/Math.PI,lng:me.lng});
 return s;
}

test('100m warning and one 50m native zoom use only my fix and authorized cats',()=>{
 const {p}=fixture(),frames=[];
 p.data.artMode=false;
 p.setData=(patch,ready)=>{
   Object.assign(p.data,patch);
   if('latitude' in patch && patch.mapScale>=19)frames.push({...patch});
   ready?.();
 };
 p.apply(mouseSnapshot(1,100.01));assert.equal(p.data.nearbyCat,false);
 p.apply(mouseSnapshot(2,100));assert.equal(p.data.nearbyCat,true);
 p.apply(mouseSnapshot(3,50.01));assert.equal(frames.length,0);
 const close=mouseSnapshot(4,50);p.apply(close);assert.equal(frames.length,1);
 const [own,cat]=close.visiblePositions;
 assert.ok(frames[0].latitude>own.lat&&frames[0].latitude<cat.lat);
 assert.ok(Math.abs(frames[0].longitude-own.lng)<1e-8);
 for(const [v,d] of [[5,52],[6,49],[7,null],[8,48]])p.apply(mouseSnapshot(v,d));
 assert.equal(frames.length,1,'GPS jitter, temporary loss and repeated snapshots preserve the view');
 p.apply(mouseSnapshot(9,140));assert.equal(p.data.nearbyCat,false);
 p.apply(mouseSnapshot(10,40));assert.equal(frames.length,2,'a distinct approach can zoom once');
 p.onMapRegion({type:'end',detail:{type:'end',causedBy:'scale',scale:16,centerLocation:{latitude:31,longitude:119}}});
 p.apply(mouseSnapshot(11,48));assert.equal(frames.length,2,'manual browsing wins during the same encounter');
 p.apply(mouseSnapshot(12,170));p.apply(mouseSnapshot(13,30));assert.equal(frames.length,3,'a confirmed exit rearms the next approach');
 p.setOffline('断开');assert.equal(p.data.nearbyCat,false);
 const unknown=mouseSnapshot(14,null);unknown.allPositions=close.visiblePositions;unknown.nearbyCat=true;
 unknown.intel=[{cellLat:own.lat,cellLng:own.lng,radiusM:40}];p.apply(unknown);
 assert.equal(p.data.nearbyCat,false,'intelligence, omniscient coordinates and an old 200m flag cannot trigger the HUD');
 const noFix=mouseSnapshot(15,0);noFix.visiblePositions.shift();p.apply(noFix);assert.equal(p.data.nearbyCat,false);
 for(const [index,status] of ['captured','left','joining'].entries()){
   const s=mouseSnapshot(16+index,5);s.match.myStatus=status;p.apply(s);assert.equal(p.data.nearbyCat,false);
 }
 for(const [i,phase] of ['PAUSED','FINISHED','CANCELLED'].entries()){
   const s=mouseSnapshot(19+i,5);s.match.phase=phase;p.apply(s);assert.equal(p.data.nearbyCat,false);
 }
});

test('legacy coordinate-free alerts require the declared 100m server rule and cannot move any camera',()=>{
 const {p}=fixture();
 const s=mouseSnapshot(1,null);delete s.match.vision;s.nearbyCat=true;
 p.apply(s);assert.equal(p.data.nearbyCat,false);assert.equal(p.encounterTarget,null);
 p.apply({...s,version:2,catAlertRadiusM:120});assert.equal(p.data.nearbyCat,false);
 p.apply({...s,version:3,catAlertRadiusM:100});assert.equal(p.data.nearbyCat,true);assert.equal(p.encounterTarget,null);
});

test('nearby map points on opposite sides of the date line stay together in the native close-up',()=>{
 const {initialNative}=require('../../utils/play-camera-fit');
 const pair=[{lat:30,lng:179.9998},{lat:30,lng:-179.9998}];
 for(const points of [pair,[...pair].reverse()]){
   const view=initialNative(points,360,720);
   assert.ok(Math.abs(view.longitude)>179.9999);assert.equal(view.mapScale,19);
 }
});

test('explicitly locating oneself resumes future encounter framing after browsing',()=>{
 const {p}=fixture();let focuses=0;
 p.selectComponent=()=>({focusPoint(){focuses++;return true;},focusSelf(){return true;}});
 p.setData=(patch,after)=>{Object.assign(p.data,patch);after?.();};
 p.apply(mouseSnapshot(1,130));p.markManualCamera();p.apply(mouseSnapshot(2,80));
 p.locateSelf();p.apply(mouseSnapshot(3,42));assert.equal(focuses,1);
 p.apply(mouseSnapshot(4,45));assert.equal(focuses,1);
});

test('art and model wait for a projected pair and yield to a gesture before it is ready',()=>{
 for(const layer of ['art','model']){
   const {p}=fixture(),seen=[];let ready=false,v=0;
   p.data.artMode=layer==='art';p.data.modelMode=layer==='model';
   p.selectComponent=selector=>{
     assert.equal(selector,layer==='art'?'.venueArt':'.campusModel');
     return {focusPoint(tone,initial,key){if(ready)seen.push([tone,initial,key]);return ready;}};
   };
   p.setData=(patch,after)=>{Object.assign(p.data,patch);after?.();};
   p.apply(mouseSnapshot(++v,45));p.onMapReady();assert.deepEqual(seen,[]);
   ready=true;p.onMapReady();p.apply(mouseSnapshot(++v,44));p.onMapReady();
   assert.deepEqual(seen,[['self',true,'p/cat']]);
   p.apply(mouseSnapshot(++v,150));ready=false;p.apply(mouseSnapshot(++v,36));
   p.markManualCamera();ready=true;p.onMapReady();assert.equal(seen.length,1);
 }
});

test('supply drawer, measured countdown and true-radius map obey the current viewer snapshot',async()=>{
 const {p,api}=fixture(),s=snap(),zone={lat:32.001,lng:118.001,radiusM:50,window:0,remainingMs:90500};
 s.supply={kind:'cloak',zone,seconds:[16,26,34],inZone:true,confirmedMs:7500,points:6,held:false,cooldownMs:0,effectMs:0};
 p.apply(s);
 assert.equal(p.data.supply.status,'正在领取 · 7 / 10 秒');assert.equal(p.data.supply.levels.some(x=>x.enabled),false);
 assert.equal(p.data.geoData.supplyZone.radiusM,50);
 p.toggleMapMode();
 const ring=p.data.nativePolygons.find(poly=>poly.strokeColor==='#12766EFF');
 assert.ok(ring.zIndex>0 && ring.points.length===48);
 assert.equal(p.data.geoData.regions.length,0);
 const held=snap(2);held.supply={...s.supply,held:true,chargeWindow:0};p.apply(held);p.openDrawer({currentTarget:{dataset:{tab:'supply'}}});
 let attempts=0;const bodies=[];api.useSupply=async(id,b)=>{assert.equal(id,'r');bodies.push(b);if(!attempts++)throw Error('offline');return {points:2};};
 const tap={currentTarget:{dataset:{level:'3'}}};await p.useItem(tap);await p.useItem(tap);
 assert.equal(bodies.length,2);assert.equal(bodies[0].commandId,bodies[1].commandId);assert.equal(bodies[0].matchId,'match');
 const captured=snap(3);captured.match.myStatus='captured';p.apply(captured);
 assert.equal(p.data.supply,null);assert.equal(p.data.geoData.supplyZone,null);assert.equal(p.data.drawerTab,'team');
 p.setOffline('');await p.useItem(tap);assert.equal(bodies.length,2);assert.equal(p.data.supply,null);
});

test('public supply location remains visible without a private inventory until the published wave ends',()=>{
 const {p}=fixture(),s=snap();
 s.match.myStatus='captured';s.visiblePositions=[];
 s.supplyZone={lat:32.006,lng:118.006,radiusM:50,openedAt:s.serverTime,closesAt:s.serverTime+30000};
 p.apply(s);assert.equal(p.data.supply,null);assert.equal(p.data.geoData.supplyZone.lng,s.supplyZone.lng);
 let tone;p.selectComponent=()=>({focusPoint:key=>{tone=key;return true;}});p.focusSupply();
 assert.equal(tone,'supply');assert.equal(p.data.artMode,true);
 p.toggleMapMode();
 assert.ok(p.data.nativePolygons.some(poly=>poly.zIndex===6));
 p.zoneExpiresAt=Date.now()-1;
 const set=p.setData;p.setData=patch=>{set(patch);if('geoData.supplyZone' in patch)p.data.geoData.supplyZone=patch['geoData.supplyZone'];};
 p.updateClock();assert.equal(p.data.geoData.supplyZone,null);assert.ok(!p.data.nativePolygons.some(poly=>poly.zIndex===6));
 const paused={...s,version:2,match:{...s.match,phase:'PAUSED'}};p.apply(paused);assert.equal(p.data.geoData.supplyZone,null);
});

test('campus map retains the last self pin while disconnected and clears it when hidden',()=>{
 const catalog=require('../../utils/venue-catalog');
 for(const id of ['seu-jiulonghu-v1','seu-sipailou-v1']){
  const {p}=fixture(),s=snap();s.venue={...s.venue,mapId:id};p.apply(s);
  p.setOffline('lost');assert.equal(p.data.venueMapId,id);assert.equal(p.data.parkArt,catalog.get(id).src);assert.equal(p.data.geoData.points[0].piece.state,'weak');assert.equal(p.data.markers.length,1);
  p.cleanup();assert.equal(p.data.geoData.points.length,0);assert.equal(p.pinHistory,null);assert.equal(p.data.venueMapId,id);assert.equal(p.data.parkArt,catalog.get(id).src);
  p.active=true;p.apply({...s,version:2});assert.equal(p.data.offline,false);assert.equal(p.data.venueMapId,id);assert.ok(p.data.geoData.points.length>0);
 }
});
test('map code sheet reuses server PNG, one timer and existing position subscription',async()=>{
 const f=fixture(),p=f.p;p.apply(snap());assert.deepEqual(f.calls,['start']);
 p.showCode();p.showCode();await settle();assert.equal(p.data.codeOpen,true);assert.equal(f.timers.size,1);assert.equal(f.files.size,1);assert.equal([...f.files.values()][0],'server-png');assert.deepEqual(f.calls,['start']);
 p.closeCode();assert.equal(f.timers.size,0);assert.equal(f.files.size,0);assert.equal(p.data.codeOpen,false);assert.deepEqual(f.calls,['start']);
});
test('late code responses cannot restore hidden, disconnected, captured or changed-match sheets',async()=>{
 for(const stop of ['close','offline','paused','captured','newMatch','hide']){
  const f=fixture(),p=f.p;let resolve;p.apply(snap());f.api.token=()=>new Promise(r=>resolve=r);p.showCode();
  if(stop==='close')p.closeCode();if(stop==='offline')p.setOffline('lost');if(stop==='paused')p.apply(snap(2,'PAUSED'));
  if(stop==='captured'){const s=snap(2);s.match.myStatus='captured';s.visiblePositions=[];p.apply(s);}
  if(stop==='newMatch'){const s=snap(2);s.match.id='next';p.apply(s);}if(stop==='hide')p.cleanup();
  resolve({expiresAt:Date.now()+15000,qrPngBase64:'late-png'});await settle();assert.equal(p.data.codeOpen,false,stop);assert.equal(f.files.size,0,stop);assert.equal(f.timers.size,0,stop);
 }
});
test('manual camera survives snapshots and explicit locate returns only once at the chosen zoom',()=>{
 const {p}=fixture();p.data.artMode=false;p.apply(snap());
 const point={latitude:31.9,longitude:117.9},writes=[];
 p.setData=(patch,done)=>{writes.push(patch);Object.assign(p.data,patch);done?.();};
 p.onMapRegion({type:'end',causedBy:'gesture',detail:{scale:15.75,centerLocation:point}});
 p.apply(snap(2));assert.deepEqual(p.nativeViewport,{...point,mapScale:15.75});assert.equal(p.nativePieceScale,15.75);
 assert.ok(writes.every(patch=>!('mapScale' in patch||'latitude' in patch||'longitude' in patch)));
 p.locateSelf();assert.equal(p.data.latitude,32.001);assert.equal(p.data.mapScale,15.75);
 const moved=snap(3);moved.visiblePositions[0].lat+=.001;p.apply(moved);assert.equal(p.data.latitude,32.001);
});

test('dragging before the first fix wins and a snapshot for a different room never seeds this map',()=>{
 const {p}=fixture();p.data.artMode=false;
 p.onMapRegion({type:'end',detail:{causedBy:'drag',scale:16,centerLocation:{latitude:31.9,longitude:117.9}}});
 const elsewhere=snap(7);elsewhere.roomId='other-room';p.apply(elsewhere);assert.equal(p.data.match,null);
 const first=snap(1);first.roomId='r';p.apply(first);
 assert.ok(p.data.match);assert.deepEqual(p.nativeViewport,{latitude:31.9,longitude:117.9,mapScale:16});
});
test('polygon venue displays the public boundary on both maps and clears it on disconnect',()=>{
 const {p}=fixture(),s=snap();s.venue={lat:32,lng:118,confirmed:true,boundary:[{lat:31.999,lng:117.999},{lat:31.999,lng:118.001},{lat:32.001,lng:118.001},{lat:32.001,lng:117.999}]};p.apply(s);assert.equal(p.data.venuePolygons.length,1);assert.equal(p.data.circles.length,0);assert.deepEqual(JSON.parse(JSON.stringify(p.data.geoData.boundary)),s.venue.boundary);assert.equal(p.data.markers.length,2);p.setOffline('lost');assert.deepEqual(JSON.parse(JSON.stringify(p.data.venuePolygons)),[]);assert.equal(p.data.geoData.boundary,undefined);
});

test('fresh team GPS updates move the fog without camera writes, and a newer lobby snapshot withdraws it',()=>{
 const {p}=fixture(),s=snap();p.data.artMode=false;
 s.roomId='r';s.match.vision={catM:300,mouseM:200,teamShare:true};
 s.roster.push({id:'ally',role:'mouse',status:'active'});
 s.visiblePositions.push({id:'ally',lat:32.003,lng:118.004});
 const writes=[];p.setData=patch=>{writes.push(patch);Object.assign(p.data,patch);};
 p.apply(s);assert.equal(p.data.geoData.vision.centers.length,2);assert.ok(p.data.nativePolygons.length>4);
 assert.equal(p.data.circles.length,0,'team sight is expressed by the illuminated union');
 assert.equal(p.data.geoData.points.filter(point=>point.piece.kind!=='flag').length,2);
 assert.ok(p.data.geoData.accuracyRing.length>0);assert.equal(p.data.accuracyLines[0].dottedLine,true);
 p.onMapRegion({type:'end',detail:{causedBy:'drag',centerLocation:{latitude:31.99,longitude:117.99},scale:16}});
 writes.length=0;
 p.apply({...s,version:2,visiblePositions:[s.visiblePositions[0]]});
 assert.equal(p.data.geoData.vision.centers.length,1);
 assert.ok(writes.every(patch=>!('latitude' in patch)&&!('longitude' in patch)&&!('mapScale' in patch)));
 p.apply({...s,version:3,match:null});assert.equal(p.data.match,null);assert.equal(p.data.nativePolygons.length,0);
 p.apply(s);assert.equal(p.data.match,null);assert.equal(p.data.geoData.vision,undefined);
});
test('offline and invalid models cannot invent self position or expose hidden roster coordinates',()=>{
 const {p}=fixture();p.apply(snap());assert.equal(p.data.markers.length,2);assert.equal(p.data.geoData.points.length,2);assert.ok([...p.data.geoData.points,...p.data.geoData.regions,...(p.data.geoData.boundary||[])].every(q=>q.lat!==99&&q.lng!==99));assert.equal(p.data.artMode,true);p.locateSelf();assert.match(p.data.error,/超出此图参考/);p.toggleMapMode();assert.equal(p.data.artMode,false);p.setOffline('lost');assert.equal(p.data.hasSelf,true);assert.equal(p.data.geoData.points.length,1);assert.equal(p.data.geoData.points[0].lat,32.001);assert.equal(p.data.geoData.points[0].piece.lastKnown,true);assert.equal(p.data.locationUnavailable,true);
});
test('drawer closes only after exit animation and swipe competes only on its grip',()=>{
 const {p}=fixture();p.openDrawer({currentTarget:{dataset:{tab:'rules'}}});assert.equal(p.data.drawerTab,'rules');p.sheetTouchStart({touches:[{clientX:100,clientY:10}]});p.sheetTouchEnd({changedTouches:[{clientX:105,clientY:90}]});assert.equal(p.data.drawer,true);assert.equal(p.data.drawerClosing,true);p.drawerAnimationEnd({detail:{animationName:'sheetEnter'}});assert.equal(p.data.drawer,true);p.drawerAnimationEnd({detail:{animationName:'sheetExit'}});assert.equal(p.data.drawer,false);
});
test('failed and expired proof never render a stale image; retry uses same live match',async()=>{
 const f=fixture(),p=f.p;p.apply(snap());p.showCode();await settle();assert.equal(f.files.size,1);f.api.token=async()=>({expiresAt:Date.now()-1,qrPngBase64:'expired'});await p.refresh();assert.equal(p.data.image,'');assert.equal(f.files.size,0);assert.match(p.data.codeError,/过期/);p.closeCode();
});

test('fixed compact header survives tray folds without changing authoritative match or positions',()=>{const {p,calls}=fixture();p.apply(snap());const m=p.data.match,g=p.data.geoData;p.toggleTray();assert.equal(p.toggleHud,undefined);assert.equal(p.data.trayExpanded,false);assert.equal(p.data.match,m);assert.equal(p.data.geoData,g);assert.deepEqual(calls,['start']);p.toggleTray();assert.equal(p.data.trayExpanded,true);});

test('visible map zoom controls delegate art camera and keep native map scale within bounds',()=>{
 const {p,calls}=fixture();p.apply(snap());const match=p.data.match,zoom=[];p.selectComponent=()=>({zoomIn:()=>zoom.push(1),zoomOut:()=>zoom.push(-1)});p.zoomMapIn();p.zoomMapOut();assert.deepEqual(zoom,[1,-1]);p.data.artMode=false;for(let i=0;i<30;i++)p.zoomMapIn();assert.equal(p.data.mapScale,20);for(let i=0;i<30;i++)p.zoomMapOut();assert.equal(p.data.mapScale,3);assert.equal(p.data.match,match);assert.deepEqual(calls,['start']);
});

test('hide clears tactical positions and rejects a delayed poll after returning to the page',async()=>{
 const {p,api}=fixture();p.apply(snap());let oldResolve,newResolve;api.room=()=>new Promise(r=>oldResolve=r);const old=p.realPoll();
 p.cleanup();assert.equal(p.data.geoData.points.length,0);assert.equal(p.data.geoData.regions.length,0);assert.equal(p.data.offline,true);assert.equal(p.data.hasSelf,false);
 p.active=true;api.room=()=>new Promise(r=>newResolve=r);const current=p.realPoll();oldResolve(snap(20));await old;assert.equal(p.fetching,true);assert.equal(p.data.geoData.points.length,0);
 newResolve(snap(3));await current;assert.equal(p.data.version,3);assert.equal(p.fetching,false);assert.equal(p.data.offline,false);
});

test('drawer exit fallback removes mask without native animation event and cleans pending timer on hide',()=>{const {p,timeouts}=fixture();p.openDrawer();p.closeDrawer();assert.equal(timeouts.size,1);[...timeouts.values()][0]();assert.equal(p.data.drawer,false);p.openDrawer();p.closeDrawer();p.cleanup();assert.equal(p.data.drawer,false);assert.equal(p.drawerExitTimer,null);});

test('tray downward and upward grip gestures snap to state, suppress duplicate tap, and cancel safely',()=>{
 const {p}=fixture();const event=(x,y)=>({touches:[{clientX:x,clientY:y}]});p.trayTouchStart(event(100,100));p.trayTouchMove(event(101,160));assert.equal(p.data.trayDragging,true);assert.equal(p.data.trayDragY,60);p.trayTouchEnd();assert.equal(p.data.trayExpanded,false);p.toggleTray();assert.equal(p.data.trayExpanded,false);
 p._traySuppressUntil=0;p.trayTouchStart(event(100,200));p.trayTouchMove(event(100,150));p.trayTouchEnd();assert.equal(p.data.trayExpanded,true);
 p.trayTouchStart(event(100,100));p.trayTouchMove(event(180,105));p.trayTouchEnd();p.toggleTray();assert.equal(p.data.trayExpanded,true);assert.equal(p.data.trayDragging,false);
 p.trayTouchStart(event(100,100));p.trayTouchMove({touches:[{clientX:100,clientY:130},{clientX:140,clientY:130}]});assert.equal(p._trayGesture,null);assert.equal(p.data.trayDragY,0);
 p.trayTouchStart(event(100,100));p.trayTouchMove(event(100,120));p.cleanup();assert.equal(p.data.trayDragging,false);assert.equal(p.data.trayDragY,0);
});


test('new pixel markers use only authorized positions, share anchors and retain last known allies on disconnect',()=>{
 const {p}=fixture(),s=snap();s.visiblePositions.push({id:'friend',lat:32.002,lng:118.002});s.roster.push({id:'friend',role:'mouse'});p.apply(s);
 const board=require('../../utils/board-pieces');assert.equal(p.data.markers.length,3);
 for(const point of p.data.geoData.points){
   const m=p.data.markers.find(m=>m.id===point.id),icon=board.geometry(point.piece);
   assert.match(m.iconPath,/board-pieces/);assert.deepEqual(JSON.parse(JSON.stringify(m.anchor)),icon.anchor);
   assert.equal(m.width,icon.width);assert.equal(m.height,icon.height);assert.equal(m.callout,undefined);
 }
 assert.ok(!JSON.stringify(p.data.markers).includes('hidden'));assert.equal(p.data.geoData.points.length,3);p.setOffline('lost');assert.equal(p.data.markers.length,2);assert.ok(p.data.geoData.points.every(p=>p.piece.lastKnown));
});
