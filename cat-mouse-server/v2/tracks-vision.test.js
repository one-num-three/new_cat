const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {Store}=require('./store'),{Service}=require('./service'),tracks=require('./tracks');
const {fixtureOrRuntimePath}=require('./historical-fixtures.cjs');
const root=path.resolve(__dirname,'../..'),plain=x=>JSON.parse(JSON.stringify(x)),read=f=>fs.readFileSync(fixtureOrRuntimePath(f),'utf8');
const origin={lat:32.0719,lng:118.7933},point=x=>({lat:origin.lat,lng:origin.lng+x/(111320*Math.cos(origin.lat*Math.PI/180))});
async function fixture(){
 const temp=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(temp,'catmouse-tracks-'));const store=new Store({dataDir:dir});await store.init();let now=Date.now(),seq=0;
 const service=new Service(store,{localTest:true,now:()=>now}),ids=Array.from({length:4},()=>crypto.randomUUID()),host=ids[0];
 const r=await service.create(host,{total:4,cats:1,mice:3,nickname:'房主',venue:{...origin,radiusM:500,confirmed:true}}),id=r.roomId;
 for(const p of ids.slice(1))await service.join(id,p,p.slice(0,4));
 const sample=x=>({...point(x),accuracy:5,sampleSeq:++seq,sampledAt:now,coordinateSystem:'gcj02'}),loc=(p,x=0,extra={})=>service.location(id,p,{...sample(x),...extra});
 const prepare=async()=>{for(const p of ids){await loc(p);await service.ready(id,p,true);}};
 await prepare();
 return {store,service,ids,host,id,loc,sample,prepare,now:()=>now,advance:ms=>now+=ms,close:async()=>{await store.close();const resolved=fs.realpathSync(dir);assert.ok(resolved.startsWith(temp+path.sep));fs.rmSync(resolved,{recursive:true,force:true});}};
}
async function chase(h,legacyShare){
 const started=await h.service.start(h.id,h.host),room=await h.store.room(h.id),m=room.state.match;
 if(legacyShare!==undefined){
  const {RULES}=require('./rules');
  room.state.rules={...room.state.baseRules,hidingMs:RULES.hidingMs};
  delete m.rulesVersion; delete m.vision;
  m.endsAt=h.now()+RULES.hidingMs;
  room.state.settings=m.settings={mouseTeamVision:legacyShare};
  await h.store.save(h.store.db,room);
 }else{
  h.advance(30000);
  for(const id of h.ids)await h.loc(id);
 }
 const cat=m.participants.find(p=>p.role==='cat').id,mice=m.participants.filter(p=>p.role==='mouse').map(p=>p.id);
 h.advance(30000);await h.loc(cat,40);for(let i=0;i<mice.length;i++)await h.loc(mice[i],[0,300,400][i]);
 return {started,cat,mice,matchId:m.id};
}

test('terminal track scopes stay with the archived owner across transfer, reload and legacy rooms',async()=>{
 const h=await fixture();
 try{
  const {service:s,id,host,ids,store}=h;
  const active=await s.start(id,host);
  assert.equal(active.match.canExportAll,undefined);
  await s.cancel(id,host);
  const result=(await s.read(id,host)).match;
  assert.equal(result.canExportAll,true);
  assert.equal(result.canExportSelf,true);
  assert.equal(result.endedAt,h.now());
  assert.equal(result.trackManagers,undefined);
  await s.leave(id,host);
  const successor=ids[1],after=await s.read(id,successor);
  assert.equal(after.owner,true);
  assert.equal(after.match.canExportAll,false);
  assert.equal(after.match.canExportSelf,true);
  await assert.rejects(s.exportTracks(result.id,successor,'all'),/FORBIDDEN/);
  assert.equal((await s.exportTracks(result.id,host,'all')).players.length,4);
  const old=await store.room(id);
  delete old.state.match.trackManagers;
  await store.save(store,old);
  const restarted=new Service(store,{localTest:true,now:h.now});
  const restored=await restarted.read(id,successor);
  assert.equal(restored.match.canExportAll,false);
  assert.equal(restored.match.canExportSelf,true);
  assert.equal((await store.room(id)).state.match.trackManagers.ownerId,host);
 }finally{await h.close();}
});

test('settings are host-only, typed, versioned and atomic, retrying once does not clear a later ready state',async()=>{
 const h=await fixture();try{const {service:s,id,host,ids,store}=h;const before=await s.read(id,host),body={commandId:crypto.randomUUID(),expectedVersion:before.version,mouseTeamVision:false};
  await assert.rejects(s.setSettings(id,ids[1],body),/FORBIDDEN/);await assert.rejects(s.setSettings(id,host,{...body,owner:true}),/INVALID_CONFIG/);await assert.rejects(s.setSettings(id,host,{...body,mouseTeamVision:'true'}),/INVALID_CONFIG/);
  await assert.rejects(s.setSettings(id,host,{...body,mouseTeamVision:true}),/VISION_POLICY_FIXED/);
  const save=store.save;store.save=()=>{throw Error('WRITE_FAIL');};await assert.rejects(s.setSettings(id,host,body),/WRITE_FAIL/);store.save=save;assert.equal((await s.read(id,host)).settings.mouseTeamVision,false);assert.ok((await s.read(id,host)).roster.every(p=>p.ready));
  const changed=await s.setSettings(id,host,body);assert.equal(changed.settings.mouseTeamVision,false);assert.ok((await s.read(id,host)).roster.every(p=>p.ready));await s.ready(id,ids[1],true);assert.deepEqual(await s.setSettings(id,host,body),changed);assert.equal((await s.read(id,ids[1])).roster.find(p=>p.id===ids[1]).ready,true);
  await assert.rejects(s.setSettings(id,host,{...body,mouseTeamVision:true}),/COMMAND_CONFLICT/);
  const version=(await s.read(id,host)).version,out=await Promise.allSettled([1,2].map(()=>s.setSettings(id,host,{commandId:crypto.randomUUID(),expectedVersion:version,mouseTeamVision:false})));assert.equal(out.filter(x=>x.status==='fulfilled').length,1);assert.match(out.find(x=>x.status==='rejected').reason.message,/VERSION_CONFLICT/);
  await h.prepare();const started=await s.start(id,host);await assert.rejects(s.setSettings(id,host,{commandId:crypto.randomUUID(),expectedVersion:started.version,mouseTeamVision:true}),/IN_PROGRESS/);
 }finally{await h.close();}
});

