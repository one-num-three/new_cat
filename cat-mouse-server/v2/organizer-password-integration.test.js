'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {randomBytes,randomUUID,scryptSync}=require('node:crypto');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {Pool}=require('pg');
const WebSocket=require('ws');
const {createServer}=require('./server');

const api='/api/v2/organizer';
function makeCredentials(actor=randomUUID()){
  const password=randomBytes(24).toString('base64url'),salt=randomBytes(16);
  const key=scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
  return {password,env:{ORGANIZER_PASSWORD_ACTOR:actor,
    ORGANIZER_PASSWORD_HASH:'scrypt:v1:'+salt.toString('base64url')+':'+key.toString('base64url')}};
}

async function fixture(t,env={},persist=false){
  const pgUrl=process.env.ORGANIZER_PASSWORD_TEST_DATABASE_URL;
  const tempDir=persist&&!pgUrl?await fs.mkdtemp(path.join(os.tmpdir(),'catmouse-password-')):null;
  let ctx,origin,databaseUrl,administration,schema;
  t.after(async()=>{
    try{if(ctx)await ctx.close();}
    finally{
      if(tempDir)await fs.rm(tempDir,{recursive:true,force:true});
      if(administration){
        try{if(schema)await administration.query('DROP SCHEMA '+schema+' CASCADE');}
        finally{await administration.end();}
      }
    }
  });
  if(pgUrl){
    const url=new URL(pgUrl);
    assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
    assert.match(url.pathname,/^\/[a-z0-9_]+_organizertest$/);
    administration=new Pool({connectionString:url.toString()});
    const uniqueSchema='password_test_'+randomBytes(12).toString('hex');
    await administration.query('CREATE SCHEMA '+uniqueSchema);
    schema=uniqueSchema;
    url.searchParams.set('options','-c search_path='+schema);
    databaseUrl=url.toString();
  }
  async function boot(settings){
    ctx=await createServer({env:{NODE_ENV:'test',HOST:'127.0.0.1',ENABLE_LOCAL_TEST_IDENTITIES:'true',
      DATA_DIR:tempDir||'memory://',DATABASE_URL:databaseUrl,...settings}});
    await new Promise((ok,fail)=>ctx.server.once('error',fail).listen(0,'127.0.0.1',ok));
    origin='http://127.0.0.1:'+ctx.server.address().port;
  }
  await boot(env);
  async function request(url,status,{method='GET',body,cookie,token,headers={}}={}){
    const response=await fetch(origin+url,{method,headers:{'Content-Type':'application/json','X-Organizer-Request':'1',Origin:origin,
      ...(cookie?{Cookie:cookie}:{}),...(token?{Authorization:'Bearer '+token}:{}),...headers},
      ...(body!==undefined?{body:JSON.stringify(body)}:{})});
    assert.equal(response.status,status,method+' '+url);
    return response;
  }
  const login=(password,status=200,extras={})=>request(api+'/password-session',status,{method:'POST',body:{password},...extras});
  const getCookie=r=>r.headers.get('set-cookie').split(';')[0];
  async function room(name){
    const host=await (await request('/api/v2/session/test',200,{method:'POST',body:{}})).json();
    const state=await (await request('/api/v2/rooms',200,{method:'POST',token:host.token,body:{activityName:name,
      nickname:'房主',total:2,cats:1,mice:1,venue:{lat:32,lng:118,radiusM:200,confirmed:true}}})).json();
    return {id:state.roomId,host};
  }
  async function pair({id,host}){
    const ticket=await (await request('/api/v2/rooms/'+id+'/organizer/pair',200,{method:'POST',body:{},token:host.token})).json();
    return getCookie(await request(api+'/login',200,{method:'POST',body:{code:ticket.code}}));
  }
  function socket(roomId,cookie){
    return new WebSocket(origin.replace('http:','ws:')+api+'/live?room='+roomId,{headers:{Cookie:cookie,Origin:origin}});
  }
  return {request,login,getCookie,room,pair,socket,get store(){return ctx.store;},async restart(settings){
    await ctx.close();ctx=null;await boot(settings);
  }};
}

test('password entry is absent by default and user pairing remains available',async t=>{
  const f=await fixture(t);
  assert.ok(!(await (await f.request(api+'/entry',200)).json()).passwordEntry);
  await f.login(randomUUID(),404);
  await f.request(api+'/workspace',401);
  const room=await f.room('配对活动'),cookie=await f.pair(room);
  assert.equal((await (await f.request(api+'/state',200,{cookie})).json()).role,'host');
});

