'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {once}=require('node:events');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const WebSocket=require('ws');
const {createServer}=require('./server');

const root='/api/v2/organizer/';
const publicKeys=['capacity','capturePoints','captured','joined','outcome','phase','ready','remainingMs','revision','score','serverTime','target'].sort();
test('host adds marked simulation members across phases with room isolation and retry-safe receipts', async t=>{
  const f=await fixture(t,{disk:true,offField:true});
  const path=root+'workspace/rooms/'+f.room.roomId;
  const add=(body,identity=f.desk,status=200)=>f.call(path+'/simulated-players','POST',body,identity,status);
  await add({commandId:randomUUID()}, {},401);
  await f.grant();
  const official=await f.login(f.ref);
  await add({commandId:randomUUID()},official,403);
  const foreign=await f.call('/api/v2/rooms','POST',f.config,f.outsider);
  await f.call(root+'workspace/rooms/'+foreign.roomId+'/simulated-players','POST',{commandId:randomUUID()},f.desk,403);
  const before=(await f.snap()).roster.filter(p=>!p.isReferee).length;
  const command={commandId:randomUUID()};
  const [a,b]=await Promise.all([add(command),add(command)]);
  assert.equal(a.playerId,b.playerId);
  assert.equal(typeof a.name,'string');
  const lobby=await f.call(path,'GET',undefined,f.desk);
  assert.equal(lobby.members.length,before+1);
  assert.equal(lobby.members.find(p=>p.id===a.playerId).simulated,true);
  assert.ok(!lobby.members.find(p=>p.id===f.player.id).simulated);
  const publicToken=(await f.op('screen','POST',{enabled:true})).token;
  checkPublic(await f.screen(publicToken),[a.playerId,a.name]);
  const normal=await f.call('/api/v2/session/test','POST',{});
  await f.call('/api/v2/rooms/'+foreign.roomId+'/join','POST',{nickname:'测试模拟',simulated:true},normal);
  assert.ok(!(await f.call('/api/v2/rooms/'+foreign.roomId,'GET',undefined,f.outsider)).roster.find(p=>p.id===normal.id).simulated);

  async function waitMember(id,predicate){
    for(let n=0;n<24;n++){
      const m=(await f.call(path,'GET',undefined,f.desk)).members.find(p=>p.id===id);
      if(m&&predicate(m))return m;
      await new Promise(resolve=>setTimeout(resolve,200));f.step(200);
    }
    assert.fail('simulated member did not reach expected state');
  }
  await waitMember(a.playerId,p=>p.ready&&p.position);
  const match=await f.start();
  const late=await add({commandId:randomUUID()});
  await waitMember(late.playerId,p=>p.position&&p.status==='active');
  assert.equal((await f.snap()).roster.find(p=>p.id===late.playerId).simulated,true);
  await f.control('pause');
  const paused=await add({commandId:randomUUID()});
  assert.equal((await f.snap()).match.phase,'PAUSED');
  assert.equal((await f.call(path,'GET',undefined,f.desk)).members.find(p=>p.id===paused.playerId).simulated,true);
  await f.control('cancel');
  const report=await f.op('reports/'+match);
  assert.equal(report.participants.find(p=>p.playerId===late.playerId).simulated,true);
  await f.reboot();
  assert.equal((await add(command)).playerId,a.playerId);
  assert.equal((await f.call(path,'GET',undefined,f.desk)).members.filter(p=>p.simulated).length,3);
});
async function fixture(t,{disk=false,offField=false,venue={lat:32.05551,lng:118.79991,radiusM:400,confirmed:true}}={}){
  const dbUrl=process.env.ORGANIZER_TEST_DATABASE_URL;
  if(dbUrl){const u=new URL(dbUrl);assert.ok(['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&/^\/[a-z0-9_]+_organizertest$/.test(u.pathname));}
  const temp=fs.realpathSync(os.tmpdir());
  const dataDir=disk&&!dbUrl?fs.mkdtempSync(path.join(temp,'catmouse-desk-')):'memory://';
  let ctx, base, now=Date.now(),seq=0;
  async function boot(){
    ctx=await createServer({env:{NODE_ENV:'test',HOST:'127.0.0.1',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:dataDir,DATABASE_URL:dbUrl},now:()=>now});
    await new Promise((ok,bad)=>ctx.server.once('error',bad).listen(0,'127.0.0.1',ok));base='http://127.0.0.1:'+ctx.server.address().port;
  }
  t.after(async()=>{if(ctx)await ctx.close();if(dataDir!=='memory://'&&path.dirname(dataDir)===temp&&path.basename(dataDir).startsWith('catmouse-desk-'))fs.rmSync(dataDir,{recursive:true,force:true});});
  await boot();
  async function raw(url,method='GET',body,identity={}){
    const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json','X-Organizer-Request':'1',...(identity.token?{Authorization:'Bearer '+identity.token}:{}),...(identity.cookie?{Cookie:identity.cookie}:{}),...identity.headers},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0],rawCookie:r.headers.get('set-cookie')};
  }
  async function call(url,method='GET',body,identity,status=200){
    const r=await raw(url,method,body,identity);
    assert.equal(r.status,status,method+' '+url+' '+(r.data.error||''));return r.data;
  }
  const users=[];for(let i=0;i<(offField?6:5);i++)users.push(await call('/api/v2/session/test','POST',{}));
  const [host,ref,player,other,outsider]=users, members=offField?[ref,player,other,users[5]]:users.slice(0,4);
  const config={total:4,cats:1,mice:3,target:3,...(offField?{hostMode:'referee'}:{}),nickname:'主持名',venue};
  const room=await call('/api/v2/rooms','POST',config,host), rp='/api/v2/rooms/'+room.roomId;
  for(const [i,p] of members.filter(p=>p!==host).entries())await call(rp+'/join','POST',{nickname:'成员名'+i},p);
  async function pair(user,status=200){return call(rp+'/organizer/pair','POST',{},user,status);}
  async function login(user){
    const ticket=await pair(user);
    const r=await raw(root+'login','POST',{code:ticket.code});assert.equal(r.status,200);
    assert.match(r.rawCookie,/HttpOnly/);assert.match(r.rawCookie,/SameSite=Strict/);return {cookie:r.cookie};
  }
  const desk=await login(host);
  const op=async(url,method='GET',body,identity=desk,status=200)=>{
    if(url==='screen'&&body&&!Object.hasOwn(body,'expectedScreen')){
      const state=await call(root+'state','GET',undefined,identity);
      body={...body,expectedScreen:state.screenVersion};
    }
    return call(root+url,method,body,identity,status);
  };
  const snap=(p=host)=>call(rp,'GET',undefined,p);
  const stamp=async()=>{const s=await op('state');return {matchId:s.matchId,expectedSeq:s.seq,commandId:randomUUID()};};
  async function control(action,body,status=200){const s=await op('state');return op('control/'+action,'POST',body||{phase:s.board.phase,matchId:s.matchId,expectedSeq:s.seq,commandId:randomUUID()},desk,status);}
  async function grant(enabled=true){return op('referee','PUT',{commandId:randomUUID(),expectedVersion:(await op('state')).version,playerId:ref.id,enabled});}
  async function locate(matchId=null){
    const roster=(await snap()).roster;
    for(const [i,p] of members.entries()){
      if(matchId&&['captured','left'].includes(roster.find(x=>x.id===p.id)?.status))continue;
      await call(rp+'/location','POST',{lat:config.venue.lat+i*.00001,lng:config.venue.lng,accuracy:3,sampledAt:now,sampleSeq:++seq,coordinateSystem:'gcj02',...(matchId?{matchId}:{})},p);
    }
  }
  async function start(){
    await locate();for(const p of members)await call(rp+'/ready','POST',{ready:true},p);
    return (await control('start')).matchId;
  }
  async function chase(id){for(let i=0;i<3;i++){now+=20000;await locate(id);}assert.equal((await snap()).match.phase,'CHASING');}
  async function capture(id){
    const s=await snap(),as=role=>members.find(p=>s.roster.some(m=>m.id===p.id&&m.role===role&&m.status==='active'));
    const proof=await call(rp+'/token','POST',{},as('mouse'));
    const body={matchId:id,token:proof.token,commandId:randomUUID()};
    const result=await call(rp+'/capture','POST',body,as('cat'));
    assert.deepEqual(await call(rp+'/capture','POST',body,as('cat')),result);return result;
  }
  async function wire(user){
    return new Promise((resolve,reject)=>{
      const ws=new WebSocket(base.replace('http:','ws:')+'/api/v2/live?room='+room.roomId,{headers:{Authorization:'Bearer '+user.token}});
      const timer=setTimeout(()=>{ws.terminate();reject(Error('WS snapshot timed out'));},7000);
      ws.on('error',err=>{clearTimeout(timer);reject(err);});
      ws.on('message',data=>{const frame=JSON.parse(data);if(frame.type==='SNAPSHOT'){clearTimeout(timer);ws.close();resolve(frame.payload);}});
    });
  }
  async function mapWire(){
    const ws=new WebSocket(base.replace('http:','ws:')+root+'live?room='+room.roomId,{headers:{Cookie:desk.cookie}});
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{ws.terminate();reject(Error('desk snapshot timed out'));},7000);
      ws.once('error',error=>{clearTimeout(timer);reject(error);});
      ws.once('message',data=>{clearTimeout(timer);ws.close();resolve(JSON.parse(data).room);});
    });
  }
  return {raw,call,op,room,rp,config,members,host,ref,player,other,outsider,desk,pair,login,snap,stamp,control,grant,locate,start,chase,capture,wire,mapWire,
    screen:(token,status=200)=>call('/api/v2/screen','GET',undefined,{token},status),step(ms){now+=ms;},
    get origin(){return base;},get store(){return ctx.store;},get service(){return ctx.service;},get simulations(){return ctx.simulations;},async reboot(){await ctx.close();ctx=null;await boot();}};
}