test('legacy shared mouse vision unions fresh active observers, disappears on capture/expiry/pause, and never upgrades cat intel',async()=>{
 const h=await fixture();try{const {service:s,id}=h,{cat,mice}=await chase(h,true),far=mice[1],near=mice[0];
  const a=await s.read(id,far);assert.equal(a.nearbyCat,false);assert.equal(a.match.settings.mouseTeamVision,true);assert.equal(a.visiblePositions.filter(p=>p.relation==='enemy').length,1);assert.equal(a.visiblePositions.find(p=>p.relation==='enemy').id,cat);assert.equal(a.visiblePositions.find(p=>p.relation==='enemy').lat,point(40).lat);assert.equal((await s.read(id,near)).nearbyCat,true);
  const catView=await s.read(id,cat);assert.equal(catView.visiblePositions.some(p=>mice.includes(p.id)),false);assert.deepEqual(catView.intel,[]);
  h.advance(5001);await h.loc(cat,40);await h.loc(far,300);await h.loc(mice[2],400);assert.equal((await s.read(id,far)).visiblePositions.some(p=>p.relation==='enemy'),false,'expired observer cannot reveal cats');
  await h.loc(near,0);assert.equal((await s.read(id,far)).visiblePositions.filter(p=>p.relation==='enemy').length,1);
  const token=await s.token(id,near);await s.capture(id,cat,{commandId:crypto.randomUUID(),matchId:token.matchId,token:token.token});assert.deepEqual((await s.read(id,near)).visiblePositions.map(p=>p.id),[near]);assert.equal((await s.read(id,far)).visiblePositions.some(p=>p.relation==='enemy'),false,'captured mouse cannot remain an observer');
  await s.pause(id,h.host,'host');for(const p of [cat,far])assert.deepEqual((await s.read(id,p)).visiblePositions,[]);
  const recovered=new Service(h.store,{localTest:true,now:h.now});await recovered.recover();assert.deepEqual((await recovered.read(id,far)).visiblePositions,[]);
 }finally{await h.close();}
 const legacy=await fixture();try{const {cat,mice}=await chase(legacy,false);assert.equal((await legacy.service.read(legacy.id,mice[0])).nearbyCat,true);assert.equal((await legacy.service.read(legacy.id,mice[0])).visiblePositions.some(p=>p.id===cat),false);assert.equal((await legacy.service.read(legacy.id,mice[1])).nearbyCat,false);}finally{await legacy.close();}
});

test('tracks are match-bound, downsampled, transactional, segmented and persist after replay and process restart',async()=>{
 const h=await fixture();try{const {service:s,id,host,ids,store}=h,started=await s.start(id,host),matchId=started.match.id;
  const count=async()=>Number((await store.query('SELECT count(*) AS n FROM match_track_points WHERE match_id=$1',[matchId])).rows[0].n);assert.equal(await count(),0,'ready GPS is not a match trail');
  await h.loc(host,0,{matchId});await h.loc(host,1,{matchId});assert.equal(await count(),1);
  h.advance(2000);await h.loc(host,1);assert.equal(await count(),1,'an unbound ready-page/old-client upload cannot become a new-match trail');
  const previous=plain(s.positions.get(id+':'+host));h.advance(2000);const query=store.query.bind(store),save=store.save;store.save=()=>{throw Error('ROOM_WRITE_FAIL');};await assert.rejects(h.loc(host,2,{matchId}),/ROOM_WRITE_FAIL/);store.save=save;assert.equal(await count(),1);assert.deepEqual(plain(s.positions.get(id+':'+host)),previous,'a rolled-back point never becomes visible');
  store.query=query;const tx=store.tx.bind(store);store.tx=fn=>tx(db=>fn({query:(sql,args)=>sql.startsWith('INSERT INTO match_track_points')?Promise.reject(Error('TRACK_WRITE_FAIL')):db.query(sql,args)}));await assert.rejects(h.loc(host,2,{matchId}),/TRACK_WRITE_FAIL/);store.tx=tx;assert.deepEqual(plain(s.positions.get(id+':'+host)),previous);
  await h.loc(host,2,{matchId});assert.equal(await count(),2);const wrong=await h.loc(host,3,{matchId:crypto.randomUUID()});assert.equal(wrong.accepted,false);assert.equal(await count(),2);
  await s.pause(id,host,'host');h.advance(2000);for(const p of ids)await h.loc(p);assert.equal(await count(),2,'paused collection is not a trail');await s.resume(id,host);await h.loc(host,4,{matchId});assert.equal(await count(),3);
  await assert.rejects(s.exportTracks(matchId,host),/MATCH_NOT_FINISHED/);await s.cancel(id,host);const own=await s.exportTracks(matchId,host);assert.equal(own.players.length,1);assert.equal(own.players[0].points.length,3);assert.notEqual(own.players[0].points[0].segment,own.players[0].points[2].segment);const all=await s.exportTracks(matchId,host,'all');assert.equal(all.players.length,4);
  await assert.rejects(s.exportTracks(matchId,ids[1],'all'),/FORBIDDEN/);await assert.rejects(s.exportTracks(matchId,crypto.randomUUID()),/FORBIDDEN/);await assert.rejects(s.exportTracks(matchId,host,'unknown'),/INVALID_TRACK_SCOPE/);
  await h.loc(host,5,{matchId});assert.equal(await count(),3);await h.prepare();const next=await s.start(id,host);assert.notEqual(next.match.id,matchId);assert.deepEqual(await s.exportTracks(matchId,host),own);
  const freshService=new Service(store,{localTest:true,now:h.now});await freshService.recover();assert.deepEqual(await freshService.exportTracks(matchId,host,'all'),all);assert.equal(freshService.positions.size,0);
  h.advance(tracks.RETENTION_MS+1);await assert.rejects(s.exportTracks(matchId,host),/TRACK_EXPIRED/);await tracks.purge(store,h.now());assert.equal(await count(),0);assert.equal((await store.query('SELECT result FROM match_results WHERE match_id=$1',[matchId])).rows.length,1);
 }finally{await h.close();}
});

