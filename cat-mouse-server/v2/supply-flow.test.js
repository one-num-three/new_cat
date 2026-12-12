'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),WebSocket=require('ws');
const {createServer}=require('./server');

async function roomFixture(t,{disk=false,register=true,venue={mapId:'seu-sipailou-v1',lat:32.0583889,lng:118.7960004,radiusM:270,confirmed:true}}={}){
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
  const {roomId}=await call(host,'POST','/api/v2/rooms',{total:4,cats:2,mice:2,nickname:'host',venue,
    ...(venue.boundary?{venueFormat:'polygon-v1'}:{})});
  const url='/api/v2/rooms/'+roomId,req=(p,method,sub,body,status)=>call(p,method,url+sub,body,status);
  const read=p=>req(p,'GET',''),payload=(p,x=0,fields={})=>({lat:venue.lat+x/111195,lng:venue.lng,accuracy:5,coordinateSystem:'gcj02',sampledAt:now,sampleSeq:++sequence,...fields});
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
  function wire(p,accept=()=>true){
    return new Promise((resolve,reject)=>{
      const ws=new WebSocket(base.replace('http:','ws:')+'/api/v2/live?room='+roomId,{headers:{Authorization:'Bearer '+p.token}});
      const timer=setTimeout(()=>{ws.terminate();reject(Error('snapshot timeout'));},5000);
      ws.on('error',e=>{clearTimeout(timer);reject(e);});
      ws.on('message',bytes=>{const s=JSON.parse(bytes);if(s.type==='SNAPSHOT'&&accept(s.payload)){clearTimeout(timer);ws.close();resolve(s.payload);}});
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
  const unchanged=await f.read(host);
  assert.equal(unchanged.version,command.expectedVersion);
  assert.equal(unchanged.supplySetup.enabled,false);
  assert.equal(unchanged.supplySetup.siteCount,0);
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

test('old and manually confirmed courtyard sites cannot enable a new round or be publicly displayed',async t=>{
  const venue={mapId:'seu-jiulonghu-v1',lat:31.883731,lng:118.826225,radiusM:270,confirmed:true};
  const f=await roomFixture(t,{register:false,venue}),host=f.host;
  await f.ctx.store.tx(async db=>{
    const room=await f.ctx.store.room(f.roomId,db,true);
    room.state.supplyConfig={enabled:true,sites:[{id:randomUUID(),lat:venue.lat,lng:venue.lng}]};
    await f.ctx.store.save(db,room);
  });
  await f.loc(host);
  const stale=await f.read(host);assert.equal(stale.supplySetup.enabled,false);assert.equal(stale.supplySetup.siteCount,0);
  for(const action of ['enable','addHere']){
    const data={action,expectedVersion:stale.version,commandId:randomUUID(),...(action==='addHere'?{walkableConfirmed:true}:{})};
    assert.equal((await f.req(host,'PUT','/supply',data,400)).error,'SUPPLY_NO_WALKABLE_ROAD');
  }
  const started=await f.start();assert.equal(started.supply,undefined);assert.equal(started.supplyZone,null);
});
test('only owner can mark a published drop inaccessible; retries, two viewers, replacement and exhaustion agree',async t=>{
  const venue={mapId:'xuanwu-v4',lat:32.070383,lng:118.785959,radiusM:270,confirmed:true};
  const f=await roomFixture(t,{register:false,venue});
  await f.setup('enable');await f.start();await f.chase();
  const start=await f.read(f.host),drop=start.supplyZone;
  const post=(actor,body,status=200)=>f.req(actor,'POST','/supply/relocate',body,status);
  const command={matchId:f.id,dropId:drop.dropId,commandId:randomUUID()};
  assert.equal((await post(f.members[1],command,403)).error,'FORBIDDEN');
  assert.equal((await post(f.host,{...command,matchId:randomUUID()},400)).error,'MATCH_CHANGED');
  assert.equal((await post(f.host,{...command,lat:0},400)).error,'INVALID_COMMAND');
  const updated=f.wire(f.members[2],s=>s.supplyZone && s.supplyZone.dropId!==drop.dropId);
  const results=await Promise.all([post(f.host,command),post(f.host,command)]);
  assert.deepEqual(results[0],results[1]);assert.equal(results[0].available,true);
  const peer=await updated,host=await f.read(f.host);
  assert.deepEqual(peer.supplyZone,host.supplyZone);
  assert.match(peer.notices.at(-1).text,/重新投放/);
  assert.equal((await post(f.host,{...command,commandId:randomUUID()},400)).error,'SUPPLY_DROP_CHANGED');
  const withdrawn=new Set([drop.lat+'/'+drop.lng]);
  let zone=host.supplyZone;
  while(zone){
    const location=zone.lat+'/'+zone.lng;assert.ok(!withdrawn.has(location));withdrawn.add(location);
    assert.ok(withdrawn.size<=8);
    await post(f.host,{matchId:f.id,dropId:zone.dropId,commandId:randomUUID()});
    zone=(await f.read(f.members[1])).supplyZone;
  }
  assert.match((await f.read(f.host)).notices.at(-1).text,/停止投放/);
  f.step(120000);assert.equal((await f.read(f.host)).supplyZone,null);
});
test('Sipailou roadside auto supply needs no host fix, survives duplicate enables, resets on venue change, and awards a real road circle after ten seconds',async t=>{
  // Mapped public sidewalk beside Beijing East Road, in GCJ-02.
  const venue={mapId:'seu-sipailou-v1',lat:32.0583889,lng:118.7960004,radiusM:140,confirmed:true};
  const f=await roomFixture(t,{register:false,venue}),{host,members}=f;
  const fresh=await f.read(host);
  assert.equal(f.ctx.service.positions.size,0);
  assert.equal(fresh.supplySetup.siteCount,0);
  const enable={action:'enable',commandId:randomUUID(),expectedVersion:fresh.version};
  assert.equal((await f.req(members[1],'PUT','/supply',enable,403)).error,'FORBIDDEN');
  const attempts=await Promise.all([f.req(host,'PUT','/supply',enable),f.req(host,'PUT','/supply',enable)]);
  assert.deepEqual(attempts[1],attempts[0]);
  const initial=await f.read(host),peer=await f.wire(members[1]);
  assert.equal(initial.version,fresh.version+1);
  assert.equal(initial.supplySetup.enabled,true);
  assert.ok(initial.supplySetup.siteCount>0);
  assert.equal(peer.supplySetup.enabled,true);
  assert.equal(peer.supplySetup.sites,undefined);
  assert.equal(f.ctx.service.positions.size,0);

  await f.req(host,'PUT','/venue',{expectedVersion:initial.version,commandId:randomUUID(),
    venue:{...venue,radiusM:120},mapRevision:initial.mapRevision});
  const changed=await f.read(host);
  assert.equal(changed.supplySetup.enabled,false);
  assert.equal(changed.supplySetup.siteCount,0);
  await f.setup('enable');
  const generated=(await f.ctx.store.room(f.roomId)).state.supplyConfig.sites;
  assert.ok(generated.length>0);
  await f.start();await f.chase();
  // The test driver reads the persisted draw to place a phone at the actual chosen site.
  // All location samples, state changes and claims still go through authenticated HTTP.
  const selected=(await f.ctx.store.room(f.roomId)).state.match.supply.zone;
  const site=generated.find(s=>s.id===selected.siteId);
  assert.ok(site);assert.equal(selected.lat,site.lat);assert.equal(selected.lng,site.lng);
  const runner=members[1];
  async function sample(elapsed){
    f.step(elapsed);
    for(const p of members){
      const fix=p===runner?{lat:site.lat,lng:site.lng}:{};
      assert.equal((await f.loc(p,0,fix)).accepted,true);
    }
    return (await f.read(runner)).supply;
  }
  const arrival=await sample(16000);
  assert.equal(arrival.zone.radiusM,50);
  assert.equal(arrival.zone.lat,site.lat);assert.equal(arrival.zone.lng,site.lng);
  assert.equal(arrival.confirmedMs,0);assert.equal(arrival.held,false);
  await sample(4000);await sample(4000);
  const early=await sample(1999);
  assert.equal(early.confirmedMs,9999);assert.equal(early.held,false);
  const earned=await sample(1);
  assert.equal(earned.held,true);
  const use={commandId:randomUUID(),matchId:f.id,chargeWindow:earned.chargeWindow,level:1};
  const used=await f.req(runner,'POST','/items/use',use);
  assert.equal(used.kind,earned.kind);assert.equal(used.points,4);
  assert.deepEqual(await f.req(runner,'POST','/items/use',use),used);
});

test('native map drops a pending road selection if the host changes the venue', {timeout:30000}, async t=>{
  // z14/13720/6690 in Shanghai. The fixture contains one footway from (1800,2048) to
  // (2296,2048) in tile coordinates, passing through the original field center.
  const tile=Buffer.from('Gk4KDnRyYW5zcG9ydGF0aW9uEhMSBAAAAQEYAiIJCZAcgCAK4AcAGgVjbGFzcxoIc3ViY2xhc3MiBgoEcGF0aCIJCgdmb290d2F5KIAgeAI=','base64');
  function square(lat,lng){
    return {mapId:'native-gcj02-v1',lat,lng,confirmed:true,boundary:[
      {lat:lat-.0014,lng:lng-.0016},{lat:lat-.0014,lng:lng+.0016},
      {lat:lat+.0014,lng:lng+.0016},{lat:lat+.0014,lng:lng-.0016}
    ]};
  }
  const original=square(31.30479948,121.48035270),replacement=square(31.317,121.495);
  const f=await roomFixture(t,{register:false,venue:original}),host=f.host;
  const before=await f.read(host);
  let signalRead,releaseRead,timeout;
  const reading=new Promise(resolve=>{signalRead=resolve;});
  const gate=new Promise(resolve=>{releaseRead=resolve;});
  const tooSlow=new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('venue edit or road reader stalled')),8000);});
  f.ctx.service.getMapTile=async ({x,y,z})=>{
    signalRead();
    await gate;
    return z==='14'&&x==='13720'&&y==='6690'?tile:Buffer.alloc(0);
  };
  const pending=f.req(host,'PUT','/supply',{action:'enable',commandId:randomUUID(),expectedVersion:before.version},400);
  const change=(snapshot,venue)=>f.req(host,'PUT','/venue',{
    commandId:randomUUID(),expectedVersion:snapshot.version,mapRevision:snapshot.mapRevision,venue
  });
  try{
    await Promise.race([reading,tooSlow,pending.then(()=>{throw Error('enable completed before fetching roads');})]);
    await Promise.race([change(before,replacement),tooSlow]);
  }finally{
    clearTimeout(timeout);
    releaseRead();
  }
  assert.equal((await pending).error,'VERSION_CONFLICT');
  const latest=await f.read(host);
  assert.equal(latest.version,before.version+1);
  assert.deepEqual(latest.venue.boundary,replacement.boundary);
  assert.equal(latest.supplySetup.enabled,false);
  assert.equal(latest.supplySetup.siteCount,0);

  // Re-open the original field. An isolated footway without public-road evidence cannot supply it.
  await change(latest,original);
  const back=await f.read(host);
  assert.equal((await f.req(host,'PUT','/supply',{action:'enable',commandId:randomUUID(),expectedVersion:back.version},400)).error,'SUPPLY_NO_WALKABLE_ROAD');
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
  assert.equal(started.match.settings.supplyRules,'supply-v1');assert.equal(started.supply.zone,null);assert.equal(started.supplyZone,null);
  assert.equal((await f.req(host,'PUT','/supply',{expectedVersion:started.version,commandId:randomUUID(),action:'disable'},400)).error,'IN_PROGRESS');
  assert.equal((await f.req(mouse,'POST','/items/use',use(1),400)).error,'SUPPLY_UNAVAILABLE');
  const at=new Map([[otherCat.id,80]]);await f.chase(at);
  assert.equal((await f.read(mouse)).supply.zone.radiusM,50);assert.equal((await f.read(otherCat)).supply.zone,null);
  const publicZone=(await f.read(mouse)).supplyZone;
  assert.equal(publicZone.radiusM,50);
  assert.deepEqual(Object.keys(publicZone).sort(),['closesAt','dropId','lat','lng','openedAt','radiusM']);
  assert.deepEqual((await f.read(otherCat)).supplyZone,publicZone);
  await f.req(outsider,'GET','',undefined,403);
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
  assert.deepEqual(a.supplyZone,publicZone);assert.deepEqual(b.supplyZone,publicZone);
  assert.equal(a.supply.zone,null);assert.equal(a.supply.points,6);assert.equal(b.supply.held,true);
  assert.equal(a.visiblePositions.some(p=>p.id===mouse.id),false);
  assert.equal(a.visiblePositions.some(p=>p.id===cat.id),true);
  assert.equal(b.visiblePositions.some(p=>p.id===cat.id),false);
  assert.equal(b.visiblePositions.some(p=>p.id===mouse.id),true);
  assert.equal(a.events.some(e=>JSON.stringify(e).includes('cloak')),false);
  const qr=await f.req(mouse,'POST','/token',{});const c=await f.req(cat,'POST','/capture',{commandId:randomUUID(),matchId:f.id,token:qr.token});
  assert.equal(c.accepted,true);const out=await f.read(mouse);assert.equal(out.match.myStatus,'captured');assert.equal(out.supply,null);
  assert.deepEqual(out.supplyZone,publicZone);
  const room=await f.ctx.store.room(f.roomId);
  for(const spectate of [false,true]){
    room.state.match.capturedSpectate=spectate;
    const v=f.ctx.service.view(room,mouse.id);
    assert.deepEqual(v.supplyZone,publicZone);assert.equal(v.supply,null);
  }
  room.state.refereeId=host.id;room.state.hostMode='referee';
  const ref=f.ctx.service.view(room,host.id);
  assert.equal(ref.isReferee,true);assert.deepEqual(ref.supplyZone,publicZone);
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
  f.step(4000);await f.live();const bad=await f.loc(members[1],0,{accuracy:150.01});assert.equal(bad.accepted,false);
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
  const newcomer=await f.read(outsider);
  assert.equal(newcomer.supply,undefined);
  assert.ok(newcomer.supplyZone);assert.deepEqual(newcomer.supplyZone,(await f.read(host)).supplyZone);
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
  f.step(31000);const stale=await f.read(outsider);
  assert.equal(stale.match.phase,'CHASING');assert.equal(stale.match.myStatus,'active');
  assert.equal(stale.supply.zone,null);assert.equal(stale.supply.held,false);
});