test('confirmed room deletion archives exactly once, isolates owners and revokes player, desk and screen access',async t=>{
  const f=await fixture(t),roomId=f.room.roomId,map=root+'workspace/rooms/'+roomId;
  const foreign=await f.call('/api/v2/rooms','POST',f.config,f.outsider);
  await f.grant();
  const official=await f.login(f.ref);
  const token=(await f.op('screen','POST',{enabled:true})).token;
  const matchId=await f.start(),state=await f.call(map,'GET',undefined,f.desk);
  const confirmation={expectedVersion:state.version,expectedMatchId:matchId};
  await f.call(map,'DELETE',confirmation,{},401);
  await f.call(map,'DELETE',confirmation,official,403);
  await f.call(root+'workspace/rooms/'+foreign.roomId,'DELETE',confirmation,f.desk,403);
  await f.call(map,'DELETE',{},f.desk,400);
  assert.equal((await f.call(map,'DELETE',{...confirmation,expectedVersion:state.version-1},f.desk,400)).error,'VERSION_CONFLICT');
  assert.equal((await f.call(map,'DELETE',{...confirmation,expectedMatchId:randomUUID()},f.desk,400)).error,'MATCH_CHANGED');
  assert.equal((await f.call(f.rp,'DELETE',{},f.host,400)).error,'IN_PROGRESS');

  const archive=f.service.archiveRound;
  f.service.archiveRound=async function(...args){await archive.apply(this,args);throw Error('TEST_WRITE_FAILURE');};
  try{assert.equal((await f.call(map,'DELETE',confirmation,f.desk,400)).error,'TEST_WRITE_FAILURE');}
  finally{f.service.archiveRound=archive;}
  assert.equal((await f.store.query('SELECT match_id FROM match_results WHERE match_id=$1',[matchId])).rows.length,0);
  assert.equal((await f.op('state')).matchId,matchId);
  assert.equal((await f.screen(token)).phase,'HIDING');

  const wsBase=f.origin.replace('http:','ws:'),deskSocket=new WebSocket(wsBase+root+'live?room='+roomId,{headers:{Cookie:f.desk.cookie}});
  const playerSocket=new WebSocket(wsBase+'/api/v2/live?room='+roomId,{headers:{Authorization:'Bearer '+f.host.token}});
  t.after(()=>{deskSocket.terminate();playerSocket.terminate();});
  await Promise.all([deskSocket,playerSocket].map(ws=>once(ws,'message',{signal:AbortSignal.timeout(7000)})));
  const closed=Promise.all([deskSocket,playerSocket].map(ws=>once(ws,'close',{signal:AbortSignal.timeout(7000)})));
  assert.deepEqual(await f.call(map,'DELETE',confirmation,f.desk),{deleted:true,roomId});
  assert.deepEqual((await closed).map(([code])=>code),[1008,1000]);
  await f.op('state','GET',undefined,f.desk,401);
  await f.screen(token,401);
  const report=await f.call('/api/v2/matches/'+matchId+'/organizer-report','GET',undefined,f.host);
  assert.equal(report.reason,'organizer_deleted');
  assert.equal(report.reconciled,true);
  assert.equal(report.timeline.filter(e=>e.kind==='RESULT').length,1);
  assert.equal(report.timeline.find(e=>e.kind==='RESULT').actorId,f.host.id);
  await f.call('/api/v2/matches/'+matchId+'/organizer-report','GET',undefined,f.outsider,403);
  assert.equal(await f.store.room(roomId),null);
  assert.ok(await f.store.room(foreign.roomId));
});

test('operator deletes another owner’s room and can read its completed archive without changing the outcome',async t=>{
  const f=await fixture(t),roomId=f.room.roomId,map=root+'workspace/rooms/'+roomId;
  const matchId=await f.start();await f.control('cancel');
  const before=await f.op('reports/'+matchId);
  const other=await f.call('/api/v2/rooms','POST',f.config,f.outsider);
  const ticket=await f.call('/api/v2/rooms/'+other.roomId+'/organizer/pair','POST',{},f.outsider);
  const otherDesk=await f.raw(root+'login','POST',{code:ticket.code});
  f.service.operators.add(f.outsider.id);
  const ops=await f.call('/api/v2/staff/operator-pair','POST',{},f.outsider);
  const operator=await f.raw(root+'login','POST',{code:ops.code});
  const state=await f.call(map,'GET',undefined,operator);
  await f.call(map,'DELETE',{expectedVersion:state.version,expectedMatchId:matchId},operator);
  assert.deepEqual(await f.call(map+'/reports/'+matchId,'GET',undefined,operator),before);
  const history=await f.call(map+'/history','GET',undefined,operator);
  assert.equal(history[0].matchId,matchId);
  assert.deepEqual(await f.call(map+'/history','GET',undefined,otherDesk),[]);
  await f.call(map+'/reports/'+matchId,'GET',undefined,otherDesk,403);
  assert.equal((await f.call(root+'workspace','GET',undefined,operator)).rooms.some(r=>r.id===roomId),false);
});
function checkPublic(data,privateStrings=[]){
  assert.deepEqual(Object.keys(data).sort(),publicKeys);assert.deepEqual(Object.keys(data.score).sort(),['cat','mouse']);
  for(const k of publicKeys.filter(k=>k!=='score'))assert.ok(data[k]===null||['string','number'].includes(typeof data[k]),k);
  for(const s of privateStrings)assert.ok(!JSON.stringify(data).includes(s), 'private data in public display');
}