test('HTTP rejects unauthenticated/settings escalation/live trail access; historical exports follow original participants',async()=>{
 const {createServer}=require('./server'),temp=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(temp,'catmouse-track-http-'));let ctx,now=Date.now();
 try{ctx=await createServer({env:{NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:dir},now:()=>now});ctx.server.listen(0,'127.0.0.1');await new Promise(r=>ctx.server.once('listening',r));const call=async(method,url,body,token)=>{const r=await fetch('http://127.0.0.1:'+ctx.server.address().port+url,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const a=(await call('POST','/api/v2/session/test',{})).data,b=(await call('POST','/api/v2/session/test',{})).data,c=(await call('POST','/api/v2/session/test',{})).data,r=await ctx.service.create(a.id,{total:2,nickname:'主办',venue:{...origin,radiusM:200,confirmed:true}}),id=r.roomId;await ctx.service.join(id,b.id,'玩家');const body={commandId:crypto.randomUUID(),expectedVersion:(await ctx.service.read(id,a.id)).version,mouseTeamVision:true},url='/api/v2/rooms/'+id+'/settings';
  assert.equal((await call('PUT',url,body)).status,401);assert.equal((await call('PUT',url,body,b.token)).status,403);assert.equal((await call('PUT',url,{...body,actorId:a.id},c.token)).status,403);assert.equal((await call('PUT',url,body,a.token)).data.error,'VISION_POLICY_FIXED');
  for(const p of [a,b]){await ctx.service.location(id,p.id,{...origin,accuracy:5,sampledAt:now,sampleSeq:1,coordinateSystem:'gcj02'});await ctx.service.ready(id,p.id,true);}const m=await ctx.service.start(id,a.id),path='/api/v2/matches/'+m.match.id+'/tracks';assert.equal((await call('GET',path)).status,401);assert.equal((await call('GET',path,undefined,b.token)).data.error,'MATCH_NOT_FINISHED');
  for(const p of [a,b])await ctx.service.location(id,p.id,{...origin,accuracy:5,sampledAt:now,sampleSeq:2,coordinateSystem:'gcj02',matchId:m.match.id});await ctx.service.cancel(id,a.id);assert.equal((await call('GET',path+'?scope=all',undefined,a.token)).data.players.length,2);assert.equal((await call('GET',path+'?scope=all',undefined,b.token)).status,403);await ctx.service.leave(id,b.id);assert.equal((await call('GET',path,undefined,b.token)).data.players.length,1);await ctx.service.join(id,c.id,'下一轮');assert.equal((await call('GET',path,undefined,c.token)).status,403);
 }finally{if(ctx)await ctx.close();const resolved=fs.realpathSync(dir);assert.ok(resolved.startsWith(temp+path.sep));fs.rmSync(resolved,{recursive:true,force:true});}
});

test('CSV escapes formulas, GeoJSON uses WGS84 and gaps/pauses never form a continuous fabricated line',()=>{
 const exporter=require('../../room-tools/utils/track-export'),p=(t,segment=0,phase='CHASING')=>({...point(t/1000),sampledAt:100000+t,recordedAt:100000+t,accuracy:5,segment,phase});const data={schema:'tracks-v1',matchId:'test',scope:'self',coordinateSystem:'gcj02',players:[{id:'me',nickname:'=SUM(1,2)',role:'mouse',points:[p(0),p(2000),p(20000),p(22000,1),p(24000,1,'HIDING')]}]};
 assert.equal(exporter.segments(data.players[0].points).length,4);const csv=exporter.file(data,'csv');assert.ok(csv.content.startsWith('\ufeff'));assert.match(csv.content,/'=SUM/);const json=JSON.parse(exporter.file(data,'geojson').content);assert.equal(json.features.length,4);assert.equal(json.features[0].geometry.type,'LineString');assert.ok(Math.abs(json.features[0].geometry.coordinates[0][0]-origin.lng)>.001);assert.equal(json.features[1].geometry.type,'Point');assert.throws(()=>exporter.file(data,'html'),/格式无效/);
});

test('late mouse contributes to team vision only after locating; finished settings and original export roster stay frozen',async()=>{
 const h=await fixture();try{const {service:s,id,host,store}=h,{cat,mice,matchId}=await chase(h);h.advance(14000);await h.loc(cat,40);for(const mouse of mice)await h.loc(mouse,300);const late=crypto.randomUUID();await s.join(id,late,'补入鼠');assert.equal((await s.read(id,late)).match.myStatus,'joining');assert.deepEqual((await s.read(id,late)).visiblePositions,[]);assert.equal((await s.read(id,mice[1])).visiblePositions.some(p=>p.id===cat),false);await h.loc(late,0,{matchId});assert.equal((await s.read(id,late)).visiblePositions.some(p=>p.id===cat),true);const teammate=await s.read(id,mice[1]);assert.equal(teammate.nearbyCat,false);assert.ok(teammate.visiblePositions.some(p=>p.id===cat&&p.visibility==='team'));
  await s.cancel(id,host);const result=(await store.query('SELECT result FROM match_results WHERE match_id=$1',[matchId])).rows[0].result;assert.equal(result.settings.mouseTeamVision,false);await s.setSettings(id,host,{commandId:crypto.randomUUID(),expectedVersion:(await s.read(id,host)).version,mouseTeamVision:false});assert.deepEqual((await store.query('SELECT result FROM match_results WHERE match_id=$1',[matchId])).rows[0].result,result);assert.equal((await s.read(id,host)).match.settings.mouseTeamVision,false);assert.equal((await s.read(id,host)).settings.mouseTeamVision,false);
 }finally{await h.close();}
});

test('authorized cat and mouse points use their own art and disappear after disconnect or newer snapshots',()=>{
 let def;const loc={start:()=>false,stop(){},syncMatch(){}};vm.runInNewContext(read('pages/map/map.js'),{Page:p=>def=p,require:n=>n.endsWith('/v2')?{config:{}}:n.includes('location-v2')?loc:require(path.resolve(root,'pages/map',n)),wx:{getStorageSync:()=> 'me'},Date,Math,Number,setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){}});
 const p={...def,data:plain(def.data),active:true,selectComponent:()=>null,setData(v,cb){Object.assign(this.data,plain(v));cb?.();}};
 const snapshot={viewerId:'me',roomId:'room',version:4,serverTime:100,owner:false,venue:{...origin,radiusM:200},rules:{mice:3},roster:[{id:'me',role:'mouse'},{id:'cat',role:'cat'}],visiblePositions:[{id:'me',...origin},{id:'cat',...point(40),relation:'enemy',visibility:'team'}],intel:[],match:{id:'match',myRole:'mouse',myStatus:'active',phase:'CHASING',remainingMs:30000,captured:0,target:2,settings:{mouseTeamVision:true}}};p.apply(snapshot);assert.equal(p.data.geoData.points[1].tone,'enemy');assert.match(require('../../utils/board-pieces').sprite(p.data.geoData.points[1].piece),/cat-seen-shared/);assert.ok(p.nativePieces.groups.some(g=>g.keys.includes('p/cat')));assert.equal(p.data.sharedEnemyCount,1);p.setOffline('offline');assert.deepEqual(p.data.geoData.points,[]);assert.equal(p.data.sharedEnemyCount,0);p.apply({...snapshot,version:5,serverTime:101,visiblePositions:[{id:'me',...origin}]});p.apply(snapshot);assert.equal(p.data.geoData.points.some(p=>p.tone==='enemy'),false);
 const near={id:'mouse',role:'mouse',relation:'enemy',visibility:'team',...point(60)},clue={cellLat:point(360).lat,cellLng:point(360).lng,radiusM:80};
 p.apply({...snapshot,version:6,serverTime:102,roster:[{id:'me',role:'cat'},{id:'mouse',role:'mouse'}],visiblePositions:[{id:'me',...origin},near],intel:[clue],match:{...snapshot.match,id:'new',myRole:'cat',vision:{version:'range-team-v1',teamShare:true},hidingMs:60000}});
 assert.equal(p.data.geoData.points[1].tone,'enemyMouse');assert.equal(p.data.geoData.points[1].piece.shared,true);
 assert.equal(p.data.sharedEnemyCount,1);assert.match(require('../../utils/board-pieces').sprite(p.data.geoData.points[1].piece),/mouse-seen-shared/);assert.ok(p.nativePieces.groups.some(g=>g.keys.includes('p/mouse')));
 assert.deepEqual(p.data.geoData.regions,[{lat:clue.cellLat,lng:clue.cellLng,radiusM:80}]);
 assert.ok(p.nativePieces.groups.some(g=>g.keys.includes('p/mouse')),'grouped opponent remains selectable');assert.equal(p.data.geoData.regions.length,1,'intel remains a region');
});

function settingsPage(api,wx={}){let def;vm.runInNewContext(read('room-tools/pages/settings/settings.js'),{Page:p=>def=p,require:n=>n.endsWith('/v2')?api:require(path.resolve(root,'room-tools/pages/settings',n)),wx,Math,Number,JSON,Promise,Error});const p={...def,data:plain(def.data),active:true,serial:1,setData(v){Object.assign(this.data,plain(v));}};p.data.roomId='room';return p;}
test('distance vision is shown as a server rule even for the room owner',async()=>{
 const vision={version:'range-team-v1',teamShare:true,catM:300,mouseM:200,clueBufferM:200};
 const p=settingsPage({session:async()=>{},room:async()=>({owner:true,version:1,match:null,rules:{vision,hidingMs:60000},settings:{mouseTeamVision:false}}),settings:async()=>assert.fail('range rules cannot toggle legacy sharing')});
 await p.load();p.toggle({detail:{value:true}});await p.save();
 assert.deepEqual(p.data.vision,vision);assert.equal(p.data.hidingSeconds,60);assert.equal(p.data.editable,false);
});
test('settings UI retries the identical command, refreshes conflicts and ignores replies after leaving',async()=>{
 let reads=0,resolve;const calls=[],api={session:async()=>{},room:async()=>({owner:true,version:++reads,match:null,settings:{mouseTeamVision:false}}),settings:async(id,body)=>{calls.push(plain(body));throw Error('timeout');}};const p=settingsPage(api);await p.load();p.toggle({detail:{value:true}});await p.save();await p.save();assert.deepEqual(calls[0],calls[1]);api.settings=async()=>{const e=Error('conflict');e.code='VERSION_CONFLICT';throw e;};await p.save();assert.equal(p.data.mouseTeamVision,true);assert.equal(p.data.dirty,true);assert.match(p.data.error,/再次保存/);api.settings=()=>new Promise(r=>resolve=r);p.toggle({detail:{value:true}});const task=p.save();p.onHide();const before=plain(p.data);resolve({version:9,settings:{mouseTeamVision:true}});await task;assert.deepEqual(plain(p.data),before);
});
test('track UI clears stale views, blocks exports across identities, writes real files and removes only its own files',async()=>{
 let def,viewer='me';const files=new Map(),shares=[];const raw={schema:'tracks-v1',matchId:'match',scope:'self',coordinateSystem:'gcj02',venue:origin,players:[{id:'me',nickname:'我',role:'mouse',points:[{...origin,sampledAt:1,recordedAt:1,segment:0,phase:'CHASING'},{...origin,sampledAt:2001,recordedAt:2001,segment:0,phase:'CHASING'}]}]};
 const wx={getStorageSync:()=>viewer,env:{USER_DATA_PATH:'/local'},getFileSystemManager:()=>({writeFileSync:(p,s)=>files.set(p,s),unlinkSync:p=>files.delete(p)}),shareFileMessage:o=>{shares.push(o);o.success();}},api={session:async()=>{},tracks:async()=>raw};vm.runInNewContext(read('room-tools/pages/tracks/tracks.js'),{Page:p=>def=p,require:n=>n.endsWith('/v2')?api:require(path.resolve(root,'room-tools/pages/tracks',n)),wx,Set,Number,Promise,Error});const p={...def,data:plain(def.data),setData(v){Object.assign(this.data,plain(v));}};p.onLoad({matchId:'match'});p.onShow();await new Promise(r=>setImmediate(r));assert.equal(p.data.polylines.length,1);await p.exportFile({currentTarget:{dataset:{format:'csv'}}});assert.equal(shares.length,0,'generating a file must not send it');assert.equal(files.size,1);assert.match([...files.values()][0],/latitude_gcj02/);await p.sendFile();assert.equal(shares.length,1);viewer='someone-else';await p.exportFile({currentTarget:{dataset:{format:'geojson'}}});await p.sendFile();assert.equal(shares.length,1);p.onHide();assert.equal(p.raw,null);p.onUnload();assert.equal(files.size,0);
});

test('poster uses unchanged irregular alpha artwork and an authorized Tencent map without stretching or canned routes',()=>{
 const poster=require('../../room-tools/utils/track-poster'),catalog=require('../../utils/venue-catalog'),source=fs.readFileSync(fixtureOrRuntimePath('design/2026-10-21/trajectory-share-irregular-v4/overlay-source.png')),runtime=fs.readFileSync(path.join(root,'room-tools/assets/track-share-frame.png'));
 assert.equal(crypto.createHash('sha256').update(runtime).digest('hex'),crypto.createHash('sha256').update(source).digest('hex'));assert.equal(runtime.readUInt32BE(16),941);assert.equal(runtime.readUInt32BE(20),1672);assert.equal(runtime[25],6,'RGBA alpha frame');
 for(const image of require('../../utils/venue-images')){assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,image.src.slice(1)))).digest('hex'),image.sha256);const raw={schema:'tracks-v1',scope:'self',coordinateSystem:'gcj02',players:[{points:[]}]},d=poster.prepare(raw,image,{kind:'standard',center:origin,zoom:16,width:800,height:800}),draws=[];const ctx=new Proxy({measureText:t=>({width:t.length*12}),drawImage:(...a)=>draws.push(a)},{get:(t,k)=>t[k]||(()=>{})});poster.paint(ctx,'map','frame',d,image);assert.deepEqual(draws[0],['map',0,d.mapRect.y,941,941]);assert.equal(draws[1][0],'frame');assert.deepEqual(d.runs,[]);assert.deepEqual(d.metrics,{distance:'',duration:'',calories:'',note:'GPS有效片段 · 断点不补线'});assert.throws(()=>poster.prepare({...raw,scope:'all'},catalog.get(image.id)),/本人/);}
});

