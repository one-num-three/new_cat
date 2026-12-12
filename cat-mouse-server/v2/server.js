const express = require('express');
const http = require('node:http');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const { Store, isUuid } = require('./store');
const { Service } = require('./service');
const { MAX_ACCURACY_M, RANGE_RULE_VERSION, TEAM_VISION_RULE_VERSION, TEAM_RANGE_VISION } = require('./rules');
const maps=require('./map-catalog'),qr=require('../shared/qr-protocol');
const tracks=require('./tracks');
const steps=require('./organizer/steps');
const {startMotion}=require('./organizer/simulated-motion');
const operatorPassword=require('./organizer/operator-password');
const {startRoomIdle,IDLE_MS}=require('./room-idle');
async function createServer(options = {}) {
  // Fail before database recovery if the release contains a mismatched visibility module.
  if (typeof require('./visibility').retainSight !== 'function') throw Error('VISION_MODULE_MISMATCH');
  const env = options.env || process.env;
  if (env.NODE_ENV === 'production' && !env.DATABASE_URL) throw new Error('DATABASE_URL_REQUIRED');
  const localTest = env.NODE_ENV === 'test' && env.ENABLE_LOCAL_TEST_IDENTITIES === 'true';
  if (localTest && env.HOST && !['127.0.0.1','localhost','::1'].includes(env.HOST)) throw new Error('LOCAL_TEST_MUST_BIND_LOOPBACK');
  const operatorIds=(env.ORGANIZER_OPERATOR_IDS || '').split(',').map(id=>id.trim().toLowerCase()).filter(Boolean);
  if(operatorIds.some(id=>!isUuid(id)))throw Error('INVALID_OPERATOR_IDS');
  const passwordOperator=operatorPassword.readConfig(env,operatorIds);
  const store = new Store({ url: env.DATABASE_URL, dataDir: env.DATA_DIR || './data' }); await store.init();
  await operatorPassword.dropRetired(store,passwordOperator);
  const service = new Service(store, { localTest, now: options.now, operatorIds,passwordOperatorId:passwordOperator?.actorId, maxRoomsPerUser: env.MAX_ROOMS_PER_USER }); await service.recover();await tracks.purge(store,service.now());await store.purgeExpired(service.now());
  const app = express(); app.disable('x-powered-by'); app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.use((req,res,next)=>{req.requestId=crypto.randomUUID();res.set('X-Request-Id',req.requestId);if(req.path.startsWith('/api/')){res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');}const started=Date.now();res.on('finish',()=>{if(env.NODE_ENV==='test' || res.statusCode<400 && (req.method==='GET' || req.path.endsWith('/location')))return;console.log(JSON.stringify({requestId:req.requestId,method:req.method,path:req.route?.path||"unmatched",status:res.statusCode,elapsedMs:Date.now()-started}));});next();});
  app.use(express.json({ limit: '16kb' }));
  const roomIdle=startRoomIdle(store,service,options.now);
  service.roomIdle=roomIdle;
  app.use((err, _req, res, next) => { if (!err) return next(); const tooLarge = err.type === 'entity.too.large' || err.status === 413; res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON' }); });
  const buckets=new Map(),inviteQrCache=new Map(),MAX_BUCKETS=10000;
  const rateLimit=(key,limit,windowMs)=>{const now=service.now(),b=buckets.get(key);if(!b||now>=b.resetAt){if(!b&&buckets.size>=MAX_BUCKETS){for(const [k,v] of buckets)if(now>=v.resetAt)buckets.delete(k);while(buckets.size>=MAX_BUCKETS)buckets.delete(buckets.keys().next().value);}buckets.set(key,{count:1,resetAt:now+windowMs});return;}if(++b.count>limit){const e=new Error('RATE_LIMITED');e.code='RATE_LIMITED';throw e;}};
  app.get('/health', (_, res) => res.json({ ok: true }));
  app.get('/ready', async (_, res) => { try { await store.query('SELECT 1'); res.json({ ready: true }); } catch { res.status(503).json({ ready: false }); } });
  app.get('/api/version', (_, res) => res.json({ version:require('../package.json').version,rulesVersion:TEAM_VISION_RULE_VERSION,supportedRuleVersions:['pilot-0.2','pilot-0.3',RANGE_RULE_VERSION,TEAM_VISION_RULE_VERSION],capabilities:{maxLocationAccuracyM:MAX_ACCURACY_M,locationLossPolicy:'keep-playing-v1',personalCatAlertM:require('./visibility').ALERT_M,posterMap:'poster-map-v1',organizerRoomDeletion:true,roomIdleTimeoutSeconds:IDLE_MS/1000,organizerSimulatedPlayers:'room-bots-v1',organizerMap:'room-map-v1',organizerConsole:'organizer-v1',supplyZones:require('./supply-zones').VERSION,automaticRoadSupply:true,supplyPlacement:require('./supply-zones').PLACEMENT,ownerSupplyRelocation:true,nativeMapVenues:true,mapCalibration:true,customTeams:true,lobbyTeamEdit:true,deleteRoom:true,customTarget:true,multiVenueMaps:true,polygonVenues:true,mapCatalog:true,roomInvites:true,createCommands:true,captureProtocol:'capture-v1',lateJoin:'reinforce-v2',dynamicCaptureTarget:'joined-mice-60-v1',roundReadiness:'fresh-v1',snapshotViewer:true,matchBoundLocation:true,rangeVision:TEAM_RANGE_VISION.version,trackExport:'tracks-v1',trackHighlights:'track-highlights-v1',refereeConsole:true,extendTime:true,participatingHostRulings:true,teamScopedOrganizerMap:false,pairedHostMapScope:'field',pairedHostTrackAccess:true} }));
  app.get('/api/v2/maps',(_,res)=>res.json(maps.list()));
  const route = fn => async (req, res) => {
    try { res.json(await fn(req, res)); }
    catch (e) {
      const raw = e?.code || e?.message;
      const code = typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(raw) ? raw : 'INTERNAL';
      const internal = code === 'INTERNAL';
      const detailCode = internal && /visibility\.\w+ is not a function/.test(e?.message||'')
        ? 'VISION_UNAVAILABLE' : undefined;
      if (internal && env.NODE_ENV !== 'test') {
        // Only application file/line and error class. Raw messages can contain GPS, SQL or credentials.
        const origin = String(e?.stack||'').split('\n').slice(1)
          .map(line => line.match(/[\\/]v2[\\/]([\w.-]+\.js:\d+:\d+)/)?.[1]).find(Boolean);
        const kind = e instanceof TypeError ? 'TypeError' : e instanceof ReferenceError ? 'ReferenceError' : 'Error';
        console.error(JSON.stringify({requestId:req.requestId,error:code,detailCode,kind,origin}));
      }
      const status = code === 'UNAUTHENTICATED' ? 401 : code === 'FORBIDDEN' || code === 'NOT_MEMBER'
        ? 403 : code === 'RATE_LIMITED' ? 429 : internal ? 500 : 400;
      res.status(status).json({error:code,requestId:req.requestId,detailCode});
    }
  };
  const auth = async req => {
    const token=/^Bearer (.+)$/.exec(req.headers.authorization||'')?.[1],id=await store.session(token);
    if(!id)throw Error('UNAUTHENTICATED');
    service.touch(id);
    if(req.params.id&&req.route.path.startsWith('/api/v2/rooms/:id'))await roomIdle.seen(req.params.id,id);
    return id;
  };
  const rehearsal=!!(localTest && options.rehearsal);
  const directEntry=rehearsal?options.rehearsal(app,route)?.directEntry:null;
  app.get('/api/v2/organizer/entry', (_req,res) => res.json({rehearsal,...(directEntry?{directEntry:true}:{}),...(passwordOperator?{passwordEntry:true}:{})}));
  const workspaceStreams=require('./organizer/routes').register({app,store,service,auth,route,rateLimit,directEntry,passwordOperator,production:env.NODE_ENV==='production',simulation:localTest?options.simulation:null});
  app.post('/api/v2/session/test', route(async req => { if (!localTest) throw new Error('FORBIDDEN'); return store.createSession(); }));
  app.post('/api/v2/session/wechat', route(async req => {
    rateLimit('wx:' + (req.ip || 'unknown'), 120, 60000);
    const data=await steps.exchange(env,req.body?.code);
    return store.createSession(steps.wechatIdentity(env,data.openid));
  }));
  app.post('/api/v2/rooms/:id/steps',route(async req=>{
    const actor=await auth(req),input=req.body||{};
    rateLimit('steps:'+actor,8,60000);
    const session=await steps.exchange(env,input.code);
    if(steps.wechatIdentity(env,session.openid)!==actor)throw Error('FORBIDDEN');
    return steps.record(service,req.params.id,actor,input.matchId,steps.decodeReading(input,session.session_key,env.WECHAT_APP_ID,service.now()));
  }));
  app.post('/api/v2/rooms/:id/sos',route(async req=>{
    const actor=await auth(req);rateLimit('sos:'+actor,4,60000);
    const res=await require('./organizer/communications').message(service,req.params.id,actor,'SOS',req.body);
    broadcastRoom(req.params.id);
    return res;
  }));
  app.post('/api/v2/rooms/:id/sos/resolve',route(async req=>{
    const actor=await auth(req);rateLimit('sos-resolve:'+actor,30,60000);
    const res=await require('./organizer/communications').message(service,req.params.id,actor,'SOS_RESOLVED',req.body);
    broadcastRoom(req.params.id);
    return res;
  }));
  if(localTest&&options.rehearsal)app.post('/api/v2/rooms/:id/steps/test',route(async req=>{
    const actor=await auth(req),count=req.body?.count,at=service.now();
    if(!Number.isSafeInteger(count)||count<0||count>200000)throw Error('INVALID_STEP_READING');
    return steps.record(service,req.params.id,actor,req.body.matchId,{count,at,day:steps.dayInChina(at),source:'simulation'});
  }));
  app.post('/api/v2/session/logout', route(async req => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    if (token) await store.deleteSession(token);
    return { loggedOut: true };
  }));
  app.post('/api/v2/rooms', route(async req => { const actor = await auth(req); rateLimit('create:' + actor, 15, 60000); return service.create(actor, req.body); }));
  app.post('/api/v2/rooms/:id/join', route(async req => { const actor = await auth(req); rateLimit('join:' + actor, 60, 60000); return service.join(req.params.id, actor, req.body?.nickname); }));
  app.post('/api/v2/rooms/:id/simulated-players', route(async req=>{
    const actor=await auth(req);
    rateLimit('map-write:'+actor,80,60000);
    return service.addSimulatedPlayer(req.params.id,actor,req.body);
  }));
  app.get('/api/v2/rooms/:id', route(async req => {
    const actor = await auth(req);
    rateLimit('read:' + actor, 180, 60000);
    const snapshot = await service.read(req.params.id, actor);
    if(snapshot.roster.some(p=>p.simulated))service.updates.emit('simulationAudience',snapshot.roomId);
    return snapshot;
  }));
  app.get('/api/v2/rooms/:id/invite',route(async req=>{
    const actor=await auth(req);rateLimit('invite:'+actor,30,60000);
    const s=await service.read(req.params.id,actor);
    let b64=inviteQrCache.get(s.code);
    if(!b64){const png=await require('qrcode').toBuffer(JSON.stringify(qr.invite(s.code)),{type:'png',margin:3,width:360});b64=png.toString('base64');if(inviteQrCache.size>=128)inviteQrCache.delete(inviteQrCache.keys().next().value);inviteQrCache.set(s.code,b64);}
    const live=s.match&&!['FINISHED','CANCELLED'].includes(s.match.phase),participantCount=s.roster.filter(p=>!p.isReferee).length,lateAllowed=s.rules?.allowLateJoin!==false,availableSlots=live&&!lateAllowed?0:Math.max(0,(live?60:s.rules.total)-participantCount);
    return {roomId:s.roomId,code:s.code,path:'/pages/index/index?roomCode='+s.code,qrPngBase64:b64,scanInsideApp:true,availableSlots,canNewPlayerJoin:availableSlots>0,lateJoin:!!live,joinPolicy:s.match?.joinPolicy||'reinforce-v2'};
  }));
  app.put('/api/v2/rooms/:id/calibration',route(async req=>{const actor=await auth(req);rateLimit('setup:'+actor,30,60000);return service.calibrate(req.params.id,actor,req.body);}));
  app.put('/api/v2/rooms/:id/venue',route(async req=>{const actor=await auth(req);rateLimit('setup:'+actor,30,60000);return service.setVenue(req.params.id,actor,req.body);}));
  app.put('/api/v2/rooms/:id/settings',route(async req=>{const actor=await auth(req);rateLimit('setup:'+actor,30,60000);return service.setSettings(req.params.id,actor,req.body);}));
  app.put('/api/v2/rooms/:id/teams',route(async req=>{const actor=await auth(req);rateLimit('teams:'+actor,30,60000);return service.setTeams(req.params.id,actor,req.body);}));
  app.put('/api/v2/rooms/:id/supply',route(async req=>{
    const actor=await auth(req);rateLimit('supply-setup:'+actor,30,60000);
    const res=await service.setSupply(req.params.id,actor,req.body);broadcastRoom(req.params.id);return res;
  }));
  app.post('/api/v2/rooms/:id/supply/relocate',route(async req=>{
    const actor=await auth(req);rateLimit('supply-relocate:'+actor,20,60000);
    const result=await service.relocateSupply(req.params.id,actor,req.body);broadcastRoom(req.params.id);return result;
  }));
  app.post('/api/v2/rooms/:id/items/use',route(async req=>{
    const actor=await auth(req);rateLimit('supply-use:'+actor,30,60000);
    const res=await service.useSupply(req.params.id,actor,req.body);broadcastRoom(req.params.id);return res;
  }));
  app.get('/api/v2/matches/:id/tracks',route(async req=>{const actor=await auth(req);rateLimit('tracks:'+actor,30,60000);return service.exportTracks(req.params.id,actor,req.query.scope||'self');}));
  require('./poster-map').register({app,route,auth,rateLimit,service,env,fetcher:options.posterMapFetch});
  app.post('/api/v2/rooms/:id/location', route(async req => { const actor = await auth(req); rateLimit('loc:' + actor, 180, 60000); return service.location(req.params.id, actor, req.body); }));
  app.post('/api/v2/rooms/:id/ready', route(async req => { const actor = await auth(req); rateLimit('ready:' + actor, 60, 60000); const res = await service.ready(req.params.id, actor, req.body?.ready); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/start', route(async req => { const actor = await auth(req); rateLimit('start:' + actor, 20, 60000); const res = await service.start(req.params.id, actor); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/lobby-swap', route(async req => { const actor = await auth(req); rateLimit('swap:' + actor, 60, 60000); const res = await service.lobbySwap(req.params.id, actor, req.body); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/become-referee', route(async req => { const actor = await auth(req); rateLimit('ref:' + actor, 15, 60000); const res = await service.becomeReferee(req.params.id, actor); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/ruling', route(async req => { const actor = await auth(req); rateLimit('ruling:' + actor, 60, 60000); const res = await service.ruling(req.params.id, actor, req.body); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/broadcast', route(async req => { const actor = await auth(req); rateLimit('broadcast:' + actor, 60, 60000); const res = await service.broadcast(req.params.id, actor, req.body); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/extend', route(async req => { const actor = await auth(req); rateLimit('extend:' + actor, 30, 60000); const res = await service.extendTime(req.params.id, actor, req.body); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/finish', route(async req => { const actor = await auth(req); rateLimit('finish:' + actor, 20, 60000); const res = await service.finishNow(req.params.id, actor, req.body); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/token', route(async req => {
    const actor = await auth(req); rateLimit('token:' + actor, 30, 60000);
    const data = await service.token(req.params.id, actor);
    const png = await require('qrcode').toBuffer(JSON.stringify(qr.capture(data)), { type: 'png', margin: 3, width: 360 });
    return { ...data,serverTime:service.now(),qrPngBase64: png.toString('base64') };
  }));
  app.post('/api/v2/rooms/:id/capture', route(async req => { const actor = await auth(req); rateLimit('capture:' + actor, 60, 60000); const res = await service.capture(req.params.id, actor, req.body); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/pause', route(async req => { const actor = await auth(req); rateLimit('ctrl:' + actor, 30, 60000); const res = await service.pause(req.params.id, actor, req.body?.reason); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/resume', route(async req => { const actor = await auth(req); rateLimit('ctrl:' + actor, 30, 60000); const res = await service.resume(req.params.id, actor); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/cancel', route(async req => { const actor = await auth(req); rateLimit('ctrl:' + actor, 30, 60000); const res = await service.cancel(req.params.id, actor); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/kick', route(async req => { const actor = await auth(req); rateLimit('kick:' + actor, 30, 60000); const res = await service.kick(req.params.id, actor, req.body?.playerId); broadcastRoom(req.params.id); return res; }));
  app.post('/api/v2/rooms/:id/leave', route(async req => { const actor = await auth(req); rateLimit('leave:' + actor, 30, 60000); const res = await service.leave(req.params.id, actor); broadcastRoom(req.params.id); return res; }));
  app.delete('/api/v2/rooms/:id', route(async req => {
    const actor = await auth(req);
    rateLimit('delete:' + actor, 20, 60000);
    await service.deleteRoom(req.params.id, actor);
    return { deleted: true };
  }));
  app.get('/api/v2/matches/:id/result', route(async req => {
    const actor=await auth(req);
    rateLimit('result:' + actor, 60, 60000);
    if(!isUuid(req.params.id))throw Error('RESULT_NOT_FOUND');
    const r=await store.query('SELECT room_id,result FROM match_results WHERE match_id=$1',[req.params.id]);
    if(!r.rows[0]) throw Error('RESULT_NOT_FOUND');
    const resultData = r.rows[0].result;
    if(!resultData?.participants?.some(p=>p.id===actor) && resultData?.ownerId !== actor && resultData?.refereeId !== actor) throw Error('FORBIDDEN');
    return resultData;
  }));
  app.use((req,res)=>res.status(404).json({error:'NOT_FOUND'}));
  const server = http.createServer(app), wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  service.updates.on('roomDeleted',({roomId})=>{
    for(const ws of wss.clients)if(ws.roomId===roomId)ws.close(1000,'room deleted');
  });
  async function broadcastRoom(idOrCode) {
    try {
      const hasOpen = [...wss.clients].some(ws => ws.readyState === 1);
      if (!hasOpen) return;
      const room = await store.room(idOrCode, store.db, false);
      if (!room) return;
      const clients = [...wss.clients].filter(ws => ws.readyState === 1 && ws.roomId === room.id);
      if (!clients.length) return;
      for (const ws of clients) {
        if (ws.bufferedAmount > 65536) continue;
        if (await store.session(ws.token)!==ws.actor || !room.state.members.some(p => p.id === ws.actor)) continue;
        try { ws.send(JSON.stringify({ type: 'SNAPSHOT', payload: service.view(room, ws.actor) })); } catch {}
      }
    } catch {}
  }
  server.headersTimeout = 15000; server.requestTimeout = 15000; server.keepAliveTimeout = 5000;
  server.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => { try { socket.destroy(); } catch {} });
    const upTimer = setTimeout(() => { try { socket.destroy(); } catch {} }, 10000);
    upTimer.unref?.();
    try {
      if (wss.clients.size >= (Number(env.MAX_WS_CLIENTS) || 1200)) throw Error();
      const origin = req.headers.origin;
      const originOk = !origin || (env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) || /^https:\/\/servicewechat\.com(?:\/|$)|^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$|^https:\/\/seu-link\.fit(?::\d+)?$/i.test(origin);
      const url = new URL(req.url,'http://localhost');
      if(url.pathname==='/api/v2/organizer/live'){
        if(origin && new URL(origin).host!==req.headers.host && origin!==env.ALLOWED_ORIGIN)throw Error();
        try { await workspaceStreams.upgrade(req,socket,head,url); }
        catch(error){
          const status=error.message==='UNAUTHENTICATED'?'401 Unauthorized':error.message==='RATE_LIMITED'?'429 Too Many Requests':'403 Forbidden';
          if(!socket.destroyed)socket.end('HTTP/1.1 '+status+'\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n');
        }
        return;
      }
      if(!originOk || url.pathname!=='/api/v2/live')throw Error();
      const token=/^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
      const actor = await store.session(token), roomId = url.searchParams.get('room');
      if (!actor || !roomId) throw Error();
      rateLimit('ws:' + actor, 60, 60000);
      const snap = await service.read(roomId, actor);
      const canonicalRoomId = snap.roomId;
      await roomIdle.seen(canonicalRoomId, actor);
      if (socket.destroyed) return;
      // Check after the asynchronous authorization work, immediately before
      // upgrading, so concurrent handshakes cannot all see the same free slot.
      if (wss.clients.size >= (Number(env.MAX_WS_CLIENTS) || 1200)) throw Error();
      const existing = [...wss.clients].filter(c => c.actor === actor && c.readyState === 1);
      while (existing.length >= 3) { try { existing.shift().terminate(); } catch {} }
      wss.handleUpgrade(req, socket, head, ws => { ws.actor = actor; ws.roomId = canonicalRoomId; ws.token=token; wss.emit('connection', ws); });
    } catch { try { socket.destroy(); } catch {} }
    finally { clearTimeout(upTimer); }
  });
  wss.on('connection', ws => {
    ws.on('error', () => { try { ws.terminate(); } catch {} });
    service.touch(ws.actor);
    let messageWindow=Date.now(), messageCount=0;
    const notePresence=roomIdle.watch(ws,async()=>{
      if(await store.session(ws.token)!==ws.actor)throw Error('UNAUTHENTICATED');
      await roomIdle.seen(ws.roomId,ws.actor);
    });
    ws.on('message', raw => {
      const now=Date.now();if(now-messageWindow>=10000){messageWindow=now;messageCount=0;}
      if(++messageCount>20){ws.close(1008,'message rate exceeded');return;}
      if(raw.length<=16&&raw.toString()==='PING'){service.touch(ws.actor);void notePresence();if(ws.readyState===1)ws.send('PONG');}
    });
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'CONNECTED' }));
  });
  let pushing=false;
  const timer = setInterval(async () => {
    if(pushing)return;pushing=true;
    try {
      const byRoom=new Map();
      for (const ws of wss.clients) {
        if (ws.readyState !== 1) continue;
        if (ws.bufferedAmount > 65536) { ws.close(1013, 'snapshot required'); continue; }
        try {
          if(await store.session(ws.token)!==ws.actor){ws.close(1008,'session expired');continue;}
          if(!byRoom.has(ws.roomId))byRoom.set(ws.roomId,[]);
          byRoom.get(ws.roomId).push(ws);
        } catch { ws.close(); }
      }
      for (const [roomId, clients] of byRoom) {
        try {
          let room = await store.room(roomId, store.db, false);
          if (!room) { for (const ws of clients) ws.close(); continue; }
          const validClients = [];
          for (const ws of clients) {
            if (!room.state.members.some(p => p.id === ws.actor)) { ws.close(); }
            else validClients.push(ws);
          }
          if (!validClients.length) continue;
          if (service.needsTick(room)) {
            const tickActor = room.state.members.some(p => p.id === room.owner_id) ? room.owner_id : validClients[0].actor;
            try { await service.mutate(roomId, tickActor, r => { room = r; return null; }); }
            catch (e) {
              if (e?.code === 'ROOM_NOT_FOUND') { for (const ws of validClients) ws.close(); continue; }
              if (e?.code === 'NOT_MEMBER') {
                room = await store.room(roomId, store.db, false);
                if (!room) { for (const ws of validClients) ws.close(); continue; }
              } else throw e;
            }
          }
          if(room.state.members.some(p=>p.simulationDriver==='server')&&validClients.some(ws=>room.state.members.some(p=>p.id===ws.actor)))service.updates.emit('simulationAudience',room.id);
          for (const ws of validClients) {
            try {
              if (!room.state.members.some(p => p.id === ws.actor)) { ws.close(); continue; }
              ws.send(JSON.stringify({ type: 'SNAPSHOT', payload: service.view(room, ws.actor) }));
            } catch { ws.close(); }
          }
        } catch { for (const ws of clients) ws.close(); }
      }
    } finally { pushing=false; }
  }, 1000); timer.unref();
  let ticking = false,lastTrackPurge=service.now();
  const clock = setInterval(async () => {
    if (ticking) return; ticking = true;
    try {
      const rows = await store.query("SELECT id,owner_id FROM rooms WHERE state->'match' IS NOT NULL AND state->'match'->>'phase' NOT IN ('FINISHED','CANCELLED')");
      for (const room of rows.rows) {
        try { await service.advanceRoom(room.id, room.owner_id); }
        catch (e) { if (env.NODE_ENV !== 'test') console.error('room clock error', room.id, e?.code || e?.message); }
      }
      const now = service.now();
      for (const [k, b] of buckets) if (now >= b.resetAt) buckets.delete(k);
      if(now-lastTrackPurge>=3600000){await tracks.purge(store,now);await store.purgeExpired(now);service.pruneMemory();lastTrackPurge=now;}
    }
    catch (e) { console.error('clock error', e.code || e.message); }
    finally { ticking = false; }
  }, 1000); clock.unref();
  const simulations=startMotion(service,store);
  return { app, server, store, service, simulations,roomIdle, close: async () => { clearInterval(timer); clearInterval(clock); workspaceStreams.close(); for (const ws of wss.clients) ws.terminate(); await roomIdle.close(); await simulations.close(); await new Promise(resolve => server.close(resolve)); await store.close(); } };
}
if (require.main === module) createServer().then(({ server }) => server.listen(process.env.PORT || 4000, process.env.HOST || '127.0.0.1', () => console.log('cat-mouse v2 ready'))).catch(e => { console.error('startup failed', e.code || (/^[A-Z_]+$/.test(e.message)?e.message:'INTERNAL')); process.exitCode = 1; });
module.exports = { createServer };