function playerPage(snapshot) {
  const source=path.resolve(__dirname,'../../pages/map/map.js'),load=require('node:module').createRequire(source);
  let page;
  require('node:vm').runInNewContext(fs.readFileSync(source,'utf8'),{
    Page:p=>{page=p;},wx:{getStorageSync:()=>snapshot.viewerId}, Date, Math, setInterval,clearInterval,setTimeout,clearTimeout,
    require:p=>p.endsWith('/location-v2')?{start(){},stop(){}}:p.endsWith('/v2')?{config:{}}:load(p)
  });
  page.active=true;page.data.roomId=snapshot.roomId;page.setData=patch=>Object.assign(page.data,patch);
  page.receiveSnapshot(snapshot);
  return page.data;
}

test('real identity pairing, one-time redemption, role revocation, parent logout and projector isolation',async t=>{
  const f=await fixture(t);
  await f.op('state','GET',undefined,{},401);await f.op('state','GET',undefined,f.host,401);
  await f.pair(f.outsider,403);await f.pair(f.player,403);
  const ticket=await f.pair(f.host);
  const logins=await Promise.all([1,2].map(()=>f.raw(root+'login','POST',{code:ticket.code})));
  assert.deepEqual(logins.map(r=>r.status).sort(),[200,400]);
  const expired=await f.pair(f.host);f.step(120001);assert.equal((await f.raw(root+'login','POST',{code:expired.code})).status,400);
  const noHeader=await f.raw(root+'screen','POST',{enabled:true},{...f.desk,headers:{'X-Organizer-Request':''}});assert.equal(noHeader.status,403);
  await f.grant();const refDesk=await f.login(f.ref);
  assert.equal((await f.op('state','GET',undefined,refDesk)).role,'referee');
  for(const [url,method,body] of [['screen','POST',{enabled:true}],['rule','POST',{}],['control/start','POST',{}],['teams','PUT',{}],['referee','PUT',{}],['history','GET']])await f.op(url,method,body,refDesk,403);
  const a=await f.op('screen','POST',{enabled:true});
  checkPublic(await f.screen(a.token),[f.room.code,f.room.roomId,f.host.id,f.config.nickname]);
  await f.screen(f.host.token,401);await f.call('/api/v2/screen','GET',undefined,f.desk,401);
  await f.op('state','GET',undefined,{token:a.token},401);await f.call(f.rp,'GET',undefined,{token:a.token},401);
  const b=await f.op('screen','POST',{enabled:true});await f.screen(a.token,401);
  assert.equal((await f.op('screen','POST',{enabled:false,expectedScreen:a.version},f.desk,400)).error,'VERSION_CONFLICT');
  checkPublic(await f.screen(b.token));
  await f.op('screen','POST',{enabled:false});await f.screen(b.token,401);
  await f.grant(false);await f.op('state','GET',undefined,refDesk,401);await f.pair(f.ref,403);
  await f.grant();await f.op('state','GET',undefined,refDesk,401);
  const refAgain=await f.login(f.ref);await f.call('/api/v2/session/logout','POST',{},f.ref);await f.op('state','GET',undefined,refAgain,401);
  const c=await f.op('screen','POST',{enabled:true});f.step(12*3600000+1);await f.screen(c.token,401);await f.op('state','GET',undefined,f.desk,401);
});

test('preparation through two verified QR captures, weighted rule changes, counted-once judgments, player WS, archived report and rematch',async t=>{
  const f=await fixture(t,{disk:true}),secretNote='裁判台私密备注-187',ruleNote='主持人内部调整依据';
  await f.control('start',null,400);
  const head=await f.op('state');
  await f.op('teams','PUT',{total:4,cats:1,mice:3,target:3,commandId:randomUUID(),expectedVersion:head.version});
  await f.grant();const judge=await f.login(f.ref);
  const display=await f.op('screen','POST',{enabled:true});
  const mid=await f.start(),lobby=await f.snap();
  const cat=f.members.find(p=>lobby.roster.some(r=>r.id===p.id&&r.role==='cat'));
  const catView=await f.snap(cat);
  assert.ok(catView.visiblePositions.length);assert.ok(catView.visiblePositions.every(p=>p.id===cat.id));
  const firstRule=catView.match.scoringRule;assert.deepEqual(firstRule,{target:3,capturePoints:1,revision:1});
  await f.chase(mid);assert.ok((await f.snap(cat)).visiblePositions.length>1);
  assert.equal((await f.capture(mid)).captured,1);assert.deepEqual((await f.snap()).match.score,{cat:1,mouse:0});
  const cmd={...await f.stamp(),team:'mouse',delta:6,reason:secretNote};
  const judged=await Promise.all([1,2].map(()=>f.op('ruling','POST',cmd,judge)));assert.deepEqual(judged[0],judged[1]);
  assert.equal((await f.op('ruling','POST',{...cmd,delta:1},judge,400)).error,'COMMAND_CONFLICT');
  assert.equal((await f.op('ruling','POST',{...cmd,commandId:randomUUID()},judge,400)).error,'VERSION_CONFLICT');
  const change={...await f.stamp(),target:2,capturePoints:3,reason:ruleNote};
  await f.op('rule','POST',{...change,target:1},f.desk,400);await f.op('rule','POST',{...change,winner:'mouse_win'},f.desk,400);
  const applied=await f.op('rule','POST',change);assert.deepEqual(applied.rule,{revision:2,target:2,capturePoints:3});
  assert.deepEqual(await f.op('rule','POST',change),applied);
  const pause=await f.control('pause');assert.equal(pause.phase,'PAUSED');f.step(2000);await f.locate(mid);
  const wire=await f.wire(f.player);assert.equal(wire.match.phase,'PAUSED');assert.deepEqual(wire.visiblePositions,[]);
  assert.deepEqual(wire.match.score,{cat:1,mouse:6});assert.deepEqual(wire.match.scoringRule,applied.rule);
  const page=playerPage(wire);
  assert.equal(page.match.target,2);assert.equal(page.match.score.mouse,6);
  assert.ok(page.events.some(e=>e.label==='规则第 2 版 · 目标 2，每次抓捕 3 分'));
  assert.ok(page.events.some(e=>e.label==='裁判记录 · 鼠队 +6 分'));
  assert.match(fs.readFileSync(path.resolve(__dirname,'../../pages/map/map.wxml'),'utf8'), /\{\{event\.label\}\}/);
  assert.ok(wire.events.some(e=>e.kind==='RULE_CHANGE'));assert.ok(wire.events.some(e=>e.kind==='RULING'));
  for(const note of [secretNote,ruleNote])assert.ok(!JSON.stringify(wire).includes(note));
  const board=await f.screen(display.token);checkPublic(board,[...f.members.map(p=>p.id),secretNote,ruleNote,mid,f.room.code,'32.05551']);
  assert.deepEqual(board.score,wire.match.score);assert.equal(board.target,2);
  const staff=await f.op('state');assert.ok(staff.ledger.find(e=>e.reason===secretNote).actorId===f.ref.id);
  assert.ok(!JSON.stringify(staff).includes('visiblePositions'));assert.ok(!JSON.stringify(staff).includes('32.05551'));
  await f.control('resume');const stale={...await f.stamp(),phase:'CHASING'};
  const finish=await f.capture(mid);assert.equal(finish.outcome,'cat_win');assert.equal(finish.captured,2);
  const final=await f.snap();assert.deepEqual(final.match.score,{cat:4,mouse:6});assert.equal((await f.screen(display.token)).outcome,'cat_win');
  assert.deepEqual(await f.op('ruling','POST',cmd,judge),judged[0]);
  assert.equal((await f.op('ruling','POST',{...cmd,commandId:randomUUID()},judge,400)).error,'MATCH_FINISHED');
  const report=await f.op('reports/'+mid);
  assert.deepEqual(report.score,{cat:4,mouse:6});assert.deepEqual(report.adjustments,{cat:0,mouse:6});assert.equal(report.capturePoints,4);
  assert.equal(report.captured,2);assert.equal(report.participants.length,4);assert.equal(report.participants.find(p=>p.playerId===cat.id).captures,2);
  assert.equal(report.pausedMs,2000);assert.equal(report.reconciled,true);assert.equal(report.activeMs,60000);assert.equal(report.pauses,1);
  assert.deepEqual(report.timeline.filter(e=>e.kind==='CAPTURE').map(e=>[e.points,e.revision]),[[1,1],[3,2]]);
  const rules=report.timeline.filter(e=>e.kind==='RULE_CHANGE');assert.equal(rules.length,1);assert.deepEqual(rules[0].before,firstRule);assert.equal(rules[0].reason,ruleNote);
  assert.equal(report.timeline.filter(e=>e.kind==='RULING').length,1);
  const pg=await f.store.query('SELECT seq,kind FROM events WHERE match_id=$1 ORDER BY seq',[mid]);
  assert.deepEqual(report.timeline.map(e=>[e.seq,e.kind]),pg.rows.map(e=>[e.seq,e.kind]));
  await f.op('reports/'+mid,'GET',undefined,judge,403);
  await f.reboot();assert.deepEqual(await f.op('reports/'+mid),report);assert.equal((await f.op('history'))[0].matchId,mid);
  const next=await f.start();assert.notEqual(next,mid);assert.equal((await f.snap()).match.target,3);assert.deepEqual((await f.snap()).match.score,{cat:0,mouse:0});
  assert.equal((await f.control('cancel',stale,400)).error,'MATCH_CHANGED');assert.deepEqual(await f.op('reports/'+mid),report);
  await f.control('cancel');assert.equal((await f.op('reports/'+next)).outcome,'cancelled');
});