test('historical track projection keeps the calibration acknowledged at match start after the host calibrates again',async()=>{
 const h=await fixture();try{const input=require('./geo-fixture.cjs').fixture();input.points=input.points.map(p=>({...p,lat:p.lat+origin.lat-32.073,lng:p.lng+origin.lng-118.789}));const saved=await h.service.calibrate(h.id,h.host,{...input,commandId:crypto.randomUUID(),expectedVersion:(await h.service.read(h.id,h.host)).version});await h.prepare();const started=await h.service.start(h.id,h.host);await h.loc(h.host,0,{matchId:started.match.id});await h.service.cancel(h.id,h.host);const before=await h.service.exportTracks(started.match.id,h.host,'self');assert.deepEqual(before.mapCalibration,saved.mapCalibration);input.points=input.points.map(p=>({...p,lat:p.lat+1/111320}));await h.service.calibrate(h.id,h.host,{...input,commandId:crypto.randomUUID(),expectedVersion:(await h.service.read(h.id,h.host)).version});assert.deepEqual((await h.service.exportTracks(started.match.id,h.host,'self')).mapCalibration,saved.mapCalibration);
 }finally{await h.close();}
});

test('poster splits invalid/late/outside/paused samples, rejects teleport statistics and uses the authenticated static viewport even for old art calibrations',()=>{
 const poster=require('../../room-tools/utils/track-poster'),image=require('../../utils/venue-catalog').get('seu-jiulonghu-v1'),o=image.demoPoints[0],p=(t,x=0,extra={})=>({...o,lng:o.lng+x/(111320*Math.cos(o.lat*Math.PI/180)),accuracy:5,sampledAt:t,recordedAt:t,phase:'CHASING',segment:0,...extra}),raw={schema:'tracks-v1',scope:'self',coordinateSystem:'gcj02',players:[{points:[p(1000),p(3000,8),null,p(5000,16),p(7000,24),p(25000,32),p(27000,40,{segment:1}),p(29000,48,{segment:1})]}]};
 const layer={kind:'standard',center:o,zoom:16,width:800,height:800};
 assert.equal(require('../../room-tools/utils/track-export').segments(raw.players[0].points).length,4);const d=poster.prepare(raw,image,layer);assert.equal(d.runs.length,4);assert.equal(d.metrics.distance,'24 米');assert.equal(d.metrics.duration,'0分6秒');assert.match(d.metrics.calories,/千卡/);assert.match(d.metrics.note,/60kg\/4MET/);
 const invalid=poster.prepare({...raw,mapCalibration:{status:'invalid'}},image,layer);assert.deepEqual(invalid.runs,d.runs);assert.equal(invalid.metrics.distance,d.metrics.distance,'GPS statistics remain independent of map calibration');assert.equal(invalid.omitted,0);
 const teleport=poster.prepare({...raw,players:[{points:[p(1000),p(3000,200)]}]},image,layer);assert.ok(teleport.runs.every(r=>r.length===1));assert.equal(teleport.metrics.calories,'');
 const slow=poster.prepare({...raw,players:[{points:Array.from({length:9},(_,i)=>p(1000+i*2000,i*3,{accuracy:10}))}]},image,layer);assert.equal(slow.metrics.distance,'24 米','accumulate short steps instead of rejecting every walking sample');
 const cancelled=poster.prepare({...raw,outcome:'cancelled'},image,layer);assert.match(cancelled.metrics.note,/本局取消/);
});

