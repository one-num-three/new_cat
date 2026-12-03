const {test}=require('node:test'),assert=require('node:assert/strict');
const {preset,targetFor}=require('./rules');
const {validate,recommend}=require('../../utils/team-config');
test('custom pilot-0.3 accepts arbitrary positive team split, keeps legacy defaults',()=>{
 for(let total=2;total<=60;total++)for(let cats=1;cats<total;cats++){
  const mice=total-cats,r=preset(total,false,{cats,mice});assert.equal(r.version,'pilot-0.3');
  assert.equal(r.cats+r.mice,r.total);assert.equal(r.cats,cats);assert.equal(targetFor(mice),Math.ceil(mice*.6));assert.equal(validate(total,cats,mice),'');
 }
 assert.equal(preset(8).version,'pilot-0.2');assert.equal(preset(8).cats,2);
});
test('client and authority reject invalid, missing and noninteger team configurations',()=>{
 for(const [total,cats,mice] of [[8,3,6],[8,0,8],[8,8,0],[1,1,0],[61,1,60],[8,1.5,6.5],[8,'2',6],[8,2,undefined],[NaN,2,6],[8,Infinity,6],[8,-1,9]]){
  assert.throws(()=>preset(total,false,{cats,mice}));assert.ok(validate(total,cats,mice));
 }
});
test('room UI blocks invalid sums and submits all three chosen counts unchanged',async()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');let page;const calls=[];
 const api={config:{},create:async p=>{calls.push(p);return {roomId:'new-room',code:'ABCDEF1234'};}};
 vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../../pages/room/room.js'),'utf8'),{Page:p=>page=p,Number,Math,Error,wx:{getStorageSync:()=> '房主',setStorageSync(){},pageScrollTo(){},setNavigationBarTitle(){}},require:p=>p.includes('room-live')?require('../../utils/room-live'):p.includes('snapshot-v2')?require('../../utils/snapshot-v2'):p.includes('venue-boundary')?require('../../utils/venue-boundary'):p.includes('venue-catalog')?require('../../utils/venue-catalog'):p.includes('venue-resources')?require('../../utils/venue-resources'):p.includes('team-config')?{validate}:p.includes('presentation')?{}:p.includes('dev-preview')?{}:api});
 page.setData=p=>Object.assign(page.data,p);page.begin=()=>{};page.data.venue={lat:32,lng:118,radiusM:200,confirmed:true};
 const input=(field,value)=>page.teamInput({currentTarget:{dataset:{field}},detail:{value}});
 input('total','10');assert.equal(page.data.catsCount+page.data.miceCount,10);assert.equal(page.data.teamError,'');
 input('catsCount','');await page.create();assert.equal(calls.length,0);assert.ok(page.data.teamError);
 input('catsCount','3');input('miceCount','7');assert.equal(page.data.teamError,'');assert.equal(page.data.targetCount,5);
 await page.create();assert.equal(calls.length,1);assert.equal(calls[0].total,10);assert.equal(calls[0].cats,3);assert.equal(calls[0].mice,7);
 input('catsCount','');assert.ok(page.data.teamError);await page.create();assert.equal(calls.length,1);
});
test('HTTP custom teams persist, assign exact roles and quota; unknown authority fields rejected',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {createServer}=require('./server');
 const env={NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:fs.mkdtempSync(path.join(os.tmpdir(),'catmouse-custom-'))};
 let ctx,now=Date.now();
 const boot=async()=>{ctx=await createServer({env,now:()=>now});ctx.server.listen(0,'127.0.0.1');await new Promise(r=>ctx.server.once('listening',r));};
 const req=async(method,url,body,token)=>{const res=await fetch('http://127.0.0.1:'+ctx.server.address().port+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json()};};
 const close=async()=>ctx.close();
 try{
  await boot();const players=[];for(let i=0;i<3;i++)players.push((await req('POST','/api/v2/session/test',{})).data);
  const venue={lat:32,lng:118,radiusM:200,confirmed:true};
  assert.equal((await req('POST','/api/v2/rooms',{total:3,cats:1,mice:1,venue},players[0].token)).data.error,'INVALID_TEAMS');
  assert.equal((await req('POST','/api/v2/rooms',{total:3,cats:1,mice:2,winner:'cat_win',venue},players[0].token)).data.error,'INVALID_CONFIG');
  const room=(await req('POST','/api/v2/rooms',{total:3,cats:1,mice:2,venue,nickname:'房主'},players[0].token)).data,id=room.roomId;
  for(const p of players.slice(1))assert.equal((await req('POST',`/api/v2/rooms/${id}/join`,{nickname:'伙伴'},p.token)).status,200);
  for(const p of players){await req('POST',`/api/v2/rooms/${id}/location`,{lat:32,lng:118,accuracy:5,sampledAt:now,sampleSeq:1,coordinateSystem:'gcj02'},p.token);await req('POST',`/api/v2/rooms/${id}/ready`,{ready:true},p.token);}
  assert.equal((await req('POST',`/api/v2/rooms/${id}/start`,{},players[1].token)).status,403);
  const start=(await req('POST',`/api/v2/rooms/${id}/start`,{},players[0].token)).data;
  assert.equal(start.rules.version,'pilot-0.5');assert.equal(start.match.target,2);assert.equal(start.roster.filter(p=>p.role==='cat').length,1);assert.equal(start.roster.filter(p=>p.role==='mouse').length,2);
  await req('POST',`/api/v2/rooms/${id}/cancel`,{},players[0].token);await close();ctx=null;await boot();
  const restored=(await req('GET',`/api/v2/rooms/${id}`,undefined,players[0].token)).data;
  assert.equal(restored.rules.cats,1);assert.equal(restored.rules.mice,2);assert.equal(restored.match.phase,'CANCELLED');assert.equal(restored.match.id,start.match.id);
 }finally{if(ctx)await close();fs.rmSync(env.DATA_DIR,{recursive:true,force:true});}
});