test('a concurrent edit with a stale cursor loses, a failed ledger write rolls back, and active recovery retains the rule and score',async t=>{
  const f=await fixture(t,{disk:true});const mid=await f.start();
  const base={...await f.stamp(),reason:'现场判定',delta:-2,team:'cat'};
  const results=await Promise.all([base,{...base,commandId:randomUUID()}].map(b=>f.raw(root+'ruling','POST',b,f.desk)));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
  assert.equal(results.find(r=>r.status===400).data.error,'VERSION_CONFLICT');
  const before=(await f.op('state')).seq, change={...await f.stamp(),target:2,capturePoints:2,reason:'活动现场调整'};
  const saveReceipt=f.service.saveReceipt;
  f.service.saveReceipt=()=>{throw Error('INJECTED_ROLLBACK');};
  try{assert.equal((await f.op('rule','POST',change,f.desk,400)).error,'INJECTED_ROLLBACK');}
  finally{f.service.saveReceipt=saveReceipt;}
  assert.equal((await f.op('state')).seq,before);
  assert.equal((await f.store.query("SELECT seq FROM events WHERE match_id=$1 AND kind='RULE_CHANGE'",[mid])).rows.length,0);
  await f.op('rule','POST',change);f.step(11000);await f.reboot();
  const recovered=await f.op('state');assert.equal(recovered.board.phase,'PAUSED');assert.equal(recovered.board.revision,2);
  assert.equal(recovered.board.score.cat,-2);assert.ok(recovered.ledger.some(e=>e.kind==='PAUSE'&&e.reason==='server_restart'));
  // The host confirms the restart pause while the players are still regaining GPS.
  await f.control('resume');await f.control('cancel');
  const report=await f.op('reports/'+mid);assert.equal(report.reconciled,true);assert.equal(report.finalRule.capturePoints,2);
  assert.equal(report.pausedMs,11000);assert.equal(report.activeMs,0);
});

test('older PG events count unit captures, and a different room owner cannot obtain the report by match ID',async t=>{
  const f=await fixture(t);const mid=randomUUID(),actor=f.host.id;
  await f.store.query('INSERT INTO match_results VALUES ($1,$2,$3)',[mid,f.room.roomId,JSON.stringify({ownerId:actor,outcome:'cat_win',reason:'capture_target',captured:1,target:1,endedAt:2000,rulesVersion:'pilot-0.4',participants:[{id:actor,nickname:'原成员',role:'cat',status:'active'}]})]);
  await f.store.query('INSERT INTO events VALUES ($1,1,$2,$3,1000),($1,2,$4,$5,1900),($1,3,$6,$7,2000)',[mid,'START','{}','CAPTURE',JSON.stringify({catId:actor,mouseId:f.player.id}),'RESULT','{"outcome":"cat_win"}']);
  const r=await f.op('reports/'+mid);assert.deepEqual(r.score,{cat:1,mouse:0});assert.equal(r.timeline[1].points,1);assert.equal(r.reconciled,true);
  const otherRoom=await f.call('/api/v2/rooms','POST',f.config,f.outsider);
  const code=await f.call('/api/v2/rooms/'+otherRoom.roomId+'/organizer/pair','POST',{},f.outsider);
  const other=await f.raw(root+'login','POST',{code:code.code});
  assert.deepEqual(await f.op('history','GET',undefined,other),[]);
  await f.op('reports/'+mid,'GET',undefined,other,400);
});

test('a deadline reached during a host departure archives the original participants and owner once',async t=>{
  const f=await fixture(t);const id=await f.start();await f.chase(id);f.step(360001);
  await f.call(f.rp+'/leave','POST',{},f.host);
  const r=(await f.store.query('SELECT result FROM match_results WHERE match_id=$1',[id])).rows[0].result;
  assert.equal(r.ownerId,f.host.id);assert.equal(r.participants.length,4);assert.equal(r.outcome,'mouse_win');
  assert.equal(r.participants.find(p=>p.id===f.host.id).nickname,'主持名');
  assert.equal((await f.store.query("SELECT seq FROM events WHERE match_id=$1 AND kind='RESULT'",[id])).rows.length,1);
  await f.op('state','GET',undefined,f.desk,401);
  const nextOwner=f.ref;
  assert.equal((await f.snap(nextOwner)).owner,true);
  await f.call(f.rp,'DELETE',{},nextOwner);
  const url='/api/v2/matches/'+id+'/organizer-report';
  assert.equal((await f.call(url,'GET',undefined,f.host)).outcome,'mouse_win');
  await f.call(url,'GET',undefined,nextOwner,403);
});

test('off-field officials require host approval, never occupy a playing seat, and retain a named ruling in the archive after revocation',async t=>{
  const f=await fixture(t), staff=f.outsider, name='场外裁判甲', checkIn=()=>f.call(f.rp+'/organizer/check-in','POST',{nickname:name},staff);
  assert.deepEqual(await checkIn(),{approved:false});assert.deepEqual(await checkIn(),{approved:false});
  assert.equal((await f.op('state')).officials.length,1);await f.pair(staff,403);
  const grant=async enabled=>f.op('referee','PUT',{playerId:staff.id,enabled,expectedVersion:(await f.op('state')).version,commandId:randomUUID()});
  await grant(true);assert.deepEqual(await checkIn(),{approved:true});const desk=await f.login(staff);
  assert.equal((await f.op('state','GET',undefined,desk)).role,'referee');
  await f.call(f.rp,'GET',undefined,staff,403);await f.call(f.rp+'/location','POST',{},staff,403);await f.call(f.rp+'/ready','POST',{ready:true},staff,403);
  assert.equal((await f.call(f.rp+'/join','POST',{nickname:name},staff,400)).error,'OFFICIAL_SEAT');
  const mid=await f.start();assert.equal((await f.snap()).roster.length,4);
  const board=(await f.op('screen','POST',{enabled:true})).token;checkPublic(await f.screen(board),[staff.id,name]);
  const note='现场接力完成';await f.op('ruling','POST',{...await f.stamp(),team:'mouse',delta:2,reason:note},desk);
  assert.equal((await f.snap()).match.score.mouse,2);await grant(false);
  await f.op('state','GET',undefined,desk,401);await f.pair(staff,403);
  await f.control('cancel');
  const r=await f.op('reports/'+mid);assert.equal(r.participants.length,4);
  assert.ok(!r.participants.some(p=>p.playerId===staff.id));assert.equal(r.timeline.find(e=>e.kind==='RULING').operator,name);
  assert.ok(r.reconciled);assert.equal(r.adjustments.mouse,2);
});