test('poster page requests only the current identity, cleans late temporary files and never sends an image while generating',async()=>{
 let def,viewer='me',resolveFile;const files=new Set(),sent=[],raw={schema:'tracks-v1',scope:'self',coordinateSystem:'gcj02',matchId:'match',venue:{mapId:'seu-jiulonghu-v1'},players:[{id:'me',points:[{...origin,accuracy:5,sampledAt:100,recordedAt:100,segment:0,phase:'CHASING'}]}]},wx={env:{USER_DATA_PATH:'/tmp'},getStorageSync:()=>viewer,getFileSystemManager:()=>({unlinkSync:p=>files.delete(p),writeFileSync:p=>files.add(p)}),canvasToTempFilePath:o=>{resolveFile=o.success;},showShareImageMenu:o=>sent.push(o),createSelectorQuery:()=>({in(){return this;},select(){return this;},fields(){return this;},exec(fn){fn([{node:{}}]);}})},api={session:async()=>{},posterMap:async()=>({center:origin,zoom:16,width:800,height:800,pngBase64:'iVBORw0KGgoAAAA'}),tracks:async(id,scope)=>{assert.equal(scope,'self');return raw;}};
 vm.runInNewContext(read('room-tools/pages/share/share.js'),{Page:p=>def=p,require:n=>n.endsWith('/v2')?api:n.includes('venue-resources')?{ensure:async()=>{}}:n.includes('track-poster')?{render:async()=>({notice:'已生成'})}:require(path.resolve(root,'room-tools/pages/share',n)),wx,Set,Promise,Error});const p={...def,data:plain(def.data),setData(d){Object.assign(this.data,plain(d));}};p.onLoad({matchId:'match'});p.onShow();await new Promise(r=>setImmediate(r));assert.ok(resolveFile);assert.equal(sent.length,0);p.onUnload();files.add('/late');resolveFile({tempFilePath:'/late'});await new Promise(r=>setImmediate(r));assert.equal(files.size,0);assert.equal(p.data.posterPath,'');
 const q={...def,data:plain(def.data),setData(d){Object.assign(this.data,plain(d));}};q.onLoad({matchId:'match'});q.onShow();await new Promise(r=>setImmediate(r));files.add('/ready');resolveFile({tempFilePath:'/ready'});await new Promise(r=>setImmediate(r));assert.equal(q.data.posterPath,'/ready');assert.equal(sent.length,0);viewer='other';await q.shareImage();assert.equal(sent.length,0);q.onShow();assert.equal(q.data.posterPath,'');q.onUnload();assert.equal(files.size,0);
});