test('recommend(total) computes percentage-based cat/mouse ranges for 2–60 players',()=>{
 for(const bad of [0,1,61,2.5,'8',null,undefined,NaN])assert.equal(recommend(bad),null);
 const two=recommend(2);
 assert.deepEqual({total:two.total,cats:two.cats,mice:two.mice,target:two.target,catRange:two.catRange,mouseRange:two.mouseRange},{total:2,cats:1,mice:1,target:1,catRange:'1人',mouseRange:'1人'});
 assert.equal(validate(two.total,two.cats,two.mice),'');
 for(let total=3;total<=60;total++){
  const rec=recommend(total);
  assert.ok(rec&&rec.total===total);
  assert.ok(rec.catMin>=1&&rec.catMin<=rec.cats&&rec.cats<=rec.catMax&&rec.catMax<total);
  assert.equal(rec.mouseMin,total-rec.catMax);
  assert.equal(rec.mouseMax,total-rec.catMin);
  assert.equal(rec.cats+rec.mice,total);
  assert.equal(rec.target,targetFor(rec.mice));
  assert.equal(validate(rec.total,rec.cats,rec.mice),'');
 }
});

test('room UI supports free-input ratio suggestions, single-team complement and 2-player lobby resize',async()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 let page;
 const roomState={roomId:'r1',code:'AABBCCDDEE',owner:true,version:3,venue:{lat:32,lng:118,radiusM:200,confirmed:true},rules:{total:4,cats:1,mice:3},roster:[{id:'host',nickname:'房主',ready:true,isOwner:true},{id:'p2',nickname:'伙伴',ready:true,isOwner:false}],settings:{mouseTeamVision:false},match:null};
 const teamUpdates=[];
 const api={
  config:{},
  room:async()=>JSON.parse(JSON.stringify(roomState)),
  teams:async(id,body)=>{teamUpdates.push({id,body});roomState.rules={version:'pilot-0.3',total:body.total,cats:body.cats,mice:body.mice};roomState.version++;return {rules:roomState.rules,version:roomState.version};}
 };
 vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../../pages/room/room.js'),'utf8'),{
  Page:p=>page=p,Number,Math,Error,JSON,Date,encodeURIComponent,setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},
  wx:{getStorageSync:k=>k==='v2UserId'?'host':'房主',setStorageSync(){},pageScrollTo(){},setNavigationBarTitle(){}},
  require:p=>p.includes('room-live')?require('../../utils/room-live'):p.includes('snapshot-v2')?require('../../utils/snapshot-v2'):p.includes('venue-boundary')?require('../../utils/venue-boundary'):p.includes('venue-catalog')?require('../../utils/venue-catalog'):p.includes('venue-resources')?require('../../utils/venue-resources'):p.includes('team-config')?{validate,recommend}:p.includes('presentation')?{metrics:()=>({}),resize:()=>({}),locationSignal:()=>({level:3})}:p.includes('dev-preview')?{accepts:()=>false}:p.includes('location-v2')?{}:api
 });
 page.setData=p=>Object.assign(page.data,p);page.active=true;
 const input=(field,value)=>page.teamInput({currentTarget:{dataset:{field}},detail:{value}});
 input('total','13');
 assert.equal(page.data.teamRec.catMin,3);assert.equal(page.data.teamRec.catMax,5);
 assert.equal(page.data.teamRec.mouseMin,8);assert.equal(page.data.teamRec.mouseMax,10);
 assert.equal(page.data.catsCount+page.data.miceCount,13);assert.equal(page.data.teamError,'');
 page.applyRecommendedTeams();
 assert.equal(page.data.catsCount+page.data.miceCount,13);
 assert.ok(page.data.catsCount>=3&&page.data.catsCount<=5);
 assert.equal(page.data.teamError,'');
 input('catsCount','3');
 assert.equal(page.data.miceCount,10);assert.equal(page.data.targetCount,6);assert.equal(page.data.teamError,'');
 page.applyPreset({currentTarget:{dataset:{total:2}}});
 assert.equal(page.data.total,2);assert.equal(page.data.catsCount,1);assert.equal(page.data.miceCount,1);assert.equal(page.data.targetCount,1);
 page.setData({roomId:'r1'});
 await page.refresh();
 assert.equal(page.data.canStart,true);assert.equal(page.data.earlyStart,true);assert.equal(page.data.startHint,'可提前开局（已就绪 2/4 人）');
 page.openTeamModalForRoster();
 assert.equal(page.data.teamModalOpen,true);
 assert.equal(page.data.editTotal,2);assert.equal(page.data.editCats,1);assert.equal(page.data.editMice,1);assert.equal(page.data.editTeamError,'');
 await page.confirmTeamModal();
 assert.equal(teamUpdates.length,1);assert.equal(teamUpdates[0].body.expectedVersion,3);
 assert.equal(page.data.teamModalOpen,false);assert.equal(page.data.total,2);assert.equal(page.data.canStart,true);assert.equal(page.data.earlyStart,false);assert.equal(page.data.startHint,'可以开始');
});

