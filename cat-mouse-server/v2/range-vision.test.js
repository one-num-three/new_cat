const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const WebSocket=require('ws');
const {createServer}=require('./server');
const {distance,RANGE_VISION,TEAM_RANGE_VISION,visionFor,nextRoundRules,RULES}=require('./rules');
const {makeClue,rangeSight,mouseSight}=require('./visibility');

const origin={lat:32,lng:118};
const north=(meters,base=origin)=>({...base,lat:base.lat+meters/6371000*180/Math.PI});
const center=clue=>({lat:clue.cellLat,lng:clue.cellLng});
const enemyPoints=s=>s.visiblePositions.filter(p=>p.relation==='enemy');
const enemies=s=>enemyPoints(s).map(p=>p.id).sort();
const participants=[{id:'c1',role:'cat',status:'active'},{id:'c2',role:'cat',status:'active'},{id:'m',role:'mouse',status:'active'}];

test('historical sight grants only IDs previously disclosed to this viewer, for one short loss of fixes',()=>{
 const {retainSight}=require('./visibility'),cat=participants[0],mouse=participants[2];
 const match={id:'round',phase:'CHASING',endsAt:60000,eventSeq:1,participants},cache=new Map();
 const enemy={id:cat.id,relation:'enemy'};
 const grant=(fixes=[],visible=[],time=5000,viewerKey='room:mouse')=>retainSight(cache,viewerKey,match,mouse,new Map(fixes.map(id=>[id,origin])),visible,TEAM_RANGE_VISION,time);
 const seen=()=>grant([mouse.id,cat.id],[enemy],0);
 assert.deepEqual(grant(),[]);seen();
 assert.deepEqual(grant([],[],30000),[cat.id]);
 assert.deepEqual(grant([],[],30000,'room:other'),[]);
 assert.deepEqual(grant([],[],30001),[]);
 seen();assert.deepEqual(grant([cat.id,mouse.id]),[],'current out-of-range observation revokes previous sight');
 assert.deepEqual(grant(),[]);
 seen();match.supply={chaseMs:60000,wallets:{c1:{effectUntil:10000}}};assert.deepEqual(grant(),[]);
 delete match.supply;assert.deepEqual(grant(),[]);
 for(const status of ['captured','left']){
   seen();match.participants=[{...cat,status},mouse];assert.deepEqual(grant(),[]);match.participants=participants;
 }
 seen();match.eventSeq++;assert.deepEqual(grant(),[],'ruling or role transition invalidates the stream');
 seen();match.id='next';assert.deepEqual(grant(),[]);
});

test('pilot-0.4 retains per-player boundaries and anonymous circles for existing rounds',()=>{
 const [c1,c2,mouse]=participants;
 const match={phase:'CHASING',participants,settings:{mouseTeamVision:true},intel:[makeClue('m',origin,0,30000)]};
 const positions=new Map([['m',origin],['c1',north(-350)],['c2',north(199.99)]]);
 const sight=id=>rangeSight(match,participants.find(p=>p.id===id),positions,1000,RANGE_VISION);
 assert.equal(sight(c1.id).intel.length,0);
 assert.deepEqual(sight(mouse.id).exact.map(p=>p.id),[c2.id]);
  positions.set(c2.id,north(200.01));
  assert.equal(sight(mouse.id).exact.length,0);
  assert.equal(sight(c1.id).intel.length,0);
  positions.set(c1.id,north(-299.99));
  assert.deepEqual(sight(c1.id).exact.map(p=>p.id),[mouse.id]);
  assert.equal(sight(c1.id).intel.length,0);
  positions.set(c1.id,north(-300.01));
  assert.equal(sight(c1.id).exact.length,0);
  assert.equal(sight(c1.id).intel.length,0);
 positions.delete(c2.id);
 assert.equal(sight(c1.id).intel.length,0,'a cat without a current fix blocks coarse hints');
 positions.set(c2.id,north(350));
 positions.set(mouse.id,north(90,center(match.intel[0])));
 assert.equal(sight(c1.id).intel.length,0,'an old circle must still enclose the fresh point');
 positions.set(mouse.id,origin);
 assert.equal(rangeSight(match,c1,positions,30000,RANGE_VISION).intel.length,0);
 match.participants=participants.map(p=>p===mouse?{...p,status:'captured'}:p);
 assert.equal(sight(c1.id).intel.length,0);
 match.participants=participants;
 positions.delete(c1.id);
 assert.deepEqual(sight(c1.id),{exact:[],intel:[],nearby:false});
 assert.deepEqual(rangeSight({...match,phase:'PAUSED'},c2,positions,1000,RANGE_VISION),{exact:[],intel:[],nearby:false});
});