test('fastest highlight requires stable 8s movement, rejects drift/jumps/poor precision and never crosses pause/gaps',()=>{
 const {fastest}=require('../../room-tools/utils/track-highlights'),p=(i,x=i*6,extra={})=>({...point(x),accuracy:5,sampledAt:100000+i*2000,recordedAt:100000+i*2000,phase:'CHASING',segment:0,...extra});
 const good=Array.from({length:7},(_,i)=>p(i)),h=fastest(good);assert.ok(h&&h.speedMps>2.9&&h.speedMps<3.1);assert.ok(h.windowMs>=8000);assert.equal(fastest(good.slice(0,4)),null);assert.equal(fastest(good.map(q=>({...q,accuracy:25}))),null);assert.equal(fastest(good.map((q,i)=>p(i,i%2))),null);assert.equal(fastest(good.map((q,i)=>p(i,i===3?500:i*6))),null);assert.equal(fastest(good.map((q,i)=>({...q,segment:i<3?0:2}))),null);assert.equal(fastest(good.map((q,i)=>({...q,recordedAt:q.recordedAt+(i>=3?20000:0),sampledAt:q.sampledAt+(i>=3?20000:0)}))),null);
});

test('nearest-cat summary aligns chase/segment/time and rejects stale, drifted or missing cat samples',()=>{
 const {closestCat}=require('./track-highlights'),p=(t,x,extra={})=>({...point(x),sampledAt:100000+t,recordedAt:100000+t,phase:'CHASING',segment:0,accuracy:5,...extra}),own=[p(0,0),p(2000,6),p(4000,12)],cats=[[p(0,40),p(2000,40),p(4000,40)]];
 const h=closestCat(own,cats);assert.equal(h.sampledAt,104000);assert.ok(Math.abs(h.distanceM-28)<1);assert.deepEqual(Object.keys(h).sort(),['alignmentMs','distanceM','recordedAt','sampledAt','segment','uncertaintyM'].sort());
 for(const extra of [{phase:'HIDING'},{segment:2},{sampledAt:200000},{recordedAt:200000},{accuracy:25}])assert.equal(closestCat(own,[[p(0,0,extra)]]),null);
 assert.equal(closestCat(own,[]),null);assert.equal(closestCat(own,[[p(0,500),p(2000,0),p(4000,500)]]),null);
});