test('HTTP PUT /api/v2/rooms/:id/teams enforces host auth, version check, roster floor and starts 2-player test match',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
 const {createServer}=require('./server');
 const env={NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:fs.mkdtempSync(path.join(os.tmpdir(),'catmouse-teams-edit-'))};
 let ctx,now=Date.now(),seq=0;
 const boot=async()=>{ctx=await createServer({env,now:()=>now});ctx.server.listen(0,'127.0.0.1');await new Promise(r=>ctx.server.once('listening',r));};
 const req=async(method,url,body,token)=>{const res=await fetch('http://127.0.0.1:'+ctx.server.address().port+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json()};};
 try{
  await boot();
  const players=[];for(let i=0;i<3;i++)players.push((await req('POST','/api/v2/session/test',{})).data);
  const venue={lat:32,lng:118,radiusM:200,confirmed:true};
  const room=(await req('POST','/api/v2/rooms',{total:4,cats:1,mice:3,venue,nickname:'房主'},players[0].token)).data,id=room.roomId;
  for(const p of players.slice(1))assert.equal((await req('POST',`/api/v2/rooms/${id}/join`,{nickname:'伙伴'},p.token)).status,200);
  const loc=t=>req('POST',`/api/v2/rooms/${id}/location`,{lat:32,lng:118,accuracy:5,sampledAt:now,sampleSeq:++seq,coordinateSystem:'gcj02'},t);
  for(const p of players.slice(0,2)){await loc(p.token);await req('POST',`/api/v2/rooms/${id}/ready`,{ready:true},p.token);}
  const snap=(await req('GET',`/api/v2/rooms/${id}`,undefined,players[0].token)).data;
  assert.equal((await req('PUT',`/api/v2/rooms/${id}/teams`,{commandId:crypto.randomUUID(),expectedVersion:snap.version,total:3,cats:1,mice:2},players[1].token)).status,403);
  assert.equal((await req('PUT',`/api/v2/rooms/${id}/teams`,{commandId:crypto.randomUUID(),expectedVersion:snap.version,total:1,cats:1,mice:0},players[0].token)).data.error,'INVALID_PRESET');
  assert.equal((await req('PUT',`/api/v2/rooms/${id}/teams`,{commandId:crypto.randomUUID(),expectedVersion:snap.version,total:2,cats:1,mice:1},players[0].token)).data.error,'BELOW_ROSTER');
  await req('POST',`/api/v2/rooms/${id}/kick`,{playerId:players[2].id},players[0].token);
  const snapAfterKick=(await req('GET',`/api/v2/rooms/${id}`,undefined,players[0].token)).data;
  assert.equal((await req('PUT',`/api/v2/rooms/${id}/teams`,{commandId:crypto.randomUUID(),expectedVersion:snapAfterKick.version-1,total:2,cats:1,mice:1},players[0].token)).data.error,'VERSION_CONFLICT');
  const cmd={commandId:crypto.randomUUID(),expectedVersion:snapAfterKick.version,total:2,cats:1,mice:1};
  const updated=await req('PUT',`/api/v2/rooms/${id}/teams`,cmd,players[0].token);
  assert.equal(updated.status,200);assert.equal(updated.data.rules.total,2);assert.equal(updated.data.rules.cats,1);assert.equal(updated.data.rules.mice,1);
  assert.deepEqual((await req('PUT',`/api/v2/rooms/${id}/teams`,cmd,players[0].token)).data,updated.data);
  const after=(await req('GET',`/api/v2/rooms/${id}`,undefined,players[0].token)).data;
  assert.equal(after.rules.total,2);assert.ok(after.roster.every(p=>p.ready));
  const started=await req('POST',`/api/v2/rooms/${id}/start`,{},players[0].token);
  assert.equal(started.status,200);assert.equal(started.data.match.phase,'HIDING');assert.equal(started.data.roster.length,2);
  assert.equal((await req('PUT',`/api/v2/rooms/${id}/teams`,{commandId:crypto.randomUUID(),expectedVersion:started.data.version,total:4,cats:1,mice:3},players[0].token)).data.error,'IN_PROGRESS');
  for(let step=0;step<2;step++){now+=30000;await loc(players[0].token);await loc(players[1].token);}
  const chase=(await req('GET',`/api/v2/rooms/${id}`,undefined,players[0].token)).data;
  const catTok=chase.match.myRole==='cat'?players[0].token:players[1].token;
  const mouseTok=catTok===players[0].token?players[1].token:players[0].token;
  const proof=(await req('POST',`/api/v2/rooms/${id}/token`,{},mouseTok)).data;
  const cap=(await req('POST',`/api/v2/rooms/${id}/capture`,{commandId:crypto.randomUUID(),matchId:proof.matchId,token:proof.token},catTok)).data;
  assert.equal(cap.outcome,'cat_win');
 }finally{if(ctx)await ctx.close();fs.rmSync(env.DATA_DIR,{recursive:true,force:true});}
});