test('单房全员地图隔离，定位精度、低质量报文与过期点正确显示',async t=>{
  const f=await fixture(t,{offField:true}),base='workspace/rooms/'+f.room.roomId;
  const other=await f.call('/api/v2/rooms','POST',f.config,f.outsider);
  const directory=await f.op('workspace');
  assert.deepEqual(directory.rooms.map(r=>r.id),[f.room.roomId]);
  await f.op('workspace/rooms/'+other.roomId,'GET',undefined,f.desk,403);
  await f.grant();const ref=await f.login(f.ref);await f.op(base,'GET',undefined,ref,403);
  const blank=await f.op(base);assert(blank.members.every(m=>m.quality.level==='missing'&&m.position===null));
  const id=await f.start();await f.locate(id);const first=(await f.op(base)).members.find(p=>p.id===f.player.id);
  assert.equal(first.quality.level,'good');assert(first.position);
  f.step(40);const fix={...f.config.venue,accuracy:179,sampleSeq:1000,sampledAt:f.service.now(),coordinateSystem:'gcj02',matchId:id};
  await f.call(f.rp+'/location','POST',fix,f.player,400);
  const weak=(await f.op(base)).members.find(p=>p.id===f.player.id);
  assert.deepEqual(weak.position,first.position);assert.equal(weak.quality.level,'poor');assert.equal(weak.quality.accuracy,179);assert.equal(weak.quality.accepted,false);
  f.step(11000);const stale=(await f.op(base)).members.find(p=>p.id===f.player.id);assert.equal(stale.quality.level,'stale');assert(stale.position);
  await f.locate(id);const recovered=(await f.op(base)).members.find(p=>p.id===f.player.id);
  assert.equal(recovered.quality.accepted,true);assert.equal(recovered.quality.level,'good');
  await f.op(base+'/players/'+f.outsider.id+'?match='+id,'GET',undefined,f.desk,400);
  const pub=await f.op('screen','POST',{enabled:true});checkPublic(await f.screen(pub.token),['accuracy','members','quality']);
});

test('真实抓捕地点、个人积分、轨迹、求助和广播分别投递到相应身份',async t=>{
  const f=await fixture(t,{offField:true}),id=await f.start(),base='workspace/rooms/'+f.room.roomId;
  await f.chase(id);await f.capture(id);
  const state=await f.op(base);
  const cat=state.members.find(p=>p.team==='cat'),mouse=state.members.find(p=>p.status==='captured');
  const view=who=>f.op(base+'/players/'+who.id+'?match='+id);
  const a=await view(cat),b=await view(mouse);
  assert.equal(a.captures[0].otherName,mouse.name);assert.equal(b.captures[0].otherName,cat.name);
  assert.equal(b.captures[0].caught,true);assert(b.captures[0].position&&a.points.length>0);
  assert.equal(a.steps,null);assert.equal(a.item,null);
  const cmd={...await f.stamp(),team:'cat',playerId:cat.id,delta:2,reason:'个人协作'};
  await f.op(base+'/ruling','POST',cmd);await f.op(base+'/ruling','POST',cmd);
  assert.equal((await f.op(base)).members.find(p=>p.id===cat.id).score,3);
  assert.equal((await f.snap(f.members.find(p=>p.id===cat.id))).match.myScore,3);
  const query=await f.op(base+'/players/'+cat.id+'?match='+id+'&after='+a.points.at(-1).at);assert.deepEqual(query.points,[]);
  const help=randomUUID();await f.call(f.rp+'/sos','POST',{matchId:id,commandId:help},f.player);
  assert.equal((await f.op(base)).members.find(p=>p.id===f.player.id).sos.id,help);
  assert(!(await f.snap(f.other)).events.some(e=>e.kind==='SOS'));
  await f.op(base+'/resolve','POST',{matchId:id,playerId:f.player.id,requestId:help,commandId:randomUUID()});
  await f.op(base+'/broadcast','POST',{matchId:id,commandId:randomUUID(),text:'请回集合点'});
  assert.equal((await f.snap()).match.announcement.text,'请回集合点');
  assert((await f.snap(f.other)).notices.some(n=>n.kind==='broadcast'&&n.text==='请回集合点'));
  const pub=await f.op('screen','POST',{enabled:true});checkPublic(await f.screen(pub.token),[help,'请回集合点',mouse.name,'lat']);
  await f.control('cancel');assert((await f.op('reports/'+id)).participants.some(p=>p.playerId===cat.id&&p.points===3));
});

test('参赛房主可裁决。手机 HTTP 与实时推送按队伍，配对电脑 HTTP 与实时推送可看全场及对手轨迹',async t=>{
  const f=await fixture(t),id=await f.start(),base='workspace/rooms/'+f.room.roomId;
  const ruling=(playerId,action,commandId=randomUUID())=>f.call(f.rp+'/ruling','POST',{matchId:id,commandId,playerId,action},f.host);
  const mine=(await f.snap()).match.myRole;
  if(mine!=='cat')await ruling(f.host.id,'to_cat');
  await f.locate(id);
  async function consoleGodView(){
    const mobile=await f.snap();
    for(const desktop of [await f.op(base),await f.mapWire()]){
      assert.equal(desktop.mapScope,'field');
      for(const p of f.members){
        const member=desktop.members.find(m=>m.id===p.id);
        assert.ok(member?.position,'配对电脑应显示本房间每位已有有效定位的成员');
        assert.equal(member.position.lng,f.config.venue.lng);
      }
    }
    assert.equal(mobile.godView,false);assert.equal(mobile.allPositions,undefined);
    return mobile;
  }
  const hiding=await consoleGodView(),mouse=hiding.roster.find(p=>p.role==='mouse');
  assert(mouse&&!hiding.visiblePositions.some(p=>p.id===mouse.id));
  const mobilePush=await f.wire(f.host);
  assert.deepEqual(mobilePush.visiblePositions.map(p=>p.id).sort(),hiding.visiblePositions.map(p=>p.id).sort());
  const opponent=await f.op(base+'/players/'+mouse.id+'?match='+id);
  assert.equal(opponent.itemVisible,false);assert.equal(opponent.item,null);
  assert(opponent.points.length>0);
  assert(opponent.points.every(p=>p.lng===f.config.venue.lng));
  await f.pair(f.player,403);
  await f.op(base+'/players/'+mouse.id+'?match='+id,'GET',undefined,f.player,401);
  const foreign=await f.call('/api/v2/rooms','POST',f.config,f.outsider);
  await f.op('workspace/rooms/'+foreign.roomId,'GET',undefined,f.desk,403);
  await f.op('workspace/rooms/'+foreign.roomId+'/players/'+mouse.id+'?match='+id,'GET',undefined,f.desk,403);
  const otherCat=hiding.roster.find(p=>p.role==='cat'&&p.id!==f.host.id)||mouse;
  if(otherCat.role!=='cat')await ruling(otherCat.id,'to_cat');
  await ruling(f.host.id,'to_mouse');
  await f.chase(id);
  const proof=await f.call(f.rp+'/token','POST',{},f.host);
  const catcher=f.members.find(p=>p.id===otherCat.id);
  await f.call(f.rp+'/capture','POST',{matchId:id,token:proof.token,commandId:randomUUID()},catcher);
  assert.equal((await consoleGodView()).match.myStatus,'captured');
  const detail=await f.op(base+'/players/'+catcher.id+'?match='+id);
  assert(detail.captures.length>0);
  const cmd=randomUUID();await ruling(f.host.id,'revive',cmd);await ruling(f.host.id,'revive',cmd);
  assert.equal((await consoleGodView()).match.myStatus,'active');
  const ledger=await f.op(base+'/events');
  const revived=ledger.filter(e=>e.kind==='ROLE_CHANGE'&&e.action==='revive');
  assert.equal(revived.length,1);assert.equal(revived[0].actorId,f.host.id);
  assert.equal(revived[0].member,f.config.nickname);
  const notice=await f.call(f.rp+'/broadcast','POST',{matchId:id,commandId:randomUUID(),preset:'safety_boundary'},f.host);
  assert.equal((await f.snap(f.other)).match.announcement.text,notice.notices.at(-1).text);
  const wrong=await f.call(f.rp+'/extend','POST',{matchId:randomUUID(),minutes:2,commandId:randomUUID()},f.host,400);
  assert.equal(wrong.error,'MATCH_CHANGED');
  await f.call(f.rp+'/become-referee','POST',{},f.host);
  assert.equal((await f.snap()).godView,true);
  assert.equal((await f.mapWire()).mapScope,'field');
  assert((await f.op(base+'/players/'+catcher.id+'?match='+id)).points.length>0);
});

