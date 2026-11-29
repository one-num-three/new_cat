const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const WebSocket=require('ws');
const {createServer}=require('./server');
const {distance,RANGE_VISION,nextRoundRules,RULES}=require('./rules');
const {makeClue,rangeSight}=require('./visibility');

const origin={lat:32,lng:118};
const north=(meters,base=origin)=>({...base,lat:base.lat+meters/6371000*180/Math.PI});
const center=clue=>({lat:clue.cellLat,lng:clue.cellLng});
const enemies=s=>s.visiblePositions.filter(p=>p.relation==='enemy').map(p=>p.id);
const participants=[{id:'c1',role:'cat',status:'active'},{id:'c2',role:'cat',status:'active'},{id:'m',role:'mouse',status:'active'}];

test('distance boundaries, status and GPS freshness gate exact points and anonymous circles',()=>{
 const [c1,c2,mouse]=participants;
 const match={phase:'CHASING',participants,settings:{mouseTeamVision:true},intel:[makeClue('m',origin,0,30000)]};
 const positions=new Map([['m',origin],['c1',north(-350)],['c2',north(199.99)]]);
 const sight=id=>rangeSight(match,participants.find(p=>p.id===id),positions.get(id),positions,1000);
 assert.equal(sight(c1.id).intel.length,0);
 assert.deepEqual(sight(mouse.id).exact.map(p=>p.id),[c2.id]);
 positions.set(c2.id,north(200.01));
 assert.equal(sight(mouse.id).exact.length,0);
 assert.equal(sight(c1.id).intel.length,1);
 assert.deepEqual(Object.keys(sight(c1.id).intel[0]).sort(),['cellLat','cellLng','expiresAt','radiusM']);
 positions.set(c1.id,north(-299.99));
 assert.deepEqual(sight(c1.id).exact.map(p=>p.id),[mouse.id]);
 assert.equal(sight(c1.id).intel.length,0);
 positions.set(c1.id,north(-300.01));
 assert.equal(sight(c1.id).exact.length,0);
 assert.equal(sight(c1.id).intel.length,1);
 positions.delete(c2.id);
 assert.equal(sight(c1.id).intel.length,0,'a cat without a current fix blocks coarse hints');
 positions.set(c2.id,north(350));
 positions.set(mouse.id,north(90,center(match.intel[0])));
 assert.equal(sight(c1.id).intel.length,0,'an old circle must still enclose the fresh point');
 positions.set(mouse.id,origin);
 assert.equal(rangeSight(match,c1,positions.get(c1.id),positions,30000).intel.length,0);
 match.participants=participants.map(p=>p===mouse?{...p,status:'captured'}:p);
 assert.equal(sight(c1.id).intel.length,0);
 match.participants=participants;
 assert.deepEqual(rangeSight(match,c1,null,positions,1000),{exact:[],intel:[]});
 assert.deepEqual(rangeSight({...match,phase:'PAUSED'},c1,positions.get(c1.id),positions,1000),{exact:[],intel:[]});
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

test('HTTP and WebSocket enforce the same round clock, private range and reconnect state',async()=>{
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
  assert.equal((await read(host)).rules.vision.version,RANGE_VISION.version);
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
  const [catA,catB]=started.roster.filter(p=>p.role==='cat').map(r=>members.find(p=>p.id===r.id));
  const [mouse,nearA]=started.roster.filter(p=>p.role==='mouse').map(r=>members.find(p=>p.id===r.id));
  const publish=async (b=180)=>{for(const [p,x] of [[catA,-350],[catB,b],[mouse,0],[nearA,-210]])await locate(p,x,id);};
  now+=30000;await publish();
  now+=29999;await publish();
  assert.equal((await read(catA)).match.remainingMs,1);
  assert.deepEqual(enemies(await read(catB)),[]);
  assert.deepEqual((await read(catA)).intel,[]);
  assert.deepEqual(enemies(await read(mouse)),[catB.id]);
  assert.deepEqual(enemies(await read(nearA)),[catA.id]);
  now++;
  const startedChase=await read(catB);
  assert.equal(startedChase.match.phase,'CHASING');
  assert.equal(startedChase.match.remainingMs,360000);
  assert.deepEqual(enemies(startedChase),[mouse.id]);
  assert.deepEqual((await read(catA)).intel,[]);
  now+=4500;await publish(250);
  const first=await read(catA);
  assert.equal(first.intel.length,1);
  assert.deepEqual(enemies(first),[nearA.id]);
  assert.deepEqual(enemies(await read(mouse)),[]);
  assert.deepEqual(enemies(await read(nearA)),[catA.id]);
  assert.ok(distance(origin,center(first.intel[0]))>24);
  assert.ok(distance(origin,center(first.intel[0]))<first.intel[0].radiusM);
  const wire=await socketSnapshot(base,roomId,catA.token);
  assert.deepEqual(wire.intel,first.intel);
  assert.deepEqual(wire.visiblePositions,first.visiblePositions);
  now+=4500;await publish(340);
  assert.deepEqual((await read(catB)).intel,first.intel);
  assert.deepEqual((await read(catA)).intel,first.intel);
  now+=5001;await locate(catA,-350,id);await locate(mouse,0,id);await locate(nearA,-210,id);
  assert.deepEqual((await socketSnapshot(base,roomId,catA.token)).intel,[]);
  await locate(catB,340,id);
  assert.deepEqual((await socketSnapshot(base,roomId,catA.token)).intel,first.intel);
  now+=4500;
  const moved={...origin,lng:origin.lng+145/6371000*180/Math.PI/Math.cos(origin.lat*Math.PI/180)};
  await locate(catA,-350,id);await locate(catB,340,id);await locate(nearA,-210,id);await locate(mouse,moved,id);
  const updated=await read(catA);
  assert.notDeepEqual(updated.intel,first.intel);
  assert.equal(updated.intel.length,1);
  assert.ok(distance(moved,center(updated.intel[0]))>24&&distance(moved,center(updated.intel[0]))<updated.intel[0].radiusM);
  assert.deepEqual((await read(catB)).intel,updated.intel);
  assert.equal((await call('POST',url+'/cancel',host,{})).status,200);
  assert.deepEqual((await read(catA)).intel,[]);
  assert.deepEqual((await read(mouse)).visiblePositions,[]);
 }finally{await ctx.close();}
});

test('pilot version extends the next round without mutating frozen legacy timings',()=>{
 assert.equal(RULES.hidingMs,30000);
 assert.equal(nextRoundRules(RULES).hidingMs,60000);
 assert.equal(nextRoundRules(RULES).chasingMs,RULES.chasingMs);
});