test('custom target validates 1..mice and strategy-1 late join scales by configured ratio',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
 const {createServer}=require('./server');
 assert.equal(preset(8,false,{cats:2,mice:6,target:6}).target,6);
 assert.equal(preset(8,false,{cats:2,mice:6,target:1}).target,1);
 for(const bad of [0,7,2.5,-1,'3'])assert.throws(()=>preset(8,false,{cats:2,mice:6,target:bad}),/INVALID_TARGET/);
 const env={NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:fs.mkdtempSync(path.join(os.tmpdir(),'catmouse-target-scale-'))};
 let ctx,now=Date.now(),seq=0;
 const boot=async()=>{ctx=await createServer({env,now:()=>now});ctx.server.listen(0,'127.0.0.1');await new Promise(r=>ctx.server.once('listening',r));};
 const req=async(method,url,body,token)=>{const res=await fetch('http://127.0.0.1:'+ctx.server.address().port+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json()};};
 try{
  await boot();
  const players=[];for(let i=0;i<8;i++)players.push((await req('POST','/api/v2/session/test',{})).data);
  const venue={lat:32,lng:118,radiusM:200,confirmed:true};
  const loc=(id,t)=>req('POST',`/api/v2/rooms/${id}/location`,{lat:32,lng:118,accuracy:5,sampledAt:now,sampleSeq:++seq,coordinateSystem:'gcj02'},t);
  // Room 1: 100% capture ratio (target = 4 out of 4 mice -> grows to 5 when a 5th mouse reinforces)
  const r1=(await req('POST','/api/v2/rooms',{total:6,cats:2,mice:4,target:4,venue,nickname:'房主'},players[0].token)).data.roomId;
  for(const p of players.slice(1,6))await req('POST',`/api/v2/rooms/${r1}/join`,{nickname:'成员'},p.token);
  for(const p of players.slice(0,6)){await loc(r1,p.token);await req('POST',`/api/v2/rooms/${r1}/ready`,{ready:true},p.token);}
  const s1=(await req('POST',`/api/v2/rooms/${r1}/start`,{},players[0].token)).data;
  assert.equal(s1.match.target,4);
  for(let step=0;step<2;step++){now+=30000;for(const p of players.slice(0,6))await loc(r1,p.token);}
  let lateRole=null;
  for(const extra of players.slice(6)){
   const j=await req('POST',`/api/v2/rooms/${r1}/join`,{nickname:'补入'},extra.token);
   assert.equal(j.status,200);
   if(j.data.role==='mouse'){lateRole='mouse';await loc(r1,extra.token);break;}
  }
  assert.equal(lateRole,'mouse');
  const afterJoin1=(await req('GET',`/api/v2/rooms/${r1}`,undefined,players[0].token)).data;
  assert.equal(afterJoin1.rules.mice,5);
  assert.equal(afterJoin1.match.target,5);

  // Room 2: edit custom target to 50% (2/4 mice) via PUT /teams -> grows to ceil(5 * 0.5) = 3 on mouse join
  const r2=(await req('POST','/api/v2/rooms',{total:6,cats:2,mice:4,target:3,venue,nickname:'房主'},players[0].token)).data.roomId;
  for(const p of players.slice(1,6))await req('POST',`/api/v2/rooms/${r2}/join`,{nickname:'成员'},p.token);
  const v2Snap=(await req('GET',`/api/v2/rooms/${r2}`,undefined,players[0].token)).data;
  const mod=await req('PUT',`/api/v2/rooms/${r2}/teams`,{commandId:crypto.randomUUID(),expectedVersion:v2Snap.version,total:6,cats:2,mice:4,target:2},players[0].token);
  assert.equal(mod.status,200);assert.equal(mod.data.rules.target,2);
  for(const p of players.slice(0,6)){await loc(r2,p.token);await req('POST',`/api/v2/rooms/${r2}/ready`,{ready:true},p.token);}
  const s2=(await req('POST',`/api/v2/rooms/${r2}/start`,{},players[0].token)).data;
  assert.equal(s2.match.target,2);
  for(let step=0;step<2;step++){now+=30000;for(const p of players.slice(0,6))await loc(r2,p.token);}
  let joinedMouse2=false;
  for(const extra of players.slice(6)){
   const j=await req('POST',`/api/v2/rooms/${r2}/join`,{nickname:'补入'},extra.token);
   if(j.data.role==='mouse'){joinedMouse2=true;await loc(r2,extra.token);break;}
  }
  assert.equal(joinedMouse2,true);
  const afterJoin2=(await req('GET',`/api/v2/rooms/${r2}`,undefined,players[0].token)).data;
  assert.equal(afterJoin2.rules.mice,5);
  assert.equal(afterJoin2.match.target,3);
 }finally{if(ctx)await ctx.close();fs.rmSync(env.DATA_DIR,{recursive:true,force:true});}
});