test('password operator can see and add to two hosts’ rooms without becoming a host',async t=>{
  const creds=makeCredentials(),f=await fixture(t,creds.env);
  const rooms=[await f.room('活动甲'),await f.room('活动乙')];
  const entry=await (await f.request(api+'/entry',200)).json();
  assert.deepEqual(entry,{rehearsal:false,passwordEntry:true});
  const wrong=await f.login(randomUUID(),401);
  assert.equal(wrong.headers.get('set-cookie'),null);
  assert.equal((await wrong.json()).error,'UNAUTHENTICATED');
  await f.request(api+'/workspace',401);
  await f.login(creds.password,403,{headers:{'X-Organizer-Request':''}});
  await f.login(creds.password,403,{headers:{Origin:'https://other.invalid'}});
  const login=await f.login(creds.password);
  const attrs=login.headers.get('set-cookie');
  assert.ok(attrs.includes('HttpOnly')&&attrs.includes('SameSite=Strict'));
  assert.equal((await login.json()).role,'operator');
  const cookie=f.getCookie(login);
  const directory=await (await f.request(api+'/workspace',200,{cookie})).json();
  assert.deepEqual(directory.rooms.map(r=>r.id).sort(),rooms.map(r=>r.id).sort());
  assert.equal(directory.role,'operator');
  for(const room of rooms){
    const url=api+'/workspace/rooms/'+room.id;
    const bot=await (await f.request(url+'/simulated-players',200,{method:'POST',body:{commandId:randomUUID()},cookie})).json();
    const view=await (await f.request(url,200,{cookie})).json();
    assert.equal(view.members.find(p=>p.id===bot.playerId).simulated,true);
    assert.equal(view.members.length,2);
    assert.ok(!view.members.some(p=>p.id===creds.env.ORGANIZER_PASSWORD_ACTOR));
    const viewAsHost=await (await f.request('/api/v2/rooms/'+room.id,200,{token:room.host.token})).json();
    assert.ok(viewAsHost.owner && viewAsHost.roster.find(p=>p.isOwner).id===room.host.id);
    await f.request(api+'/referee',403,{method:'PUT',body:{},cookie,headers:{'X-Organizer-Room':room.id}});
    await f.request(api+'/control/start',403,{method:'POST',body:{},cookie,headers:{'X-Organizer-Room':room.id}});
  }
  const paired=await f.pair(rooms[0]);
  await f.request(api+'/workspace/rooms/'+rooms[1].id,403,{cookie:paired});
  const ws=f.socket(rooms[1].id,cookie);
  t.after(()=>ws.terminate());
  const [frame]=await once(ws,'message',{signal:AbortSignal.timeout(8000)});
  assert.equal(JSON.parse(frame).room.id,rooms[1].id);
  const closing=once(ws,'close',{signal:AbortSignal.timeout(8000)});
  await f.request(api+'/logout',200,{method:'POST',body:{},cookie});
  assert.equal((await closing)[0],1008);
  await f.request(api+'/workspace',401,{cookie});
  await f.request(api+'/state',200,{cookie:paired});
});

test('archived directory survives deleted rooms, enforces ownership and paginates tied timestamps',async t=>{
  const creds=makeCredentials(),f=await fixture(t,creds.env);
  const a=await f.room('房主甲'),b=await f.room('房主乙');
  const oldRoom=randomUUID(),end=1600000000000,path=api+'/workspace/archive';
  const ownerCookie=await f.pair(a),operator=f.getCookie(await f.login(creds.password));
  const ownId=randomUUID();
  for(let i=0;i<27;i++){
    const own=i===0;
    await f.store.query('INSERT INTO match_results(match_id,room_id,result) VALUES ($1,$2,$3)',[
      own?ownId:randomUUID(),own?oldRoom:b.id,JSON.stringify({ownerId:own?a.host.id:b.host.id,
        endedAt:end,startedAt:end-1000,outcome:'cat_win',participants:[],captured:1,target:1})]);
  }
  await f.request(path,401);
  await f.request(path+'?before='+end,400,{cookie:operator});
  const list=async(cookie,extra='')=>(await f.request(path+extra,200,{cookie})).json();
  const own=await list(ownerCookie);
  assert.deepEqual(own.matches.map(m=>m.matchId),[ownId]);
  assert.equal(own.matches[0].code,null);
  const first=await list(operator),last=first.matches.at(-1);
  assert.equal(first.matches.length,25);
  assert.equal(first.more,true);
  const next=await list(operator,'?before='+last.endedAt+'&match='+last.matchId);
  const all=[...first.matches,...next.matches];
  assert.equal(next.more,false);
  assert.equal(new Set(all.map(m=>m.matchId)).size,27);
  const other=all.find(m=>m.roomId===b.id);
  assert.equal(other.name,'房主乙');
  const reportUrl=m=>api+'/workspace/rooms/'+m.roomId+'/reports/'+m.matchId;
  await f.request(reportUrl(own.matches[0]),200,{cookie:ownerCookie});
  await f.request(reportUrl(other),403,{cookie:ownerCookie});
});

test('password attempts are limited while paired hosts continue working',async t=>{
  const creds=makeCredentials(),f=await fixture(t,creds.env);
  const room=await f.room('限流验证'),wrong=randomUUID();
  for(let n=0;n<8;n++)await f.login(wrong,401);
  const limited=await f.login(creds.password,429);
  assert.equal((await limited.json()).error,'RATE_LIMITED');
  assert.equal(limited.headers.get('set-cookie'),null);
  await f.request(api+'/state',200,{cookie:await f.pair(room)});
});

test('rotating and disabling password credentials invalidates old HTTP and socket access while preserving host pairing',async t=>{
  const initial=makeCredentials(),rotated=makeCredentials(initial.env.ORGANIZER_PASSWORD_ACTOR);
  const f=await fixture(t,initial.env,true);
  const room=await f.room('轮换验证'),host=await f.pair(room);
  const previous=f.getCookie(await f.login(initial.password));
  await f.restart(rotated.env);
  await f.request(api+'/workspace',401,{cookie:previous});
  const ws=f.socket(room.id,previous);
  ws.on('error',()=>{});
  const [,res]=await once(ws,'unexpected-response',{signal:AbortSignal.timeout(8000)});
  assert.equal(res.statusCode,401);res.resume();ws.terminate();
  await f.login(initial.password,401);
  const current=f.getCookie(await f.login(rotated.password));
  await f.request(api+'/workspace/rooms/'+room.id,200,{cookie:current});
  await f.request(api+'/state',200,{cookie:host});
  await f.restart({});
  await f.request(api+'/workspace',401,{cookie:current});
  await f.login(rotated.password,404);
  await f.request(api+'/state',200,{cookie:host});
  await f.restart(initial.env);
  await f.request(api+'/workspace',401,{cookie:previous});
  await f.login(initial.password);
});
