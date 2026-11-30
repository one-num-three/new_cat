'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {once}=require('node:events');
const {Client}=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const WebSocket=require('ws');
const {createServer}=require('./server');
const {Service}=require('./service');
const {Store}=require('./store');
const {startRoomIdle,IDLE_MS,WINDOW_MS}=require('./room-idle');

const native=process.env.ROOM_IDLE_TEST_DATABASE_URL;
const game={total:2,cats:1,mice:1,nickname:'主持',venue:{lat:32,lng:118,radiusM:200,confirmed:true}};
async function fixture(t,{legacy=false}={}){
  const schema='idle_'+randomUUID().replaceAll('-','');
  const temp=fs.realpathSync(os.tmpdir());
  const folder=!native&&legacy?fs.mkdtempSync(path.join(temp,'catmouse-room-idle-')):null;
  let admin,dbUrl,ctx,origin,now=Date.now(),legacyId;
  t.after(async()=>{
    if(ctx)await ctx.close();
    if(admin){try{await admin.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');}finally{await admin.end();}}
    if(folder&&path.dirname(folder)===temp&&path.basename(folder).startsWith('catmouse-room-idle-'))fs.rmSync(folder,{recursive:true,force:true});
  });
  if(native){
    const url=new URL(native);
    assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
    assert.match(url.pathname,/^\/[a-z0-9_]+_organizertest$/);
    admin=new Client({connectionString:url.toString()});await admin.connect();
    await admin.query('CREATE SCHEMA '+schema);
    url.searchParams.set('options','-c search_path='+schema);dbUrl=url.toString();
  }
  if(legacy){
    const old=dbUrl?new Client({connectionString:dbUrl}):new PGlite(folder);
    if(dbUrl)await old.connect();
    try{
      await old.query('CREATE TABLE rooms(id UUID PRIMARY KEY,code TEXT UNIQUE NOT NULL,owner_id UUID NOT NULL,state JSONB NOT NULL)');
      legacyId=randomUUID();const actor=randomUUID();
      await old.query('INSERT INTO rooms VALUES ($1,$2,$3,$4)',[legacyId,'DEADBEEFAA',actor,{version:1,createdAt:now-7*86400000,members:[{id:actor}],match:null,history:[]}]);
    }finally{if(dbUrl)await old.end();else await old.close();}
  }
  async function boot(){
    ctx=await createServer({env:{NODE_ENV:'test',HOST:'127.0.0.1',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATABASE_URL:dbUrl,DATA_DIR:folder||'memory://'},now:()=>now});
    await new Promise((ok,fail)=>ctx.server.once('error',fail).listen(0,'127.0.0.1',ok));
    origin='http://127.0.0.1:'+ctx.server.address().port;
  }
  await boot();
  async function http(url,{method='GET',body,token,cookie,status=200}={}){
    const response=await fetch(origin+url,{method,headers:{'X-Organizer-Request':'1','Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    assert.equal(response.status,status,method+' '+url);return response;
  }
  return {get ctx(){return ctx;},get origin(){return origin;},dbUrl,legacyId,http,
    now:()=>now,set:n=>{now=n;},at:async id=>Number((await ctx.store.room(id)).last_human_at),
    async restart(){await ctx.close();ctx=null;await boot();}};
}

test('migration grants a full two hours to existing rooms and restart preserves the original deadline',async t=>{
  const f=await fixture(t,{legacy:true});
  const last=await f.at(f.legacyId);
  assert.ok(Math.abs(Date.now()-last)<20000);
  f.set(last+IDLE_MS-1);assert.equal(await f.ctx.roomIdle.poll(),0);
  await f.restart();assert.equal(await f.at(f.legacyId),last);
  f.set(last+IDLE_MS+WINDOW_MS+1);assert.equal(await f.ctx.roomIdle.poll(),1);
  assert.equal(await f.ctx.store.room(f.legacyId),null);
});

test('only authorized room-specific human traffic extends the deadline; real WS acknowledgements stay room-scoped',async t=>{
  const f=await fixture(t),{store,service}=f.ctx;
  const host=await store.createSession(),bot=await store.createSession(),other=await store.createSession();
  const a=(await service.create(host.id,game)).roomId,b=(await service.create(host.id,game)).roomId;
  await service.join(b,bot.id,'测试模拟');
  await service.mutate(b,host.id,room=>{room.state.members.find(p=>p.id===bot.id).simulated=true;});
  const desk='/api/v2/organizer',rp='/api/v2/rooms/';
  const ticket=await (await f.http(rp+a+'/organizer/pair',{method:'POST',body:{},token:host.token})).json();
  const cookie=(await f.http(desk+'/login',{method:'POST',body:{code:ticket.code}})).headers.get('set-cookie').split(';')[0];
  const screen=await (await f.http(desk+'/screen',{method:'POST',body:{enabled:true,expectedScreen:null},cookie})).json();
  const base=Math.max(await f.at(a),await f.at(b));
  const beforeB=await f.at(b);
  f.set(base+3600000);
  await f.http(desk+'/workspace',{cookie});
  await f.http('/api/v2/screen',{token:screen.token});
  await f.http(rp+b,{token:other.token,status:403});
  await f.http(rp+b,{token:bot.token});
  await service.advanceRoom(b,host.id);
  assert.equal(await f.at(b),beforeB);assert.ok(await f.at(a)<f.now());
  await f.http(desk+'/workspace/rooms/'+a,{cookie});
  assert.equal(await f.at(a),f.now());assert.equal(await f.at(b),beforeB);
  const socket=new WebSocket(f.origin.replace('http:','ws:')+desk+'/live?room='+a,{autoPong:false,headers:{Cookie:cookie,Origin:f.origin}});
  try{
    await once(socket,'open');
    f.set(base+IDLE_MS+WINDOW_MS*2);
    // While room snapshots arrive, time advances only after the peer answers a ping.
    const [challenge]=await once(socket,'ping',{signal:AbortSignal.timeout(22000)});
    assert.ok(await f.at(a)<f.now());
    socket.pong(challenge);
    for(let n=0;n<80&&await f.at(a)!==f.now();n++)await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(await f.at(a),f.now());assert.equal(await f.ctx.roomIdle.poll(),1);
    assert.equal(await store.room(b),null);assert.ok(await store.room(a));
  }finally{const closed=once(socket,'close');socket.close();await closed;}
  const playerWs=new WebSocket(f.origin.replace('http:','ws:')+'/api/v2/live?room='+a,{headers:{Authorization:'Bearer '+host.token}});
  try{
    await once(playerWs,'open');f.set(f.now()+WINDOW_MS*2);
    playerWs.send('PING');
    for(let n=0;n<80&&await f.at(a)!==f.now();n++)await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(await f.at(a),f.now());
    f.set(f.now()+WINDOW_MS*2);
  }finally{const closed=once(playerWs,'close');playerWs.close();await closed;}
  for(let n=0;n<80&&await f.at(a)!==f.now();n++)await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(await f.at(a),f.now(),'count the authenticated disconnect as the start of inactivity');
  f.set(f.now()+IDLE_MS+WINDOW_MS+1);assert.equal(await f.ctx.roomIdle.poll(),1);
});

test('idle cleanup archives an active game once before deleting room data',async t=>{
  const f=await fixture(t),{store,service,roomIdle}=f.ctx;
  const host=randomUUID(),guest=randomUUID(),{roomId}=await service.create(host,game);
  await service.join(roomId,guest,'选手');
  for(const actor of [host,guest]){
    await service.location(roomId,actor,{lat:32,lng:118,accuracy:4,coordinateSystem:'gcj02',sampledAt:f.now(),sampleSeq:1});
    await service.ready(roomId,actor,true);
  }
  const id=(await service.start(roomId,host)).match.id;
  await store.query('UPDATE rooms SET last_human_at=$2 WHERE id=$1',[roomId,f.now()-IDLE_MS-WINDOW_MS-1]);
  assert.equal(await roomIdle.poll(),1);assert.equal(await roomIdle.poll(),0);
  assert.equal(await store.room(roomId),null);
  const archived=(await store.query('SELECT result FROM match_results WHERE match_id=$1',[id])).rows;
  assert.equal(archived.length,1);assert.equal(archived[0].result.reason,'room_idle');
  assert.equal((await store.query("SELECT seq FROM events WHERE match_id=$1 AND kind='RESULT'",[id])).rows.length,1);
});

test('a new player joining by room code renews an expired candidate inside the admission transaction',async t=>{
  const f=await fixture(t),{store,service,roomIdle}=f.ctx;
  const {roomId,code}=await service.create(randomUUID(),game),first=await store.createSession();
  await store.query('UPDATE rooms SET last_human_at=$2 WHERE id=$1',[roomId,f.now()-IDLE_MS-WINDOW_MS-1]);
  await f.http('/api/v2/rooms/'+code+'/join',{method:'POST',token:first.token,body:{nickname:'新选手'}});
  assert.equal(await f.at(roomId),f.now());assert.equal(await roomIdle.poll(),0);
});

test('PostgreSQL reconnect wins a locked candidate and two workers commit only one deletion',{skip:!native},async t=>{
  const f=await fixture(t),{store,service,roomIdle}=f.ctx,actor=randomUUID();
  const {roomId}=await service.create(actor,game);
  const peerStore=new Store({url:f.dbUrl});await peerStore.init();
  const peerService=new Service(peerStore,{now:f.now}),peer=startRoomIdle(peerStore,peerService,f.now);
  let removals=0;
  for(const local of [service,peerService])local.updates.on('roomDeleted',()=>{removals++;});
  const stale=()=>store.query('UPDATE rooms SET last_human_at=$2 WHERE id=$1',[roomId,f.now()-IDLE_MS-WINDOW_MS-1]);
  try{
    await stale();
    await store.tx(async db=>{
      await store.room(roomId,db,true);
      await roomIdle.seen(roomId,actor,db);
      assert.equal(await peer.poll(),0);
    });
    assert.equal(await peer.poll(),0);assert.equal(await f.at(roomId),f.now());
    await stale();
    const counts=await Promise.all([roomIdle.poll(),peer.poll()]);
    assert.equal(counts[0]+counts[1],1);assert.equal(removals,1);
  }finally{await peer.close();await peerStore.close();}
});
