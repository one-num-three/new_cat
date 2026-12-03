'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const board=require('../../utils/board-pieces'),fit=require('../../utils/play-camera-fit');
const boundary=require('../../utils/play-boundary'),fog=require('../../utils/vision-fog');
const origin={lat:31.88,lng:118.82};
const people=[
 ['me','本人','mouse',0,0],['a','小菊','cat',.00045,.00025],['b','小林','cat',.00048,.00025],['c','小米','cat',.0005,.00025]
];
function snapshot(){
  return {serverTime:10000,venue:origin,viewerId:'me',match:{phase:'HIDING',myRole:'mouse',myStatus:'active'},
    roster:people.map(([id,nickname,role])=>({id,nickname,role,status:'active'})),
    visiblePositions:people.map(([id,,role,x,y])=>({id,role,lat:origin.lat+y,lng:origin.lng+x,visibility:'team',relation:id==='me'?'self':'enemy'}))};
}
test('dense cross-team markers keep the real self anchor, hide names, and count players exactly once',()=>{
  const s=snapshot(),points=board.scene(s,'me').points;
  const groups=board.layout(points.map(p=>({...p,x:p.id===1||p.id===1000?2:50,y:0})));
  assert.deepEqual(groups.map(g=>[g.piece.kind,g.count]),[['self',1],['cat',3]]);
  assert.equal(groups[0].x,2);assert.deepEqual(groups[0].hitKeys,['p/me','venue']);
  const cluster=groups[1];assert.equal(board.card(points,cluster.keys,cluster.keys[1]).name,'小林');
  const visible=points.filter(p=>p.piece.key!==cluster.keys[1]);assert.equal(board.card(visible,cluster.keys,cluster.keys[1]),null);
  const same=board.layout(points.map(p=>({...p,x:0,y:0})));assert.equal(same.length,1);assert.equal(same[0].count,4);
  assert.deepEqual(same[0].keys,board.layout(points.reverse().map(p=>({...p,x:0,y:0})))[0].keys);
});
test('zoom splits actual fixes and single shared opponents carry a pictogram on all map layers',()=>{
  const points=board.scene(snapshot(),'me').points;
  const near=points.filter(p=>p.tone==='enemy').map((p,i)=>({...p,x:i*15,y:1}));
  assert.equal(board.layout(near,1).length,1);assert.equal(board.layout(near,4).length,3);
  for(const pin of board.layout(near,4)){
    assert.match(pin.sprite,/-shared\.png$/);
    assert.ok(fs.existsSync(path.resolve(__dirname,'../..','.'+pin.sprite)));
  }
  const native=board.native(points,19,10000);
  assert.ok(native.markers.every(m=>!m.callout&&(!m.label||!m.label.content.includes('小'))));
  assert.equal(Math.max(...native.markers.map(m=>m.zIndex)),native.markers.find(m=>m.id===1).zIndex);
});
test('joining, left and terminal views discard all stale player fixes, including an injected full-view flag',()=>{
 for(const [state,phase] of [['left','CHASING'],['joining','CHASING'],['captured','FINISHED'],['active','CANCELLED']]){
   const s=snapshot();Object.assign(s.match,{myStatus:state,phase,capturedSpectate:true});
   s.owner=true;s.godView=true;s.allPositions=s.visiblePositions;
   const p=board.scene(s,'me');assert.deepEqual(p.points.map(v=>v.piece.key),['venue']);assert.equal(p.accuracyRing.length,0);
   assert.equal(p.godView,false);assert.equal(p.mine,null);assert.equal(p.headingTip,null);
 }
});
test('captured players retain self and other captured fixes only, including when full-view data is stale',()=>{
 const s=snapshot();s.owner=true;s.match.myStatus='captured';
 s.roster.find(p=>p.id==='a').status='captured';
 s.visiblePositions.find(p=>p.id==='b').status='captured'; // stale position disagrees with the current roster
 s.visiblePositions.push({...s.visiblePositions[1],id:'unknown',status:'captured'});
 s.allPositions=[...s.visiblePositions,{...s.visiblePositions[0],id:'full-only'}];
 for(const [roomAllows,serverGranted] of [[false,false],[false,true],[true,false]]){
  s.match.capturedSpectate=roomAllows;s.godView=serverGranted;
  const view=board.scene(s,'me');assert.equal(view.godView,false);
  assert.deepEqual(view.points.map(p=>p.piece.key),['p/me','p/a','venue']);
  assert.equal(view.points[0].piece.state,'out');assert.equal(view.points[1].piece.state,'out');
  assert.equal(view.mine.id,'me');assert.doesNotMatch(view.points[0].piece.description,/活动中/);
 }
 s.godView=true;
 const granted=board.scene(s,'me');assert.equal(granted.godView,true);
 assert.equal(granted.points.find(p=>p.piece.key==='p/me').piece.state,'out');
 assert.ok(granted.points.some(p=>p.piece.key==='p/full-only'));
 s.match.capturedSpectate=false;
 assert.deepEqual(board.scene(s,'me').points.map(p=>p.piece.key),['p/me','p/a','venue']);
});
test('an active host sees only the authorized visible set and a referee sees the full set only when granted',()=>{
 const s=snapshot();s.owner=true;s.match.capturedSpectate=true;s.godView=true;
 s.allPositions=s.visiblePositions;s.visiblePositions=[s.allPositions[0]];
 const actor=board.scene(s,'me');
 assert.equal(actor.godView,false);assert.deepEqual(actor.points.map(p=>p.piece.key),['p/me','venue']);
 s.isReferee=true;const referee=board.scene(s,'judge');
 assert.equal(referee.godView,true);assert.equal(referee.mine,null);
 assert.deepEqual(referee.points.map(p=>p.piece.key),['p/me','p/a','p/b','p/c','venue']);
 s.godView=false;assert.deepEqual(board.scene(s,'judge').points.map(p=>p.piece.key),['venue']);
 s.godView=true;s.match.phase='FINISHED';assert.deepEqual(board.scene(s,'judge').points.map(p=>p.piece.key),['venue']);
});
test('initial zoom fits the spread on a narrow screen and clamps tightly stacked fixes',()=>{
 const a=fit.initialNative([origin,origin],320,568),b=fit.initialNative([origin,{lat:origin.lat+.006,lng:origin.lng+.007}],320,568);
 assert.equal(a.mapScale,19);assert.ok(b.mapScale<a.mapScale);assert.ok(Math.abs(b.longitude-(origin.lng+.0035))<.000001);
});
test('entry zoom establishes, eases in, settles exactly and stops on first interaction',()=>{
 let clock=0,scheduled=null;const frames=[];
 const stop=fit.playEntrance(p=>frames.push(p),{now:()=>clock,later:f=>{scheduled=f;return 1;},clear:()=>{scheduled=null;}});
 for(const at of [32,64,160,330,500,760]){clock=at;const tick=scheduled;scheduled=null;tick();}
 assert.deepEqual(frames.slice(0,3),[0,0,0]);assert.equal(frames.at(-1),1);
 assert.ok(frames.slice(1).every((p,i)=>p>=frames[i]));
 assert.equal(scheduled,null);stop();
 const stopMid=fit.playEntrance(()=>{}, {now:()=>clock,later:f=>{scheduled=f;return 1;},clear:()=>{scheduled=null;}});
 assert.equal(typeof scheduled,'function');stopMid();assert.equal(scheduled,null);
});
test('venue exterior leaves the inside of a concave boundary unshaded, including holes in the art overlay',()=>{
 const ring=[[0,0],[.004,0],[.004,.004],[.003,.004],[.003,.001],[.001,.001],[.001,.004],[0,.004]].map(([x,y])=>({latitude:origin.lat+y,longitude:origin.lng+x}));
 const win=fog.nativeFrame({latitude:origin.lat+.002,longitude:origin.lng+.002,mapScale:16,viewportWidth:390,viewportHeight:720});
 const strips=boundary.nativeShade(ring,win);
 function inside(poly,lat,lng){let hit=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[i],b=poly[j];if((a.latitude>lat)!==(b.latitude>lat)&&lng<(b.longitude-a.longitude)*(lat-a.latitude)/(b.latitude-a.latitude)+a.longitude)hit=!hit;}return hit;}
 const covered=(x,y)=>strips.some(p=>inside(p.points,origin.lat+y,origin.lng+x));
 assert.equal(covered(.002,.002),true);assert.equal(covered(.0005,.002),false);assert.equal(covered(.002,.0005),false);
 const far=fog.nativeFrame({latitude:origin.lat,longitude:origin.lng+3,mapScale:16,viewportWidth:390,viewportHeight:720});
 assert.equal(boundary.nativeShade(ring,far).filter(p=>inside(p.points,origin.lat,origin.lng+3)).length,1);
 const diagonal=[[0,0],[2,1],[0,2]].map(([longitude,latitude])=>({latitude,longitude}));
 const clipped=boundary.nativeShade(diagonal,[[.5,.2,1.5,1.8]]);
 for(const x of [.51,.75,1.01,1.49])for(const y of [.21,.55,1,1.33,1.79]){
   assert.equal(clipped.filter(p=>inside(p.points,y,x)).length,inside(diagonal,y,x)?0:1);
 }
 assert.equal(boundary.artMask([],400,500),'');assert.match(decodeURIComponent(boundary.artMask([{x:20,y:20},{x:80,y:20},{x:50,y:80}],400,500)),/fill-rule="evenodd"/);
});
