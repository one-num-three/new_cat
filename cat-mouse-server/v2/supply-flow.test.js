'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),WebSocket=require('ws');
const {createServer}=require('./server');

async function roomFixture(t,{disk=false,register=true}={}){
  let now=Date.now(),sequence=0,ctx,base;
  const tmpRoot=fs.realpathSync(os.tmpdir());
  const databaseUrl=process.env.SUPPLY_TEST_DATABASE_URL;
  if(databaseUrl){
    const url=new URL(databaseUrl);
    if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||!/^\/[a-z0-9_]+_supplytest$/.test(url.pathname))throw Error('Use a dedicated local *_supplytest database');
  }
  const dataDir=disk&&!databaseUrl?fs.mkdtempSync(path.join(tmpRoot,'supply-round-')):'memory://';
  async function boot(){
    ctx=await createServer({env:{NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:dataDir,DATABASE_URL:databaseUrl},now:()=>now});
    await new Promise((resolve,reject)=>ctx.server.once('error',reject).listen(0,'127.0.0.1',resolve));
    base='http://127.0.0.1:'+ctx.server.address().port;
  }
  t.after(async()=>{if(ctx)await ctx.close();if(disk&&!databaseUrl&&path.dirname(dataDir)===tmpRoot&&path.basename(dataDir).startsWith('supply-round-'))fs.rmSync(dataDir,{recursive:true,force:true});});
  await boot();
  async function call(p,method,endpoint,body,status=200){
    const r=await fetch(base+endpoint,{method,headers:{'Content-Type':'application/json',...(p?{Authorization:'Bearer '+p.token}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    const json=await r.json();assert.ok([].concat(status).includes(r.status),method+' '+endpoint+' '+r.status+' '+JSON.stringify(json));return json;
  }
  const sessions=await Promise.all(Array.from({length:5},()=>call(null,'POST','/api/v2/session/test',{})));
  const members=sessions.slice(0,4),host=members[0],outsider=sessions[4];
  const {roomId}=await call(host,'POST','/api/v2/rooms',{total:4,cats:2,mice:2,nickname:'host',venue:{lat:32,lng:118,radiusM:400,confirmed:true}});
  const url='/api/v2/rooms/'+roomId,req=(p,method,sub,body,status)=>call(p,method,url+sub,body,status);
  const read=p=>req(p,'GET',''),payload=(p,x=0,fields={})=>({lat:32+x/111195,lng:118,accuracy:5,coordinateSystem:'gcj02',sampledAt:now,sampleSeq:++sequence,...fields});
  let mid;
  const loc=(p,x=0,fields={})=>req(p,'POST','/location',payload(p,x,{...(mid?{matchId:mid}:{}),...fields}));
  const live=async(xByPlayer=new Map())=>{for(const p of members)await loc(p,xByPlayer.get(p.id)||0);};
  const setup=async(action,extra={})=>req(host,'PUT','/supply',{action,expectedVersion:(await read(host)).version,commandId:randomUUID(),...extra});
  for(const p of members.slice(1))await req(p,'POST','/join',{nickname:'member'});
  if(register){await loc(host);await setup('addHere',{walkableConfirmed:true});await setup('enable');}
  async function start(){
    for(const p of members){await loc(p);await req(p,'POST','/ready',{ready:true});}
    const r=await req(host,'POST','/start',{});mid=r.match.id;return r;
  }
  async function chase(byPlayer){for(let i=0;i<3;i++){now+=20000;await live(byPlayer);}assert.equal((await read(host)).match.phase,'CHASING');}
  function wire(p){
    return new Promise((resolve,reject)=>{
      const ws=new WebSocket(base.replace('http:','ws:')+'/api/v2/live?room='+roomId,{headers:{Authorization:'Bearer '+p.token}});
      const timer=setTimeout(()=>{ws.terminate();reject(Error('snapshot timeout'));},5000);
      ws.on('error',e=>{clearTimeout(timer);reject(e);});
      ws.on('message',bytes=>{const s=JSON.parse(bytes);if(s.type==='SNAPSHOT'){clearTimeout(timer);ws.close();resolve(s.payload);}});
    });
  }
  return {host,outsider,members,roomId,req,read,loc,payload,live,start,chase,setup,wire,
    get ctx(){return ctx;},get id(){return mid;},get now(){return now;},step:ms=>{now+=ms;},
    async reboot(){
      await ctx.close();ctx=null;
      const script=`const {createServer}=require('./v2/server');(async()=>{
        const app=await createServer();
        try{
          const room=await app.store.room(process.env.FIXTURE_ROOM),m=room.state.match;
          console.log(JSON.stringify({phase:m.phase,reason:m.pauseReason,points:m.supply.wallets[process.env.FIXTURE_ACTOR].points,samples:app.service.positions.size}));
        }finally{await app.close();}
      })().catch(()=>{process.exitCode=1;});`;
      const env={...process.env,NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:dataDir,HOST:'127.0.0.1',
        DATABASE_URL:databaseUrl||'',FIXTURE_ROOM:roomId,FIXTURE_ACTOR:host.id};
      const child=require('node:child_process').spawnSync(process.execPath,['-e',script],{cwd:path.resolve(__dirname,'..'),env,windowsHide:true,encoding:'utf8',timeout:20000});
      assert.equal(child.status,0,child.stderr);const restored=JSON.parse(child.stdout);
      await boot();return restored;
    },newRound:()=>{mid=undefined;}};
}

test('room credentials, roster, site consent, scoped receipts and venue revisions guard field setup',async t=>{
  const f=await roomFixture(t,{register:false}),{host,members,outsider}=f;
  const command={action:'enable',expectedVersion:(await f.read(host)).version,commandId:randomUUID()};
  for(const [p,status,reason] of [[null,401,'UNAUTHENTICATED'],[outsider,403,'NOT_MEMBER'],[members[1],403,'FORBIDDEN']])
    assert.equal((await f.req(p,'PUT','/supply',command,status)).error,reason);
  assert.equal((await f.req(host,'PUT','/supply',command,400)).error,'SUPPLY_SITE_REQUIRED');
  const add={...command,action:'addHere',walkableConfirmed:true};
  assert.equal((await f.req(host,'PUT','/supply',{...add,lat:32,lng:118},400)).error,'INVALID_COMMAND');
  assert.equal((await f.req(host,'PUT','/supply',add,400)).error,'SITE_FIX_REQUIRED');
  await f.loc(host);
  const a=await Promise.all([f.req(host,'PUT','/supply',add),f.req(host,'PUT','/supply',add)]);assert.deepEqual(a[0],a[1]);
  assert.equal((await f.req(host,'PUT','/supply',command,400)).error,'COMMAND_CONFLICT');
  assert.equal((await f.req(host,'PUT','/supply',{...command,commandId:randomUUID()},400)).error,'VERSION_CONFLICT');
  await f.setup('enable');assert.equal((await f.read(members[1])).supplySetup.sites,undefined);
  const s=await f.read(host);assert.equal(s.supplySetup.sites.length,1);
  await f.req(host,'PUT','/venue',{expectedVersion:s.version,commandId:randomUUID(),venue:{...s.venue,radiusM:300},mapRevision:s.mapRevision});
  assert.equal((await f.read(host)).supplySetup.enabled,false);
  assert.equal((await f.read(host)).supplySetup.siteCount,0);
  const disabled=await f.start();assert.equal(disabled.supply,undefined);
});

test('room switch persists surveyed sites, synchronizes both sides, and disables items for the entire next round',async t=>{
  const f=await roomFixture(t),{host,members}=f;
  await f.req(host,'POST','/ready',{ready:true});
  const before=(await f.read(host)).supplySetup.sites;
  await f.setup('disable');
  const snapshots=await Promise.all(members.map(p=>f.wire(p)));
  for(const s of snapshots){
    assert.equal(s.supplySetup.enabled,false);assert.equal(s.supplySetup.siteCount,1);
    assert.ok(s.roster.every(p=>!p.ready));
    if(!s.owner)assert.equal(s.supplySetup.sites,undefined);
  }
  assert.deepEqual((await f.read(host)).supplySetup.sites,before);
  await f.setup('enable');assert.equal((await f.wire(members[1])).supplySetup.enabled,true);
  await f.setup('disable');const start=await f.start();assert.equal(start.supply,undefined);
  await f.chase();for(const dt of [4000,4000,2000]){f.step(dt);await f.live();}
  for(const p of members)assert.equal((await f.read(p)).supply,undefined);
  const use={matchId:f.id,chargeWindow:0,level:1,commandId:randomUUID()};
  assert.equal((await f.req(host,'POST','/items/use',use,400)).error,'SUPPLY_UNAVAILABLE');
});

test('four authenticated clients earn independently, privately consume tiers and still confirm a QR capture',async t=>{
  const f=await roomFixture(t),{host,members,outsider}=f,started=await f.start();
  const actors=role=>started.roster.filter(p=>p.role===role).map(p=>members.find(m=>m.id===p.id));
  const [cat,otherCat]=actors('cat'),[mouse,otherMouse]=actors('mouse');
  const use=(level,extra={})=>({commandId:randomUUID(),matchId:f.id,chargeWindow:0,level,...extra});
  assert.equal(started.match.settings.supplyRules,'supply-v1');assert.equal(started.supply.zone,null);
  assert.equal((await f.req(host,'PUT','/supply',{expectedVersion:started.version,commandId:randomUUID(),action:'disable'},400)).error,'IN_PROGRESS');
  assert.equal((await f.req(mouse,'POST','/items/use',use(1),400)).error,'SUPPLY_UNAVAILABLE');
  const at=new Map([[otherCat.id,80]]);await f.chase(at);
  assert.equal((await f.read(mouse)).supply.zone.radiusM,50);assert.equal((await f.read(otherCat)).supply.zone,null);
  assert.equal((await f.read(host)).supplySetup.sites,undefined);
  for(const [p,status] of [[null,401],[outsider,403]])await f.req(p,'POST','/items/use',use(1),status);
  assert.equal((await f.req(mouse,'POST','/items/use',use(1,{matchId:randomUUID()}),400)).error,'MATCH_CHANGED');
  assert.equal((await f.req(mouse,'POST','/items/use',use(1,{actorId:cat.id,kind:'quiet'}),400)).error,'INVALID_COMMAND');
  assert.equal((await f.req(mouse,'POST','/items/use',use(0),400)).error,'INVALID_COMMAND');
  assert.equal((await f.req(mouse,'POST','/items/use',use(1),400)).error,'SUPPLY_EMPTY');
  for(const dt of [4000,4000,1999]){f.step(dt);await f.live(at);}
  assert.equal((await f.read(mouse)).supply.confirmedMs,9999);
  // Snapshot/heartbeat cannot complete the final millisecond.
  f.step(1);f.ctx.service.touch(mouse.id);assert.equal((await f.read(mouse)).supply.held,false);
  const last=f.payload(mouse,0,{matchId:f.id});
  const arrive=await Promise.all([f.req(mouse,'POST','/location',last,[200,400]),f.req(mouse,'POST','/location',last,[200,400])]);
  assert.equal(arrive.filter(r=>r.accepted).length,1);assert.equal(arrive.filter(r=>r.error==='STALE_LOCATION').length,1);
  await f.loc(cat);await f.loc(otherMouse);
  const count=async()=>Number((await f.ctx.store.query('SELECT count(*) AS n FROM supply_awards WHERE match_id=$1',[f.id])).rows[0].n);
  assert.equal(await count(),3);assert.equal((await f.read(otherCat)).supply.held,false);
  assert.equal((await f.read(mouse)).supply.held,true);
  assert.equal((await f.req(mouse,'POST','/items/use',use(1,{chargeWindow:1}),400)).error,'SUPPLY_CHANGED');
  const spend=use(3);const [first,retry]=await Promise.all([f.req(mouse,'POST','/items/use',spend),f.req(mouse,'POST','/items/use',spend)]);
  assert.deepEqual(first,retry);assert.equal(first.points,2);assert.equal(first.kind,'cloak');
  assert.equal((await f.req(mouse,'POST','/items/use',{...spend,level:1},400)).error,'COMMAND_CONFLICT');
  assert.equal((await f.req(mouse,'POST','/items/use',use(1),400)).error,'SUPPLY_EMPTY');
  assert.equal((await f.req(cat,'POST','/items/use',use(1))).kind,'quiet');
  const [a,b]=await Promise.all([f.wire(otherCat),f.wire(otherMouse)]);
  assert.equal(a.supply.zone,null);assert.equal(a.supply.points,6);assert.equal(b.supply.held,true);
  assert.equal(a.visiblePositions.some(p=>p.id===mouse.id),false);
  assert.equal(a.visiblePositions.some(p=>p.id===cat.id),true);
  assert.equal(b.visiblePositions.some(p=>p.id===cat.id),false);
  assert.equal(b.visiblePositions.some(p=>p.id===mouse.id),true);
  assert.equal(a.events.some(e=>JSON.stringify(e).includes('cloak')),false);
  const qr=await f.req(mouse,'POST','/token',{});const c=await f.req(cat,'POST','/capture',{commandId:randomUUID(),matchId:f.id,token:qr.token});
  assert.equal(c.accepted,true);const out=await f.read(mouse);assert.equal(out.match.myStatus,'captured');assert.equal(out.supply,undefined);
  assert.equal((await f.req(mouse,'POST','/items/use',use(1),403)).error,'FORBIDDEN');assert.equal(await count(),3);
});

test('rollback, disk restart, paused time, deadline and replay isolate durable and provisional state',async t=>{
  const f=await roomFixture(t,{disk:true}),{host,members}=f;await f.start();await f.chase();
  for(const dt of [4000,4000]){f.step(dt);await f.live();}
  f.step(2000);
  const save=f.ctx.store.save;
  f.ctx.store.save=async()=>{throw Error('TEST_WRITE_FAILED');};
  await assert.rejects(f.ctx.service.location(f.roomId,host.id,f.payload(host,0,{matchId:f.id})),/TEST_WRITE_FAILED/);
  f.ctx.store.save=save;
  const awards=async id=>Number((await f.ctx.store.query('SELECT count(*) AS n FROM supply_awards WHERE match_id=$1',[id])).rows[0].n);
  assert.equal(await awards(f.id),0);assert.equal((await f.read(host)).supply.confirmedMs,8000);
  await f.loc(host);
  const spent={level:2,chargeWindow:0,matchId:f.id,commandId:randomUUID()},used=await f.req(host,'POST','/items/use',spent);
  assert.equal(used.points,3);
  assert.deepEqual(await f.reboot(),{phase:'PAUSED',reason:'server_restart',points:3,samples:0});f.step(45000);
  assert.equal((await f.read(host)).match.pauseReason,'server_restart');assert.equal((await f.read(host)).supply,undefined);
  await f.live();await f.req(host,'POST','/resume',{});await f.live();
  assert.equal((await f.read(members[1])).supply.confirmedMs,0);
  assert.equal((await f.read(host)).supply.effectMs>0,true);assert.deepEqual(await f.req(host,'POST','/items/use',spent),used);
  assert.equal(await awards(f.id),1);
  f.step(4000);await f.live();const bad=await f.loc(members[1],0,{accuracy:60});assert.equal(bad.accepted,false);
  assert.equal((await f.read(members[1])).supply.zone,null);
  f.step(1);await f.loc(members[1]);assert.equal((await f.read(members[1])).supply.confirmedMs,0);
  f.step(2000);await f.live();
  await f.req(host,'POST','/pause',{reason:'host'});f.step(6000);
  await f.live();await f.req(host,'POST','/resume',{});await f.live();
  assert.equal((await f.read(members[1])).supply.confirmedMs,0);
  const id=f.id;f.step((await f.read(host)).match.remainingMs);
  const late=await f.loc(members[1]);assert.equal(late.accepted,false);
  assert.equal((await f.req(host,'POST','/items/use',{...spent,commandId:randomUUID()},400)).error,'SUPPLY_UNAVAILABLE');
  assert.equal((await f.read(host)).match.outcome,'mouse_win');assert.equal(await awards(id),1);
  f.newRound();const next=await f.start();assert.notEqual(next.match.id,id);assert.equal(next.supply.points,6);
  assert.equal(next.supply.held,false);assert.equal(await awards(next.match.id),0);assert.equal(await awards(id),1);
  assert.equal((await f.req(host,'POST','/items/use',spent,400)).error,'MATCH_CHANGED');
});

test('reinforcement, lost GPS and delayed use commands cannot transfer or consume a later award',async t=>{
  const f=await roomFixture(t),{host,outsider}=f;await f.start();await f.chase();
  await f.req(outsider,'POST','/join',{nickname:'补入'});
  assert.equal((await f.read(outsider)).supply,undefined);
  await f.loc(outsider);let personal=(await f.read(outsider)).supply;
  assert.equal(personal.points,6);assert.equal(personal.held,false);assert.equal(personal.confirmedMs,0);
  for(const dt of [4000,4000,2000]){
    f.step(dt);await f.live();await f.loc(outsider);
  }
  assert.equal((await f.read(outsider)).supply.held,true);
  const first={matchId:f.id,commandId:randomUUID(),level:1,chargeWindow:0};
  await f.req(outsider,'POST','/items/use',first);
  const beat=async dt=>{f.step(dt);await f.live();await f.loc(outsider);};
  for(const dt of [20000,20000,20000,20000,20000,10000,4000,4000,2000])await beat(dt);
  personal=(await f.read(outsider)).supply;assert.equal(personal.chargeWindow,1);assert.equal(personal.points,4);
  // An original ACK may be replayed, but a new stale command cannot spend the next charge.
  await f.req(outsider,'POST','/items/use',first);
  assert.equal((await f.req(outsider,'POST','/items/use',{...first,commandId:randomUUID()},400)).error,'SUPPLY_CHANGED');
  assert.equal((await f.read(outsider)).supply.held,true);
  const second={...first,commandId:randomUUID(),chargeWindow:1,level:3};
  const acknowledged=await f.req(outsider,'POST','/items/use',second);assert.equal(acknowledged.points,0);
  await f.req(outsider,'POST','/join',{nickname:'补入'});assert.equal((await f.read(outsider)).supply.points,0);
  assert.equal((await f.read(host)).supply.points,6);
  f.step(31000);assert.equal((await f.read(outsider)).match.pauseReason,'lost_position');
  assert.equal((await f.read(outsider)).supply,undefined);
});