test('DELETE /api/v2/rooms/:id enforces owner/idle auth, closes live WS and removes room',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),WebSocket=require('ws');
 const {createServer}=require('./server');
 const env={NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:fs.mkdtempSync(path.join(os.tmpdir(),'catmouse-delete-room-'))};
 let ctx,now=Date.now(),seq=0;const sockets=[];
 const boot=async()=>{ctx=await createServer({env,now:()=>now});ctx.server.listen(0,'127.0.0.1');await new Promise(r=>ctx.server.once('listening',r));};
 const req=async(method,url,body,token)=>{const res=await fetch('http://127.0.0.1:'+ctx.server.address().port+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json()};};
 try{
  await boot();
  const a=(await req('POST','/api/v2/session/test',{})).data,b=(await req('POST','/api/v2/session/test',{})).data;
  const venue={lat:32,lng:118,radiusM:200,confirmed:true};
  const room=(await req('POST','/api/v2/rooms',{total:2,cats:1,mice:1,venue,nickname:'房主'},a.token)).data,id=room.roomId;
  await req('POST',`/api/v2/rooms/${id}/join`,{nickname:'队员'},b.token);
  const openWs=tok=>new Promise(resolve=>{const ws=new WebSocket('ws://127.0.0.1:'+ctx.server.address().port+'/api/v2/live?room='+id,{headers:{Authorization:'Bearer '+tok}});ws.closed=new Promise(r=>ws.on('close',()=>r()));ws.on('open',()=>resolve(ws));ws.on('error',()=>{});sockets.push(ws);});
  const wsA=await openWs(a.token),wsB=await openWs(b.token);
  assert.equal((await req('DELETE',`/api/v2/rooms/${id}`,undefined,b.token)).status,403);
  const loc=t=>req('POST',`/api/v2/rooms/${id}/location`,{lat:32,lng:118,accuracy:5,sampledAt:now,sampleSeq:++seq,coordinateSystem:'gcj02'},t);
  await loc(a.token);await loc(b.token);
  await req('POST',`/api/v2/rooms/${id}/ready`,{ready:true},a.token);
  await req('POST',`/api/v2/rooms/${id}/ready`,{ready:true},b.token);
  assert.equal((await req('POST',`/api/v2/rooms/${id}/start`,{},a.token)).status,200);
  assert.equal((await req('DELETE',`/api/v2/rooms/${id}`,undefined,a.token)).data.error,'IN_PROGRESS');
  assert.equal((await req('POST',`/api/v2/rooms/${id}/cancel`,{},a.token)).status,200);
  const del=await req('DELETE',`/api/v2/rooms/${id}`,undefined,a.token);
  assert.equal(del.status,200);assert.equal(del.data.deleted,true);
  await Promise.all([wsA.closed,wsB.closed]);
  assert.equal((await req('GET',`/api/v2/rooms/${id}`,undefined,a.token)).data.error,'ROOM_NOT_FOUND');
  assert.equal((await req('GET',`/api/v2/rooms/${id}`,undefined,b.token)).data.error,'ROOM_NOT_FOUND');
 }finally{for(const ws of sockets)try{ws.terminate();}catch{}if(ctx)await ctx.close();fs.rmSync(env.DATA_DIR,{recursive:true,force:true});}
});

