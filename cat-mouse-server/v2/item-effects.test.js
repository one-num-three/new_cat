'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const items=require('../../utils/item-effects'), board=require('../../utils/board-pieces');
const stage=require('../../room-tools/utils/item-rehearsal');
const role=(myRole)=>({id:'m',phase:'CHASING',myStatus:'active',myRole});
const fix=(lng,time)=>({lat:32.1,lng,accuracy:3,receivedAt:time});
const raw=(kind)=>({kind,points:5,seconds:kind==='quiet'?[12,20,26]:[16,26,34],
  effectMs:6000,effectLevel:2,cooldownMs:14000,confirmedMs:0,held:false});
test('ghost and footprints only follow the holder’s private effect and disappear on expiry',()=>{
  const cat=role('cat'),s=raw('quiet'),first=items.sync(s,cat,fix(118.80,200),null,200,board.distance);
  const second=items.sync({...s,effectMs:5000},cat,fix(118.80012,1200),first,1200,board.distance);
  const f=items.frame(second,1600);assert.equal(f.seconds,5);assert.deepEqual(f.pips,[1,2]);
  assert.deepEqual(f.trail.map(x=>[x.lat,x.lng]),[[32.1,118.80]]);assert.ok(f.trail[0].alpha>0);
  assert.equal(items.frame(second,6200),null);
  for(const m of [role('mouse'),{...cat,myStatus:'captured'},{...cat,phase:'PAUSED'}])assert.equal(items.sync(s,m,fix(118.8,1700),second,1700,board.distance),null);
  assert.equal(items.sync(null,cat,null,second,1700,board.distance),null);
  assert.deepEqual(items.frame(items.sync(s,cat,null,second,1700,board.distance),1800).trail,[]);
});
test('native arrows, cloak and countdown use the authorized self anchor and restore its original sprite',()=>{
  const s=raw('cloak'),m=role('mouse'),p=fix(118.8,5),fx=items.frame(items.sync(s,m,p,null,0,board.distance),500);
  const points=board.scene({match:m,roster:[],visiblePositions:[{...p,id:'me',heading:45}],serverTime:100,venue:p},'me').points;
  const paint=f=>items.native(board.native(points,17,500,new Map()),f);
  const shown=paint(fx).find(x=>x.id===1);assert.equal(shown.iconPath,'/assets/board-pieces/fix-cloak.png');assert.match(shown.label.content,/6s/);
  assert.equal(shown.rotate,0);assert.deepEqual(shown.anchor,{x:.5,y:.5});
  const restored=paint(null).find(x=>x.id===1);assert.match(restored.iconPath,/fix-course\.png$/);assert.equal(restored.rotate,45);
  assert.deepEqual(items.native({markers:[],groups:[]},fx),[]);
  assert.equal(items.inventory(raw('cloak'),role('cat')),null);
  for(const m of ['cat','mouse']){
    const v=items.inventory(raw(m==='cat'?'quiet':'cloak'),role(m));
    assert.deepEqual(v.levels.map(x=>x.pips.length),[1,2,3]);
    assert.deepEqual(v.locked.map(x=>x.kind),m==='cat'?['eagle']:['listen','gold']);
    for(const x of v.locked)assert.equal(items.sync({...raw(x.kind),kind:x.kind},role(m),p,null,0,board.distance),null);
  }
});
test('the isolated map rehearsal uses field study ranges; a cloaked mouse leaves no opponent overlay',()=>{
  assert.deepEqual(stage.ITEMS.eagle.range,[350,395,435]);assert.deepEqual(stage.ITEMS.listen.range,[245,285,320]);
  const art=Object.fromEntries(Object.keys(stage.PATHS).map(k=>[k,{key:k}]));
  const seen=[];const ctx=new Proxy({drawImage:i=>seen.push(i.key),measureText:()=>({width:12})},{get:(p,k)=>k in p?p[k]:()=>{}});
  stage.paint(ctx,360,art,'cloak',1,1,true);assert.deepEqual(seen,['map']);
  seen.length=0;stage.paint(ctx,360,art,'cloak',1,1,false);assert.ok(seen.includes('ghost')&&seen.includes('spark'));
});