test('微信运动按本场授权基线累计，重复同步、错误身份水印和过期密文得到处理',async t=>{
  const f=await fixture(t),id=await f.start(),steps=require('./organizer/steps'),crypto=require('node:crypto');
  const key=crypto.randomBytes(16),iv=crypto.randomBytes(16),start=f.service.now(),app='test-wx-steps';
  const make=count=>{
    const now=f.service.now(),cipher=crypto.createCipheriv('aes-128-cbc',key,iv);
    const data=JSON.stringify({watermark:{appid:app,timestamp:Math.floor(now/1000)},stepInfoList:[{timestamp:Math.floor(now/1000),step:count}]});
    return {iv:iv.toString('base64'),encryptedData:Buffer.concat([cipher.update(data),cipher.final()]).toString('base64')};
  };
  f.step(2000);const value=make(4510),read=(data,a=app,n=f.service.now())=>steps.decodeReading(data,key.toString('base64'),a,n);
  assert.throws(()=>read(value,'other'),/INVALID_STEP_READING/);assert.throws(()=>read(value,app,start+500000),/INVALID_STEP_READING/);
  const save=sample=>steps.record(f.service,f.room.roomId,f.player.id,id,sample);
  assert.equal((await save(read(value))).steps,0);f.step(2300);
  const update=read(make(4524));assert.equal((await save(update)).steps,14);assert.equal((await save(update)).steps,14);
  const d=await f.op('workspace/rooms/'+f.room.roomId+'/players/'+f.player.id+'?match='+id);
  assert.equal(d.steps.count,14);assert.equal(d.steps.source,'werun');assert(!JSON.stringify(d).includes('4524'));
});

test('idle lobby bots wake from organizer and player views, and native PostgreSQL hands the driver to one standby',async t=>{
  const f=await fixture(t);
  const roomId=f.room.roomId;
  const result=await f.service.addSimulatedPlayer(roomId,f.host.id,{commandId:randomUUID()});
  const key=roomId+':'+result.playerId;
  await f.simulations.poll();
  const initial=f.service.positions.get(key);
  assert.ok(initial);
  f.step(31000);
  await f.simulations.poll();
  assert.equal(f.service.positions.get(key).sampledAt,initial.sampledAt,'offline lobby stayed idle');
  await f.call(root+'workspace/rooms/'+roomId,'GET',undefined,f.desk);
  await f.simulations.poll();
  assert.ok(f.service.fresh(result.playerId,roomId),'host map woke the bot');
  f.step(31000);
  await f.simulations.poll();
  assert.equal(f.service.fresh(result.playerId,roomId),null);
  await f.snap(f.player);
  await f.simulations.poll();
  assert.ok(f.service.fresh(result.playerId,roomId),'player room view woke the bot');
  if(f.store.embedded)return;
  const {Service}=require('./service');
  const {startMotion}=require('./organizer/simulated-motion');
  const other=new Service(f.store,{now:f.service.now});
  const standby=startMotion(other,f.store);
  try{
    await standby.poll();
    assert.ok(!other.positions.has(key),'only the primary wrote simulated positions');
    f.step(31000);
    await f.simulations.poll();
    other.updates.emit('simulationAudience',roomId);
    for(let n=0;n<25&&!f.service.fresh(result.playerId,roomId);n++){
      await new Promise(resolve=>setTimeout(resolve,40));
      await f.simulations.poll();
    }
    assert.ok(f.service.fresh(result.playerId,roomId),'remote viewer woke the primary via PostgreSQL');
    await f.simulations.close();
    f.step(1700);
    await standby.poll();
    assert.ok(other.fresh(result.playerId,roomId),'standby took over after primary released its lock');
  }finally{await standby.close();}
});

test('a clean browser directly opens the two-room rehearsal with an isolated, renewable host cookie',async t=>{
  const listener=require('node:net').createServer();
  await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port=listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  const {createExercise}=require('./organizer/map-rehearsal.cjs');
  const ex=await createExercise({port,counts:[4,4],autoCapture:false});
  t.after(()=>ex.close());
  const origin=ex.origin, room=ex.rooms[0].id;
  const startUrl=origin+root+'rehearsal-session';
  const headers={'Content-Type':'application/json','X-Organizer-Request':'1',Origin:origin};
  const post=(h=headers,body={})=>fetch(startUrl,{method:'POST',headers:h,body:JSON.stringify(body)});
  assert.deepEqual(await (await fetch(origin+root+'entry')).json(),{rehearsal:true,directEntry:true});
  assert.equal((await fetch(origin+root+'workspace')).status,401);
  for(const bad of [{...headers,Origin:'https://example.test'},{...headers,Origin:''},{...headers,'X-Organizer-Request':'0'},{...headers,'Content-Type':'text/plain'}]){
    const response=await post(bad);
    assert.equal(response.status,403);assert.equal(response.headers.get('set-cookie'),null);
  }
  const wrongHost=await new Promise((resolve,reject)=>{
    const req=require('node:http').request(startUrl,{method:'POST',headers:{...headers,Host:'elsewhere.invalid'}},res=>{
      res.resume();resolve(res.statusCode);
    });req.on('error',reject);req.end('{}');
  });
  assert.equal(wrongHost,403);
  assert.equal((await post(headers,{room:ex.rooms[1].id,role:'operator'})).status,400);
  const paired=(await ex.call('/api/v2/rooms/'+room+'/organizer/pair','POST',{},ex.host)).data;
  const cookies=await Promise.all(Array.from({length:3},async()=>{
    const response=await post();
    assert.equal(response.status,200);
    const body=await response.json();
    assert.deepEqual(Object.keys(body).sort(),['expiresAt','role']);
    assert.equal(body.role,'host');
    assert.ok(body.expiresAt>Date.now()+7*3600000&&body.expiresAt<=Date.now()+8*3600000);
    const cookie=response.headers.get('set-cookie');
    assert.match(cookie,/^catmouse_desk=[\w-]{43}; HttpOnly; SameSite=Strict; Max-Age=\d+$/);
    return cookie.split(';')[0];
  }));
  assert.equal(new Set(cookies).size,3);
  const reused=await post({...headers,Cookie:cookies[0]});
  assert.equal(reused.status,200);assert.equal(reused.headers.get('set-cookie'),null);
  const refereePair=(await ex.call('/api/v2/rooms/'+room+'/organizer/pair','POST',{},ex.official)).data;
  const referee=await ex.call(root+'login','POST',{code:refereePair.code});
  const blocked=await post({...headers,Cookie:referee.cookie});
  assert.equal(blocked.status,403);assert.equal(blocked.headers.get('set-cookie'),null);
  assert.equal((await ex.call(root+'state','GET',undefined,null,referee.cookie)).data.role,'referee');
  for(const cookie of cookies){
    const state=(await ex.call(root+'workspace','GET',undefined,null,cookie)).data;
    assert.equal(state.paired,room);
    assert.deepEqual(state.rooms.map(r=>r.id).sort(),ex.rooms.map(r=>r.id).sort());
  }
  assert.equal((await ex.call(root+'login','POST',{code:paired.code})).data.role,'host');
  const ws=new WebSocket(origin.replace('http:','ws:')+root+'live?room='+room,{headers:{Cookie:cookies[0],Origin:origin}});
  try{
    const frame=await new Promise((resolve,reject)=>{
      const limit=setTimeout(()=>reject(Error('missing direct-entry ROOM frame')),6000);
      ws.once('error',e=>{clearTimeout(limit);reject(e);});
      ws.once('message',data=>{clearTimeout(limit);resolve(JSON.parse(data));});
    });
    assert.equal(frame.type,'ROOM');assert.equal(frame.room.id,room);
    const expired=new Promise((resolve,reject)=>{
      const limit=setTimeout(()=>reject(Error('expired WebSocket remained open')),6000);
      ws.once('close',code=>{clearTimeout(limit);resolve(code);});
    });
    await ex.ctx.store.query('UPDATE organizer_access SET expires_at=0 WHERE digest=$1',[require('./store').hash(cookies[0].split('=')[1])]);
    assert.equal(await expired,1008);
  }finally{ws.terminate();}
  assert.equal((await fetch(origin+root+'workspace',{headers:{Cookie:cookies[0]}})).status,401);
  const renewed=await post({...headers,Cookie:cookies[0]});
  assert.equal(renewed.status,200);assert.ok(renewed.headers.get('set-cookie'));
  await ex.ctx.store.query('UPDATE rooms SET owner_id=$2 WHERE id=$1',[room,ex.official.id]);
  try{
    const noOwner=await post();
    assert.equal(noOwner.status,403);assert.equal(noOwner.headers.get('set-cookie'),null);
  }finally{await ex.ctx.store.query('UPDATE rooms SET owner_id=$2 WHERE id=$1',[room,ex.host.id]);}
  const parentExpiry=Date.now()+60000;
  await ex.ctx.store.query('UPDATE sessions SET expires_at=$2 WHERE user_id=$1',[ex.host.id,parentExpiry]);
  assert.equal((await (await post()).json()).expiresAt,parentExpiry);
  await ex.ctx.store.deleteSession(ex.host.token);
  const revoked=await post();
  assert.equal(revoked.status,400);assert.equal(revoked.headers.get('set-cookie'),null);
  assert.equal((await fetch(origin+root+'workspace',{headers:{Cookie:cookies[1]}})).status,401);
  let status=revoked.status;
  for(let n=0;n<31&&status!==429;n++)status=(await post()).status;
  assert.equal(status,429);
});