test('only finished authorized self export receives a derived nearest-cat sample; hidden cat routes and identities stay server-side',async()=>{
 const h=await fixture();try{const {cat,mice,matchId}=await chase(h);for(const [x,y]of [[40,0],[50,20],[60,40]]){await h.loc(cat,x,{matchId});await h.loc(mice[0],y,{matchId});h.advance(2000);}await assert.rejects(h.service.exportTracks(matchId,mice[0],'self'),/MATCH_NOT_FINISHED/);await h.service.cancel(h.id,h.host);const mine=await h.service.exportTracks(matchId,mice[0],'self');assert.equal(mine.players.length,1);assert.equal(mine.players[0].id,mice[0]);const summary=mine.players[0].highlights;assert.equal(summary.schema,'track-highlights-v1');assert.ok(summary.closestCat.distanceM<21);assert.ok(mine.players[0].points.some(p=>p.sampledAt===summary.closestCat.sampledAt&&p.recordedAt===summary.closestCat.recordedAt));assert.equal(JSON.stringify(mine).includes(cat),false);assert.equal((await h.service.exportTracks(matchId,cat,'self')).players[0].highlights.closestCat,null);await assert.rejects(h.service.exportTracks(matchId,crypto.randomUUID(),'self'),/FORBIDDEN/);
 }finally{await h.close();}
});

test('flag artwork uses exact transparent source and pole-foot anchors; coincident highlight labels move while actual points stay fixed',()=>{
 const poster=require('../../room-tools/utils/track-poster'),{callouts}=require('../../room-tools/utils/track-highlights'),manifest=JSON.parse(read('design/2026-10-21/track-highlights-v1/manifest.json'));
 for(const [kind,name]of [['start','start-flag-192.png'],['finish','finish-flag-192.png']]){const bytes=fs.readFileSync(path.join(root,'room-tools/assets/'+kind+'-flag.png'));assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),manifest.files.find(f=>f.file===name).sha256);assert.equal(bytes[25],6);assert.deepEqual(poster.anchors[kind],manifest.sprites[kind].anchor);}
 const at={x:470,y:800},input=[{kind:'fastest',point:{...at}},{kind:'nearest',point:{...at}}],laid=callouts(input,[at,at]);assert.deepEqual(laid.map(h=>h.point),[at,at]);const [a,b]=laid.map(h=>h.box);assert.ok(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y);for(const q of laid)assert.ok(q.box.x>=20&&q.box.x+q.box.w<=921&&q.box.y>=530&&q.box.y+q.box.h<=1230);
 const translated=[],drawn=[],ctx=new Proxy({translate:(...a)=>translated.push(a),drawImage:(...a)=>drawn.push(a)},{get:(t,k)=>t[k]||(()=>{})});poster.decorate(ctx,{flags:[{kind:'start',point:at},{kind:'finish',point:at}],callouts:[]},{start:'green',finish:'red'});assert.deepEqual(translated,[[470,800],[470,800]]);assert.equal(drawn[0][1],-poster.anchors.start.u*140);assert.equal(drawn[0][2],-poster.anchors.start.v*140);
 for(const at of [{x:0,y:328},{x:941,y:328},{x:0,y:1269},{x:941,y:1269}]){const [a,b]=callouts([{kind:'fastest',point:at},{kind:'nearest',point:at}]).map(h=>h.box);assert.ok(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y,'edge bubbles still separate');}
});

