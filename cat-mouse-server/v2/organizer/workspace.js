'use strict';
const crypto=require('node:crypto');
const {WebSocketServer}=require('ws');
const {isUuid}=require('../store');
const {outline}=require('../../shared/venue-boundary');
const images=require('../../shared/venue-images');
const {board,ended,ensurePlayerScores,adjudicate}=require('./activity');
const supply=require('../supply-zones');
const {RETENTION_MS}=require('../tracks');
const {recentLedger,history,report}=require('./report');
const prefix='/api/v2/organizer/workspace';
const venues=new Map(images.map(image=>[image.id,image.label]));
const venueName=id=>venues.get(id)||'自定场地';

function position(value){
  return value?{lat:value.lat,lng:value.lng,accuracy:value.accuracy,sampledAt:Number(value.sampledAt??value.sampled_at)}:null;
}
function playing(room,service,actor){
  const m=room.state.match;
  return m && !ended(m) && !service.isReferee(room.state,actor) && m.participants.some(p=>p.id===actor);
}
async function roomSnapshot(store,service,room,actor){
  const s=room.state,m=s.match,now=service.now(),revision=s.venueRevision||0;
  if(s.members.some(p=>p.simulationDriver==='server'))service.updates.emit('simulationAudience',room.id);
  const teamFixes=null;
  const people=new Map((m?.participants||[]).map(p=>[p.id,p]));
  if(m&&!m.playerScores)await ensurePlayerScores(store.db,m);
  const entries=service.nonRefereeMembers(s).map(p=>{
    const key=room.id+':'+p.id,fix=service.positions.get(key),part=people.get(p.id);
    const valid=fix&&(fix.venueRevision||0)===revision&&(!m||(!ended(m)&&fix.receivedAt>=m.startedAt-5000)||(ended(m)&&!part));
    const outside=service.outside.get(key);
    const visible=teamFixes?.get(p.id);
    const shown=teamFixes ? (visible?{...visible,sampledAt:fix?.sampledAt??visible.receivedAt}:null) : valid?fix:null;
    return {id:p.id,name:p.nickname,simulated:p.simulated===true,team:part?.role||null,status:part?.status||'lobby',ready:p.ready,
      online:now-(service.lastSeen.get(p.id)||0)<=15000,outside:!!outside&&(outside.venueRevision||0)===revision,
      score:m?.playerScores?.[p.id]||0,sos:!ended(m)&&m?.helpRequests?.[p.id]||null,position:position(shown)};
  });
  if(!teamFixes&&m&&entries.some(p=>!p.position)&&(!m.venue||JSON.stringify(m.venue)===JSON.stringify(s.venue))){
    const rows=(await store.query('SELECT DISTINCT ON (player_id) player_id,lat,lng,accuracy,sampled_at FROM match_track_points WHERE match_id=$1 AND recorded_at>=$2 ORDER BY player_id,bucket DESC',[m.id,now-RETENTION_MS])).rows;
    const last=new Map(rows.map(r=>[r.player_id,r]));
    for(const p of entries)if(!p.position)p.position=position(last.get(p.id));
  }
  for(const p of entries){
    const low=service.qualityReports.get(room.id+':'+p.id);
    const useLow=low&&low.revision===revision&&low.matchId===(m?.id||null)&&low.at>(p.position?.sampledAt||0);
    const accuracy=useLow?low.accuracy:p.position?.accuracy??null,at=useLow?low.at:p.position?.sampledAt??null;
    const level=at===null||!accuracy?'missing':now-at>5000?'stale':accuracy<=10?'good':accuracy<=25?'fair':'poor';
    p.quality={level,accuracy:accuracy>0?accuracy:null,at,accepted:at===null?null:!useLow};
  }
  const z=m&&!ended(m)&&m.phase==='CHASING'&&m.supply?.zone?m.supply.zone:null;
  const supplyZone=z?{lat:z.lat,lng:z.lng,radiusM:supply.RADIUS,openedAt:z.openedAt,closesAt:z.openedAt+supply.WINDOW}:null;
  return {id:room.id,code:room.code,version:s.version,name:s.activityName||null,venueName:venueName(s.venue.mapId),mapScope:teamFixes?'team':'field',matchId:m?.id||null,seq:m?.eventSeq||0,at:now,board:board(s,now),
    supplyZone,
    venue:{id:s.venue.mapId,center:{lat:s.venue.lat,lng:s.venue.lng},boundary:outline(s.venue),revision,calibration:s.mapCalibration||null},members:entries};
}
async function detail(store,service,room,playerId,matchId,after,actor){
  const s=room.state,m=s.match;
  if(!isUuid(playerId)||!s.members.some(p=>p.id===playerId))throw Error('INVALID_MEMBER');
  if(!m||m.id!==matchId)throw Error('MATCH_CHANGED');
  const part=m.participants.find(p=>p.id===playerId);
  if(!part)throw Error('INVALID_MEMBER');
  const now=service.now(),cutoff=now-RETENTION_MS,ids=[m.id,playerId];
  const ownDetail=true;
  const points=ownDetail?(await store.query('SELECT lat,lng,accuracy,recorded_at,sampled_at,segment FROM match_track_points WHERE match_id=$1 AND player_id=$2 AND recorded_at>$3 ORDER BY bucket',[...ids,Math.max(cutoff,after)])).rows:[];
  const events=(await store.query("SELECT e.seq,e.created_at,e.payload,c.lat,c.lng FROM events e LEFT JOIN match_capture_sites c ON c.match_id=e.match_id AND c.seq=e.seq AND c.at>=$3 WHERE e.match_id=$1 AND e.kind='CAPTURE' AND (e.payload->>'catId'=$2 OR e.payload->>'mouseId'=$2) ORDER BY e.seq DESC",[m.id,playerId,cutoff])).rows;
  const step=(await store.query('SELECT total,source,started_at,observed_at FROM match_steps WHERE match_id=$1 AND player_id=$2 AND observed_at>=$3',[...ids,cutoff])).rows[0];
  const item=ownDetail?supply.privateView(m,part,null,now):null,names=new Map(s.members.map(p=>[p.id,p.nickname]));
  return {roomId:room.id,matchId:m.id,playerId,at:now,
    points:points.map(p=>({...position(p),at:Number(p.recorded_at),segment:p.segment})),
    steps:step?{count:step.total,source:step.source,from:Number(step.started_at),at:Number(step.observed_at)}:null,
    item:item?.effectMs>0?{kind:item.kind,expiresAt:now+item.effectMs}:null,
    captures:events.map(e=>{
      const caught=e.payload.mouseId===playerId,other=caught?e.payload.catId:e.payload.mouseId;
      return {seq:e.seq,at:Number(e.created_at),caught,otherName:names.get(other)||'已离场成员',position:!ownDetail||e.lat==null?null:{lat:e.lat,lng:e.lng}};
    })};
}
function registerWorkspace({app,store,service,route,identify,rateLimit}){
  async function identity(req){
    const ticket=await identify(req);
    if(ticket.kind==='password-ops'||(ticket.kind==='ops'&&service.operators.has(ticket.actor_id)))return {actor:ticket.actor_id,platform:true,paired:null};
    const paired=ticket.kind==='desk'&&await store.room(ticket.room_id);
    if(!paired||paired.owner_id!==ticket.actor_id)throw Error('FORBIDDEN');
    return {actor:ticket.actor_id,platform:false,paired:paired.id};
  }
  async function permitted(access,id,observe=true){
    if(!isUuid(id))throw Error('INVALID_CONFIG');
    const check=room=>{if(!room||(!access.platform&&room.owner_id!==access.actor))throw Error('FORBIDDEN');};
    if(observe)return service.roomIdle.observeRoom(id,check);
    const room=await store.room(id);check(room);
    return room;
  }
  app.get(prefix,route(async req=>{
    const access=await identity(req);
    const {rows}=await store.query("SELECT id,code,state->>'activityName' AS name,state->'venue'->>'mapId' AS venue,COALESCE(state->'match'->>'phase','LOBBY') AS phase,jsonb_array_length(state->'members') - CASE WHEN state->>'hostMode'='referee' THEN 1 ELSE 0 END AS joined FROM rooms WHERE ($1::uuid IS NULL OR owner_id=$1) ORDER BY code",[access.platform?null:access.actor]);
    return {paired:access.paired,role:access.platform?'operator':'host',rooms:rows.map(r=>({id:r.id,code:r.code,name:r.name,venueName:venueName(r.venue),phase:r.phase,joined:r.joined}))};
  }));
  app.get(prefix+'/rooms/:id',route(async req=>{
    const access=await identity(req);
    return roomSnapshot(store,service,await permitted(access,req.params.id),access.actor);
  }));
  app.delete(prefix+'/rooms/:id',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-delete:'+access.actor,20,60000);
    return service.deleteRoom(room.id,access.actor,{platform:access.platform,confirmation:req.body});
  }));
  // Completed matches retain their own owner, including after their room is gone.
  app.get(prefix+'/rooms/:id/history',route(async req=>{
    const access=await identity(req);
    if(!isUuid(req.params.id))throw Error('INVALID_CONFIG');
    return history(store.db,req.params.id,access.actor,access.platform);
  }));
  app.get(prefix+'/rooms/:id/reports/:match',route(async req=>{
    const access=await identity(req);
    if(!isUuid(req.params.id))throw Error('INVALID_CONFIG');
    return report(store.db,req.params.id,access.actor,req.params.match,access.platform);
  }));
  app.get(prefix+'/rooms/:id/events',route(async req=>{
    const room=await permitted(await identity(req),req.params.id);
    return recentLedger(store.db,room.state.match,room.state.members);
  }));
  app.get(prefix+'/rooms/:id/players/:player',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id),after=Number(req.query.after||0);
    if(!Number.isSafeInteger(after)||after<0)throw Error('INVALID_CONFIG');
    return detail(store,service,room,req.params.player,req.query.match,after,access.actor);
  }));
  app.post(prefix+'/rooms/:id/simulated-players',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-write:'+access.actor,80,60000);
    return service.addSimulatedPlayer(room.id,access.actor,req.body,access.platform);
  }));
  app.post(prefix+'/rooms/:id/ruling',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-write:'+access.actor,80,60000);
    return adjudicate(service,room.id,access.actor,'RULING',req.body,access.platform);
  }));
  const derivedUuid=(seed,tag)=>{
    const h=crypto.createHash('sha256').update(seed+':'+tag).digest('hex');
    return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
  };
  app.post(prefix+'/rooms/:id/start',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-write:'+access.actor,60,60000);
    const actor=access.platform?room.owner_id:access.actor;
    return service.start(room.id,actor);
  }));
  app.post(prefix+'/rooms/:id/extend',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-write:'+access.actor,60,60000);
    const actor=access.platform?room.owner_id:access.actor;
    const body=req.body;
    if(body&&typeof body==='object'&&!Array.isArray(body)&&body.minutes===10&&isUuid(body.commandId)&&Object.keys(body).every(k=>['commandId','matchId','minutes'].includes(k))){
      const m=room.state.match;
      if(m&&(m.extendedMs||0)+600000>1800000)throw Error('EXTEND_LIMIT_REACHED');
      const base=body.matchId!==undefined?{matchId:body.matchId}:{};
      await service.extendTime(room.id,actor,{...base,minutes:5,commandId:derivedUuid(body.commandId,'a')});
      return service.extendTime(room.id,actor,{...base,minutes:5,commandId:derivedUuid(body.commandId,'b')});
    }
    return service.extendTime(room.id,actor,body);
  }));
  app.post(prefix+'/rooms/:id/judge',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-write:'+access.actor,80,60000);
    const actor=access.platform?room.owner_id:access.actor;
    return service.ruling(room.id,actor,req.body);
  }));
  app.post(prefix+'/rooms/:id/pause',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-write:'+access.actor,60,60000);
    const actor=access.platform?room.owner_id:access.actor;
    const reason=req.body?.reason==='emergency'?'emergency':'host';
    return service.pause(room.id,actor,reason);
  }));
  app.post(prefix+'/rooms/:id/resume',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-write:'+access.actor,60,60000);
    const actor=access.platform?room.owner_id:access.actor;
    return service.resume(room.id,actor);
  }));
  app.post(prefix+'/rooms/:id/cancel',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-write:'+access.actor,60,60000);
    const actor=access.platform?room.owner_id:access.actor;
    return service.cancel(room.id,actor);
  }));
  app.post(prefix+'/rooms/:id/preset-broadcast',route(async req=>{
    const access=await identity(req),room=await permitted(access,req.params.id);
    rateLimit('map-notice:'+access.actor,60,60000);
    const actor=access.platform?room.owner_id:access.actor;
    return service.broadcast(room.id,actor,req.body);
  }));
  for(const [action,kind] of [['broadcast','BROADCAST'],['resolve','SOS_RESOLVED']]){
    app.post(prefix+'/rooms/:id/'+action,route(async req=>{
      const access=await identity(req),room=await permitted(access,req.params.id);
      rateLimit('map-notice:'+access.actor,30,60000);
      return require('./communications').message(service,room.id,access.actor,kind,req.body,access.platform);
    }));
  }
  const sockets=new WebSocketServer({noServer:true,maxPayload:256});
  async function upgrade(req,socket,head,url){
    const access=await identity(req),id=url.searchParams.get('room');
    await permitted(access,id);
    if(sockets.clients.size>=160)throw Error('RATE_LIMITED');
    rateLimit('map-ws:'+access.actor,60,60000);
    if(socket.destroyed)return;
    sockets.handleUpgrade(req,socket,head,ws=>{
      service.roomIdle.watch(ws,async()=>{await permitted(await identity(req),id);});
      let busy=false,timer;
      // 提交后合并刷新，每次发送都复核票据及当前房间权限。
      async function send(){
        if(busy||ws.readyState!==1)return;
        busy=true;
        try{
          if(ws.bufferedAmount>131072){ws.close(1013,'resync');return;}
          const current=await identity(req),room=await permitted(current,id,false);
          const state=await roomSnapshot(store,service,room,current.actor);
          if(ws.readyState===1)ws.send(JSON.stringify({type:'ROOM',room:state}));
        }catch(e){ws.close(['FORBIDDEN','UNAUTHENTICATED'].includes(e.message)?1008:1011,'session');}
        finally{busy=false;}
      }
      const changed=event=>{
        if(event?.roomId!==id)return;
        if(event.deleted){ws.close(1008,'room deleted');return;}
        if(timer)return;
        timer=setTimeout(()=>{timer=null;send();},250);
      };
      const heartbeat=setInterval(send,1500);
      service.updates.on('room',changed);
      ws.on('error',()=>ws.terminate());
      ws.on('close',()=>{clearInterval(heartbeat);clearTimeout(timer);service.updates.off('room',changed);});
      send();
    });
  }
  return {upgrade,close(){for(const ws of sockets.clients)ws.terminate();sockets.close();}};
}
module.exports={registerWorkspace,detail,roomSnapshot};