test('room UI edits custom target, deletes room as owner and prompts member on deleted room',async()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 let page,shouldFail404=false;
 const storage={v2UserId:'host',v2RoomId:'r1',nickname:'房主'},navs=[],creates=[],deletes=[];
 const api={
  config:{},
  session:async()=>{},
  create:async body=>{creates.push(body);return {roomId:'r1',code:'AABBCCDDEE'};},
  room:async()=>{if(shouldFail404){const e=Error('房间已关闭');e.code='ROOM_NOT_FOUND';throw e;}return {roomId:'r1',code:'AABBCCDDEE',owner:true,version:2,venue:{lat:32,lng:118,radiusM:200,confirmed:true},rules:{total:6,cats:2,mice:4,target:3},roster:[{id:'host',nickname:'房主',ready:false,isOwner:true}],settings:{mouseTeamVision:false},match:null};},
  deleteRoom:async id=>{deletes.push(id);return {deleted:true};}
 };
 vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../../pages/room/room.js'),'utf8'),{
  Page:p=>page=p,Number,Math,Error,JSON,Date,encodeURIComponent,setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},
  wx:{getStorageSync:k=>storage[k],setStorageSync:(k,v)=>storage[k]=v,removeStorageSync:k=>delete storage[k],pageScrollTo(){},setNavigationBarTitle(){},reLaunch:o=>navs.push(o.url)},
  require:p=>p.includes('room-live')?require('../../utils/room-live'):p.includes('snapshot-v2')?require('../../utils/snapshot-v2'):p.includes('venue-boundary')?require('../../utils/venue-boundary'):p.includes('venue-catalog')?require('../../utils/venue-catalog'):p.includes('venue-resources')?require('../../utils/venue-resources'):p.includes('team-config')?{validate,recommend}:p.includes('presentation')?{metrics:()=>({}),resize:()=>({}),locationSignal:()=>({level:3})}:p.includes('dev-preview')?{accepts:()=>false}:p.includes('location-v2')?{once:async()=>{}}:api
 });
 page.setData=p=>Object.assign(page.data,p);page.active=true;page.data.venue={lat:32,lng:118,radiusM:200,confirmed:true};
 page.stepTarget({currentTarget:{dataset:{delta:1}}});
 assert.equal(page.data.targetCount,5);assert.equal(page.data.targetCustom,true);
 page.stepTarget({currentTarget:{dataset:{delta:1}}});
 page.stepTarget({currentTarget:{dataset:{delta:1}}});
 assert.equal(page.data.targetCount,6);
 page.teamInput({currentTarget:{dataset:{field:'total'}},detail:{value:'6'}});
 page.teamInput({currentTarget:{dataset:{field:'catsCount'}},detail:{value:'2'}});
 assert.equal(page.data.miceCount,4);
 assert.ok(page.data.teamError);
 page.resetTargetDefault();
 assert.equal(page.data.targetCount,3);assert.equal(page.data.targetCustom,false);assert.equal(page.data.teamError,'');
 await page.create();
 assert.equal(Object.prototype.hasOwnProperty.call(creates[0],'target'),false);

 // Reset roomId to create a second room with explicit custom target = 4
 page.stop();page.active=true;page.setData({roomId:'',code:''});
 page.targetInput({detail:{value:'4'}});
 assert.equal(page.data.targetCustom,true);assert.equal(page.data.teamError,'');
 await page.create();
 assert.equal(creates[1].target,4);

 // Owner delete room
 page.setData({owner:true,loading:false,roomId:'r1'});
 page.promptDeleteRoom();
 assert.equal(page.data.deleteModalOpen,true);
 await page.confirmDeleteRoom();
 assert.deepEqual(deletes,['r1']);
 assert.equal(storage.v2RoomId,undefined);
 assert.equal(navs.pop(),'/pages/index/index');

 // Member poll receives ROOM_NOT_FOUND -> roomClosedModalOpen & cleans storage
 page.active=true;storage.v2RoomId='r1';page.setData({roomId:'r1',owner:false,roomClosedModalOpen:false});
 shouldFail404=true;
 await page.refresh();
 assert.equal(page.data.roomClosedModalOpen,true);
 assert.equal(storage.v2RoomId,undefined);
 assert.equal(page.data.connection,'已关闭');
 page.confirmRoomClosed();
 assert.equal(page.data.roomClosedModalOpen,false);
 assert.equal(navs.pop(),'/pages/index/index');
});