test('four transparent bubble sprites preserve text orientation, aspect and pointer anchors across 120 edge placements',()=>{
 const manifest=JSON.parse(read('design/2026-10-21/track-bubbles-v1/manifest.json')),runtime=require('../../room-tools/utils/track-bubble-assets'),{callouts}=require('../../room-tools/utils/track-highlights');
 assert.equal(read('room-tools/utils/track-bubble-placement.js'),read('design/2026-10-21/track-bubbles-v1/placement.cjs'));
 for(const [key,s]of Object.entries(runtime.sprites)){const expected=manifest.sprites[key].files.find(f=>f.width===320),bytes=fs.readFileSync(path.join(root,'room-tools/assets',expected.file));assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),expected.sha256);assert.equal(bytes[25],6);assert.deepEqual(s.anchor,manifest.sprites[key].anchor);assert.deepEqual(s.visibleBounds,manifest.sprites[key].visibleBounds);}
 let count=0;for(const kind of ['fastest','nearest'])for(const x of [0,1,10,80,300,600,860,931,940,941])for(const y of [328,329,500,800,1268,1269]){const point={x,y},h=callouts([{kind,point}])[0],p=h.placement,a=runtime.sprites[p.key];assert.deepEqual(h.point,point);if(x<=80)assert.equal(p.edge,'left');if(x>=860)assert.equal(p.edge,'right');assert.equal(p.width/p.height,a.files[0].width/a.files[0].height);assert.equal(p.tip.x,p.x+a.anchor.u*p.width);assert.equal(p.tip.y,p.y+a.anchor.v*p.height);assert.ok(h.box.x>=20&&h.box.x+h.box.w<=921.000001&&h.box.y>=530&&h.box.y+h.box.h<=1230.000001);if(p.leader)assert.equal(p.leader.from.x,x);count++;}assert.equal(count,120);assert.equal(callouts([{kind:'fastest',point:{x:-1,y:800}}]).length,0);
 const data={flags:[],callouts:callouts([{kind:'fastest',point:{x:0,y:328},detail:'test'}])},drawn=[],ctx=new Proxy({drawImage:(...a)=>drawn.push(a),measureText:()=>({width:20}),scale:()=>assert.fail('must never mirror the text sprite'),rotate:()=>assert.fail('must never rotate the text sprite')},{get:(t,k)=>t[k]||(()=>{})});require('../../room-tools/utils/track-poster').decorate(ctx,data,{bubbles:{[data.callouts[0].placement.file]:'upright'}});assert.equal(drawn[0][0],'upright');assert.ok(drawn[0][3]>0&&drawn[0][4]>0);
});

test('Jiulonghu nearest-cat bubble switches direction before moving and never intersects complete flag bounds or other captions',()=>{
 const {callouts,flagPlacements}=require('../../room-tools/utils/track-highlights'),screen=([x,y])=>({x:x/1254*941,y:328+y/1254*941}),flags=[{kind:'start',point:screen([559,1040])},{kind:'finish',point:screen([1104,609])}],point=screen([866,1067]),before=plain({flags,point});
 const placed=callouts([{kind:'nearest',point}],flags);assert.equal(placed.length,1);assert.equal(placed[0].placement.edge,'left','open toward the right to reveal the start flag');assert.deepEqual(placed[0].point,point);assert.deepEqual(placed[0].placement.geographicPoint,point);assert.match(placed[0].placement.avoidance,/switched/);
 const all=callouts([{kind:'fastest',point:screen([208,730])},{kind:'nearest',point}],flags),overlap=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;assert.equal(all.length,2);assert.ok(all.every(h=>flagPlacements(flags).every(f=>!overlap(h.box,f.box))));assert.equal(overlap(all[0].box,all[1].box),false);assert.deepEqual({flags,point},before);
 const together=flagPlacements([{kind:'start',point:{x:470,y:800}},{kind:'finish',point:{x:470,y:800}}]);assert.ok(together.every(f=>f.box.w>140&&f.box.h>140),'rotated full sprite bounds replace the old undersized approximation');
});

test('poster paints Tencent and frame before route and highlights, then flags and statistics',()=>{
 const p=require('../../room-tools/utils/track-poster'),events=[],data={runs:[[{x:400,y:800},{x:500,y:850}]],flags:[{kind:'start',point:{x:400,y:800}},{kind:'finish',point:{x:700,y:900}}],callouts:[{kind:'nearest',point:{x:400,y:800},box:{x:20,y:530,w:250,h:150},detail:'caption',placement:{file:'bubble',x:20,y:530,width:320,height:140,tip:{x:50,y:660},leader:true}}],metrics:{distance:'DIST',duration:'TIME',calories:'CAL',note:'NOTE'}};
 const ctx=new Proxy({drawImage:im=>events.push(im),stroke:()=>events.push('stroke'),arc:()=>events.push('dot'),fillText:t=>events.push('text:'+t),measureText:()=>({width:10})},{get:(t,k)=>t[k]||(()=>{})});p.paint(ctx,'map','frame',{...data,decor:{flags:data.flags,callouts:data.callouts}},require('../../utils/venue-catalog').get(),{start:'startFlag',finish:'finishFlag',bubbles:{bubble:'bubble'}});
 assert.ok(events.indexOf('map')<events.indexOf('stroke'));assert.ok(events.indexOf('frame')<events.indexOf('stroke'));assert.ok(events.indexOf('frame')<events.indexOf('dot'));assert.ok(events.indexOf('dot')<events.indexOf('bubble'));assert.ok(events.indexOf('bubble')<events.indexOf('startFlag'));assert.ok(events.indexOf('bubble')<events.indexOf('finishFlag'));assert.ok(events.indexOf('finishFlag')<events.indexOf('text:DIST'));
});