test('team sight uses only active fresh observers and local proximity remains personal',()=>{
 const [c1,c2,m1]=participants,m2={id:'m2',role:'mouse',status:'active'};
 const match={phase:'HIDING',participants:[...participants,m2]};
 const positions=new Map([['c1',north(-350)],['c2',north(340)],['m1',origin],['m2',north(-150.01)]]);
 const sight=viewer=>rangeSight(match,viewer,positions,1000,TEAM_RANGE_VISION);
 assert.deepEqual(sight(c1).exact,[]);
 assert.deepEqual(sight(m1).exact,sight(m2).exact);
 assert.equal(sight(m1).exact.length,1);
 assert.equal(sight(m1).exact[0].id,c1.id);
 assert.equal(sight(m1).nearby,false);
 assert.equal(sight(m2).nearby,false,'a visible cat 199.99m away is outside the warning radius');
 positions.set(m2.id,north(-149.99));
 assert.deepEqual(sight(m1).exact,[]);
 positions.set(m2.id,north(-180));
 const captured={...m2,status:'captured'};
 match.participants=[...participants,captured];
 assert.deepEqual(sight(m1).exact,[]);
 assert.deepEqual(sight(captured).exact,[]);
 match.participants=[...participants,m2];
 positions.delete(m2.id);
 assert.deepEqual(sight(m1).exact,[]);
 match.phase='PAUSED';
 positions.set(m2.id,north(-180));
 assert.deepEqual(sight(m1).exact,[]);
});

test('100m personal alert requires an authorized live cat independently of the team sight radius',()=>{
 const mouse={id:'mouse',role:'mouse',status:'active'},ally={...mouse,id:'ally'},cat={id:'cat',role:'cat',status:'active'};
 const m={phase:'CHASING',participants:[mouse,ally,cat]};
 const positions=new Map([[mouse.id,origin],[ally.id,north(110)]]);
 const sight=(vision=TEAM_RANGE_VISION)=>rangeSight(m,mouse,positions,1000,vision);
 for(const [metres,alert] of [[170,false],[100.01,false],[100,true],[50,true]]){
   positions.set(cat.id,north(metres));
   assert.deepEqual(sight().exact.map(p=>p.id),[cat.id]);assert.equal(sight().nearby,alert);
 }
 positions.set(cat.id,north(80));
 const narrow={...TEAM_RANGE_VISION,mouseM:40,mouseTeamShare:false};
 assert.deepEqual(sight(narrow),{exact:[],intel:[],nearby:false});
 assert.equal(sight({...narrow,mouseTeamShare:true}).nearby,true,'authorized by a teammate and close to me');
 positions.delete(mouse.id);
 assert.equal(sight().exact.length,1);assert.equal(sight().nearby,false,'a teammate fix cannot stand in for my fix');
});

test('legacy binary warnings retain exact-coordinate permissions and quiet cats trigger neither channel',()=>{
 const mouse={id:'m',role:'mouse',status:'active'},cat={id:'c',role:'cat',status:'active'};
 const match={phase:'CHASING',endsAt:60000,settings:{mouseTeamVision:false}};
 const positions=new Map([[mouse.id,origin],[cat.id,north(110)]]);
 const view=()=>mouseSight({fresh:id=>positions.get(id)},{id:'room',state:{match}},mouse,[mouse,cat],1000);
 assert.deepEqual(view(),{cats:[],nearby:false});
 positions.set(cat.id,north(100));assert.deepEqual(view(),{cats:[],nearby:true});
 match.settings.mouseTeamVision=true;assert.equal(view().cats.length,1);
 match.supply={chaseMs:60000,wallets:{c:{effectUntil:6000}}};
 assert.deepEqual(view(),{cats:[],nearby:false});
});

test('new circles contain their sample, use a nonzero offset and legitimately vary',()=>{
 const offsets=new Set();
 for(let i=0;i<32;i++){
  const clue=makeClue('m',origin,1,30000), meters=distance(origin,center(clue));
  assert.ok(meters>=24.99&&meters<=55.01);
  assert.ok(meters<clue.radiusM);
  offsets.add(`${clue.cellLat},${clue.cellLng}`);
 }
 assert.ok(offsets.size>1);
});

function socketSnapshot(base,roomId,token){
 const headers=token?{Authorization:`Bearer ${token}`}:{},url=base.replace('http:','ws:')+`/api/v2/live?room=${roomId}`;
 return new Promise((resolve,reject)=>{
  const socket=new WebSocket(url,{headers,handshakeTimeout:4000});
  const timeout=setTimeout(()=>{socket.terminate();reject(Error('No authorized snapshot'));},5000);
  socket.on('error',e=>{clearTimeout(timeout);reject(e);});
  socket.on('message',raw=>{
   const msg=JSON.parse(raw);
   if(msg.type!=='SNAPSHOT')return;
   clearTimeout(timeout);socket.close();resolve(msg.payload);
  });
 });
}