test('ordinary server and legacy rehearsal omit direct entry',async()=>{
  const database=process.env.ORGANIZER_TEST_DATABASE_URL;
  const configurations=[
    {env:{NODE_ENV:database?'production':'development',DATABASE_URL:database,DATA_DIR:'memory://',ENABLE_LOCAL_TEST_IDENTITIES:'true'},
      rehearsal(){throw Error('production invoked rehearsal hook');},flag:false},
    {env:{NODE_ENV:'test',HOST:'127.0.0.1',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:'memory://'},rehearsal(){},flag:true}
  ];
  for(const {env,rehearsal,flag} of configurations){
    const ctx=await createServer({env,rehearsal});
    try{
      await new Promise((resolve,reject)=>ctx.server.once('error',reject).listen(0,'127.0.0.1',resolve));
      const origin='http://127.0.0.1:'+ctx.server.address().port;
      assert.deepEqual(await (await fetch(origin+root+'entry')).json(),{rehearsal:flag});
      const res=await fetch(origin+root+'rehearsal-session',{method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Request':'1',Origin:origin},body:'{}'});
      assert.equal(res.status,404);assert.equal(res.headers.get('set-cookie'),null);
      assert.equal((await fetch(origin+root+'workspace')).status,401);
    }finally{await ctx.close();}
  }
});

test('workspace exposes full host/referee match controls (start, extend, judge, pause, resume, preset-broadcast, cancel) with live WS updates', async t => {
  const f = await fixture(t, { offField:true,venue:{mapId:'seu-sipailou-v1',lat:32.0583889,lng:118.7960004,radiusM:270,confirmed:true} });
  const wp = root + 'workspace/rooms/' + f.room.roomId;
  const rp = '/api/v2/rooms/' + f.room.roomId;

  // Unauthenticated rejected
  await f.call(wp + '/start', 'POST', {}, {}, 401);

  // Ready with stale location (>30s) -> board.readyFresh drops to 0 until fresh locate()
  await f.locate();
  for (const p of f.members) await f.call(rp + '/ready', 'POST', { ready: true }, p);
  f.step(35000);
  const staleReady = await f.op('workspace/rooms/' + f.room.roomId);
  assert.equal(staleReady.board.readyFresh, 0);
  assert.equal(staleReady.board.hostMustReady, false);

  // Ready all non-referee players with fresh location and start via workspace /start
  await f.locate();
  for (const p of f.members) await f.call(rp + '/ready', 'POST', { ready: true }, p);
  const postLocate = await f.op('workspace/rooms/' + f.room.roomId);
  assert.equal(postLocate.board.readyFresh, f.members.length);
  const guard=async()=>{const s=await f.op('workspace/rooms/'+f.room.roomId);return {matchId:s.matchId,phase:s.board.phase,expectedSeq:s.seq,commandId:randomUUID()};};
  assert.equal((await f.call(wp+'/start','POST',{},f.desk,400)).error,'INVALID_COMMAND');
  const firstStart=await guard();
  const started=await f.call(wp+'/start','POST',firstStart,f.desk);
  assert.deepEqual(await f.call(wp+'/start','POST',firstStart,f.desk),started);
  assert.equal(started.phase, 'HIDING');
  const matchId = started.matchId;

  // Connect organizer workspace WebSocket
  const ws = new WebSocket(f.origin.replace(/^http/, 'ws') + root + 'live?room=' + f.room.roomId, {
    headers: { Cookie: f.desk.cookie, Origin: f.origin }
  });
  const frames = [];
  ws.on('message', raw => { try { const msg = JSON.parse(raw); if (msg.type === 'ROOM') frames.push(msg.room); } catch {} });
  const waitRoom = pred => new Promise((resolve, reject) => {
    const hit = frames.find(pred);
    if (hit) return resolve(hit);
    const limit = setTimeout(() => reject(Error('workspace WS update timeout')), 4000);
    const onMsg = raw => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'ROOM' && pred(msg.room)) { clearTimeout(limit); ws.off('message', onMsg); resolve(msg.room); }
      } catch {}
    };
    ws.on('message', onMsg);
  });
  t.after(() => ws.terminate());
  await once(ws, 'open');
  await waitRoom(r => r.matchId === matchId);

  // Advance into CHASING
  await f.chase(matchId);
  const beforeEndsAt = (await f.snap()).match.endsAt;

  // Extend +2, +5, and +10 minutes (with idempotent retry on +10)
  const ext2 = await f.call(wp + '/extend', 'POST', { matchId, minutes: 2, commandId: randomUUID() }, f.desk);
  assert.equal(ext2.match.endsAt, beforeEndsAt + 2 * 60000);
  const ext5 = await f.call(wp + '/extend', 'POST', { matchId, minutes: 5, commandId: randomUUID() }, f.desk);
  assert.equal(ext5.match.endsAt, beforeEndsAt + 7 * 60000);
  const ext10Cmd = randomUUID();
  const ext10 = await f.call(wp + '/extend', 'POST', { matchId, minutes: 10, commandId: ext10Cmd }, f.desk);
  assert.equal(ext10.match.endsAt, beforeEndsAt + 17 * 60000);
  const ext10Dup = await f.call(wp + '/extend', 'POST', { matchId, minutes: 10, commandId: ext10Cmd }, f.desk);
  assert.equal(ext10Dup.match.endsAt, beforeEndsAt + 17 * 60000);
  assert.equal(ext10.match.eventSeq,ext5.match.eventSeq+1);
  const extFinalCmd=randomUUID(),extra={matchId,minutes:10,commandId:extFinalCmd};
  const [finalA,finalB]=await Promise.all([f.call(wp+'/extend','POST',extra,f.desk),f.call(wp+'/extend','POST',extra,f.desk)]);
  assert.equal(finalA.match.endsAt,beforeEndsAt+27*60000);
  assert.equal(finalA.match.endsAt,finalB.match.endsAt);
  assert.equal(finalB.match.eventSeq,ext10.match.eventSeq+1);
  const overflow=await f.call(wp+'/extend','POST',{...extra,commandId:randomUUID()},f.desk,400);
  assert.equal(overflow.error,'EXTEND_LIMIT_REACHED');
  assert.equal((await f.snap()).match.endsAt,finalA.match.endsAt);

  // Manual judgment: to_cat, to_mouse, and revive after capture
  const currentSnap = await f.snap();
  const mouse = f.members.find(p => currentSnap.roster.some(r => r.id === p.id && r.role === 'mouse' && r.status === 'active'));
  const toCat = await f.call(wp + '/judge', 'POST', { matchId, playerId: mouse.id, action: 'to_cat', commandId: randomUUID() }, f.desk);
  assert.equal(toCat.roster.find(r => r.id === mouse.id).role, 'cat');
  const toMouse = await f.call(wp + '/judge', 'POST', { matchId, playerId: mouse.id, action: 'to_mouse', commandId: randomUUID() }, f.desk);
  assert.equal(toMouse.roster.find(r => r.id === mouse.id).role, 'mouse');

  // Capture a mouse, then revive via workspace /judge
  await f.capture(matchId);
  const capturedSnap = await f.snap();
  const caught = capturedSnap.roster.find(r => r.status === 'captured');
  assert.ok(caught);
  const revived = await f.call(wp + '/judge', 'POST', { matchId, playerId: caught.id, action: 'revive', commandId: randomUUID() }, f.desk);
  assert.equal(revived.roster.find(r => r.id === caught.id).status, 'active');
  assert.equal(revived.roster.find(r => r.id === caught.id).role, 'mouse');
  assert.equal(revived.match.captured, 0);

  // Pause via workspace /pause (even when UI sends reason: 'referee'), then resume via /resume
  const paused = await f.call(wp + '/pause', 'POST', { ...await guard(), reason: 'referee' }, f.desk);
  assert.equal(paused.phase, 'PAUSED');
  await waitRoom(r => r.board.phase === 'PAUSED');
  await f.locate(matchId);
  const resumed = await f.call(wp + '/resume', 'POST', await guard(), f.desk);
  assert.equal(resumed.phase, 'CHASING');

  // Preset broadcasts: gather, last_2min, safety_boundary, pause_hold
  for (const [preset, expectedText] of [
    ['gather', '裁判通知：请全体成员立即返回集合点'],
    ['last_2min', '距离本场结束还有 2 分钟'],
    ['safety_boundary', '裁判通知：请注意安全与活动边界，切勿越界'],
    ['pause_hold', '裁判通知：游戏已暂停，请原地等待']
  ]) {
    const b = await f.call(wp + '/preset-broadcast', 'POST', { matchId, preset, commandId: randomUUID() }, f.desk);
    assert.ok(b.notices.some(n => n.text === expectedText));
  }
  assert.equal((await f.snap()).match.phase, 'PAUSED');
  assert.equal((await f.snap()).match.pauseReason, 'referee');

  // Cancel via workspace /cancel
  const cancelStamp=await guard();
  const cancelled=await f.call(wp+'/cancel','POST',cancelStamp,f.desk);
  assert.equal(cancelled.phase, 'CANCELLED');
  await waitRoom(r => r.board.phase === 'CANCELLED');

  // Verify supplyZone is null when supply is disabled/ended, and populated when supply is enabled in CHASING
  assert.equal((await f.call(wp, 'GET', undefined, f.desk)).supplyZone, null);
  await f.call(rp + '/location', 'POST', { lat: f.config.venue.lat, lng: f.config.venue.lng, accuracy: 3, sampledAt: f.service.now(), sampleSeq: 9001, coordinateSystem: 'gcj02' }, f.host);
  let sVer = (await f.snap()).version;
  await f.call(rp + '/supply', 'PUT', { commandId: randomUUID(), expectedVersion: sVer, action: 'addHere', walkableConfirmed: true }, f.host);
  sVer = (await f.snap()).version;
  await f.call(rp + '/supply', 'PUT', { commandId: randomUUID(), expectedVersion: sVer, action: 'enable' }, f.host);
  await f.locate();
  for (const p of f.members) await f.call(rp + '/ready', 'POST', { ready: true }, p);
  const started2 = await f.call(wp + '/start', 'POST', await guard(), f.desk);
  assert.equal((await f.call(wp, 'GET', undefined, f.desk)).supplyZone, null);
  assert.deepEqual(await f.call(wp+'/cancel','POST',cancelStamp,f.desk),cancelled);
  assert.equal((await f.call(wp+'/cancel','POST',{...cancelStamp,commandId:randomUUID()},f.desk,400)).error,'MATCH_CHANGED');
  assert.equal((await f.snap()).match.id,started2.matchId);
  await f.chase(started2.matchId);
  const withSupply = await f.call(wp, 'GET', undefined, f.desk);
  assert.ok(withSupply.supplyZone);
  assert.equal(withSupply.supplyZone.radiusM, 50);
  assert.equal(withSupply.supplyZone.closesAt - withSupply.supplyZone.openedAt, 120000);
  assert.equal(typeof withSupply.supplyZone.lat, 'number');
  assert.equal(typeof withSupply.supplyZone.lng, 'number');
  const relocation={matchId:started2.matchId,dropId:withSupply.supplyZone.dropId,commandId:randomUUID()};
  const moved=await f.call(wp+'/supply/relocate','POST',relocation,f.desk);
  assert.equal(moved.available,false);
  assert.equal((await f.snap()).supplyZone,null);

  // Cancel started2 so room returns to pre-match lobby, then verify desk and workspace lobby-swap
  await f.call(wp + '/cancel', 'POST', await guard(), f.desk);
  await waitRoom(r => r.board.phase === 'CANCELLED');
  const deskLobby = await f.call(root + 'state', 'GET', undefined, f.desk);
  const lobbyMouse = deskLobby.roster.find(r => !r.isReferee && r.team === 'mouse');
  assert.ok(lobbyMouse);
  await f.call(root + 'lobby-swap', 'POST', { playerId: lobbyMouse.id, targetRole: 'cat', expectedVersion: deskLobby.version }, f.desk);
  const afterDeskSwap = await f.call(root + 'state', 'GET', undefined, f.desk);
  assert.equal(afterDeskSwap.roster.find(r => r.id === lobbyMouse.id).team, 'cat');
  const wpLobby = await f.call(wp, 'GET', undefined, f.desk);
  assert.equal(wpLobby.members.find(m => m.id === lobbyMouse.id).team, 'cat');
  await f.call(wp + '/lobby-swap', 'POST', { playerId: lobbyMouse.id, targetRole: 'mouse', expectedVersion: wpLobby.version }, f.desk);
  assert.equal((await f.call(wp, 'GET', undefined, f.desk)).members.find(m => m.id === lobbyMouse.id).team, 'mouse');
});