test('HTTP and WebSocket share sights within each team and replace precise points with circles',async()=>{
 let now=Math.floor(Date.now()/30000)*30000;
 const ctx=await createServer({env:{NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:'memory://'},now:()=>now});
 try{
  await new Promise(resolve=>ctx.server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${ctx.server.address().port}`;
  async function call(method,path,session,body){
   const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(session?{Authorization:`Bearer ${session.token}`}:{})},body:body===undefined?undefined:JSON.stringify(body)});
   return {status:r.status,data:await r.json()};
  }
  const players=[];
  for(let i=0;i<5;i++)players.push((await call('POST','/api/v2/session/test')).data);
  const members=players.slice(0,4),host=members[0],outsider=players[4];
  const created=await call('POST','/api/v2/rooms',host,{total:4,cats:2,mice:2,nickname:'房主',venue:{...origin,radiusM:500,confirmed:true}});
  assert.equal(created.status,200);
  const {roomId}=created.data,url=`/api/v2/rooms/${roomId}`;
  const read=async p=>(await call('GET',url,p)).data;
  for(const p of members.slice(1))assert.equal((await call('POST',url+'/join',p,{nickname:'队员'})).status,200);
  assert.equal((await call('GET',url)).status,401);
  assert.equal((await call('GET',url,outsider)).status,403);
  await assert.rejects(socketSnapshot(base,roomId,outsider.token),/socket|response/i);
  await assert.rejects(socketSnapshot(base,roomId),/socket|response/i);
  assert.equal((await read(host)).rules.vision.version,TEAM_RANGE_VISION.version);
  assert.equal((await call('PUT',url+'/settings',host,{commandId:randomUUID(),expectedVersion:(await read(host)).version,mouseTeamVision:true})).data.error,'VISION_POLICY_FIXED');
  let sampleSeq=0;
  async function locate(p,meters,matchId){
   const point=typeof meters==='number'?north(meters):meters;
   const result=await call('POST',url+'/location',p,{...point,accuracy:5,sampledAt:now,sampleSeq:++sampleSeq,coordinateSystem:'gcj02',...(matchId?{matchId}:{})});
   assert.equal(result.data.accepted,true,JSON.stringify(result.data));
  }
  for(const p of members){await locate(p,0);assert.equal((await call('POST',url+'/ready',p,{ready:true})).status,200);}
  const started=(await call('POST',url+'/start',host,{})).data;
  const id=started.match.id;
  assert.equal(started.match.remainingMs,60000);
  assert.equal(started.match.vision.teamShare,true);
  const [catA,catB]=started.roster.filter(p=>p.role==='cat').map(r=>members.find(p=>p.id===r.id));
  const [mouse,nearA]=started.roster.filter(p=>p.role==='mouse').map(r=>members.find(p=>p.id===r.id));
  const publish=async (b=180)=>{for(const [p,x] of [[catA,-350],[catB,b],[mouse,0],[nearA,-210]])await locate(p,x,id);};
  now+=30000;await publish();
  now+=29999;await publish();
  assert.equal((await read(catA)).match.remainingMs,1);
  for(const cat of [catA,catB]){const snapshot=await read(cat);assert.deepEqual(enemies(snapshot),[]);assert.deepEqual(snapshot.intel,[]);}
  for(const mousePlayer of [mouse,nearA])assert.deepEqual(enemies(await read(mousePlayer)),[catA.id,catB.id].sort());
  now++;
  const startedChase=await read(catB);
  assert.equal(startedChase.match.phase,'CHASING');
  assert.equal(startedChase.match.remainingMs,360000);
  assert.deepEqual(enemies(startedChase),[mouse.id,nearA.id].sort());
  assert.deepEqual(enemyPoints(await read(catA)),enemyPoints(startedChase));
  assert.deepEqual((await read(catA)).intel,[]);
  now+=4500;await publish(250);
  const shared=await read(catA);
  assert.deepEqual(shared.intel,[],'a second cat within 300 m shares a point instead of a circle');
  assert.deepEqual(enemies(shared),[mouse.id,nearA.id].sort());
  const farMouse=await read(mouse);
  assert.equal(farMouse.nearbyCat,false);assert.equal(farMouse.catAlertRadiusM,100);
  assert.deepEqual(enemies(farMouse),[catA.id]);
  assert.deepEqual(enemies(await read(nearA)),[catA.id]);
  const mouseWire=await socketSnapshot(base,roomId,mouse.token);
  assert.deepEqual(enemyPoints(mouseWire),enemyPoints(farMouse));
  assert.deepEqual(mouseWire.intel,[]);
  now+=4500;await publish(340);
  const first=await read(catA);
  assert.equal(first.intel.length,0);
  assert.deepEqual(enemies(first),[nearA.id]);
  const wire=await socketSnapshot(base,roomId,catB.token);
  assert.deepEqual(wire.intel,[]);
  assert.deepEqual(enemyPoints(wire),enemyPoints(first));
  assert.deepEqual((await read(catA)).intel,[]);
  now+=5001;
  const lost=await read(catA);
  assert.deepEqual(lost.visiblePositions,[]);
  assert.deepEqual(lost.retainedEnemyIds,[nearA.id],'historical grant carries only the last authorized enemy ID');
  assert.deepEqual((await socketSnapshot(base,roomId,catA.token)).retainedEnemyIds,lost.retainedEnemyIds);
  await locate(catA,-350,id);await locate(mouse,0,id);
  assert.deepEqual(enemies(await read(mouse)),[],'an expired teammate must stop sharing a cat');
  assert.deepEqual((await socketSnapshot(base,roomId,catA.token)).intel,[]);
  await locate(nearA,-210,id);
  assert.deepEqual(enemies(await read(catB)),[nearA.id],'an active teammate may receive an authorized spot without a fresh self fix');
  assert.deepEqual(enemies(await read(mouse)),[catA.id]);
  await locate(catB,340,id);
  assert.deepEqual((await socketSnapshot(base,roomId,catA.token)).intel,[]);
  now+=4500;
  const moved={...origin,lng:origin.lng+145/6371000*180/Math.PI/Math.cos(origin.lat*Math.PI/180)};
  await locate(catA,-350,id);await locate(catB,340,id);await locate(nearA,-210,id);await locate(mouse,moved,id);
  const updated=await read(catA);
  assert.equal(updated.intel.length,0);
  assert.deepEqual((await read(catB)).intel,[]);
  assert.equal((await call('POST',url+'/cancel',host,{})).status,200);
  assert.deepEqual((await read(catA)).intel,[]);
  assert.deepEqual((await read(mouse)).visiblePositions,[]);
 }finally{await ctx.close();}
});

test('pilot version extends the next round without mutating frozen legacy timings',()=>{
 assert.equal(RULES.hidingMs,30000);
 assert.equal(nextRoundRules(RULES).hidingMs,60000);
 assert.equal(nextRoundRules(RULES).chasingMs,RULES.chasingMs);
 assert.equal(nextRoundRules(RULES).version,'pilot-0.5');
 assert.equal(visionFor('pilot-0.4'),RANGE_VISION);
 assert.equal(visionFor('pilot-0.5'),TEAM_RANGE_VISION);
});

test('rangeSight supports both, cat-only, mouse-only and neither team share modes',()=>{
 const match={phase:'CHASING',participants:[
  {id:'cat1',role:'cat',status:'active'},
  {id:'cat2',role:'cat',status:'active'},
  {id:'mouse1',role:'mouse',status:'active'},
  {id:'mouse2',role:'mouse',status:'active'}
 ]};
 const positions=new Map([
  ['cat1',north(-350)],
  ['cat2',north(340)],
  ['mouse1',north(0)],
  ['mouse2',north(-210)]
 ]);
 const ids=(viewer,vision)=>rangeSight(match,viewer,positions,1000,vision).exact.map(p=>p.id);
 const vBoth={...TEAM_RANGE_VISION,catTeamShare:true,mouseTeamShare:true};
 assert.deepEqual(ids(match.participants[1],vBoth),['mouse2']);
 assert.deepEqual(ids(match.participants[2],vBoth),['cat1']);

 const vCatOnly={...TEAM_RANGE_VISION,catTeamShare:true,mouseTeamShare:false};
 assert.deepEqual(ids(match.participants[1],vCatOnly),['mouse2'],'cat2 sees mouse2 via cat1');
 assert.deepEqual(ids(match.participants[2],vCatOnly),[],'mouse1 does not receive mouse2 sight');
 assert.deepEqual(ids(match.participants[3],vCatOnly),['cat1'],'mouse2 still sees cat1 locally');

 const vMouseOnly={...TEAM_RANGE_VISION,catTeamShare:false,mouseTeamShare:true};
 assert.deepEqual(ids(match.participants[1],vMouseOnly),[],'cat2 does not receive cat1 sight');
 assert.deepEqual(ids(match.participants[2],vMouseOnly),['cat1'],'mouse1 sees cat1 via mouse2');

 const vNone={...TEAM_RANGE_VISION,catTeamShare:false,mouseTeamShare:false};
 assert.deepEqual(ids(match.participants[1],vNone),[]);
 assert.deepEqual(ids(match.participants[2],vNone),[]);
 assert.deepEqual(ids(match.participants[0],vNone),['mouse2']);
 assert.deepEqual(ids(match.participants[3],vNone),['cat1']);
});
