'use strict';

const crypto=require('node:crypto');
const {terrainFor,walkerForMember}=require('./walking-routes.cjs');
const {distance,visionFor,RANGE_VISION}=require('../rules');
const {masked}=require('../supply-zones');
const steps=require('./steps');

const memberFilter='[{"simulated":true,"simulationDriver":"server"}]';
const drives=p=>p.simulated===true&&p.simulationDriver==='server';
const moving=phase=>phase==='HIDING'||phase==='CHASING';
const isLive=m=>m&&!['FINISHED','CANCELLED'].includes(m.phase);
const expected=new Set(['NOT_MEMBER','ROOM_NOT_FOUND','TRACKING_STOPPED','MATCH_CHANGED','IN_PROGRESS','CAPTURED','LEFT_MATCH','STALE_LOCATION','INVALID_LOCATION','NOT_CHASING','ALREADY_CAPTURED','TOKEN_UNAVAILABLE']);
const CAPTURE_DISTANCE_M=15;

// Compute pursuit / evasion / scatter intent strictly from the simulated player's team sight.
function decideIntent({member,part,match,room,entry,service,now}) {
  if(!match||!moving(match.phase)||!part||part.status!=='active')return null;
  const mine=service.fresh(member.id,room.id,entry.revision);
  if(!mine)return null;
  if(match.phase==='HIDING'){
    if(part.role==='mouse'){
      const rel=entry.terrain.project(mine);
      if(Math.hypot(rel.x,rel.y)<120)return {x:0,y:0,mode:'scatter'};
    }
    return null;
  }
  const vision=match.vision||visionFor(match.rulesVersion)||RANGE_VISION;
  const active=(match.participants||[]).filter(p=>p.status==='active');
  const share=part.role==='cat'?(vision.catTeamShare??!!vision.teamShare):(vision.mouseTeamShare??!!vision.teamShare);
  const teamPositions=share
    ?active.filter(p=>p.role===part.role).map(p=>service.fresh(p.id,room.id,entry.revision)).filter(Boolean)
    :[mine];
  if(part.role==='cat'){
    let best=null,bestPos=null,bestDist=Infinity;
    for(const p of active){
      if(p.role!=='mouse'||masked(match,p.id,now))continue;
      const pos=service.fresh(p.id,room.id,entry.revision);
      if(!pos)continue;
      const inSight=distance(mine,pos)<=vision.catM||teamPositions.some(obs=>distance(obs,pos)<=vision.catM);
      if(!inSight)continue;
      const d=distance(mine,pos);
      if(d<bestDist){bestDist=d;best=p;bestPos=pos;}
    }
    return bestPos?{...entry.terrain.project(bestPos),mode:'chase',targetId:best.id}:null;
  }
  if(part.role==='mouse'){
    let sumX=0,sumY=0,sumW=0;
    for(const p of active){
      if(p.role!=='cat'||masked(match,p.id,now))continue;
      const pos=service.fresh(p.id,room.id,entry.revision);
      if(!pos)continue;
      const inSight=distance(mine,pos)<=vision.mouseM||teamPositions.some(obs=>distance(obs,pos)<=vision.mouseM);
      if(!inSight)continue;
      const w=1/Math.max(10,distance(mine,pos));
      const rel=entry.terrain.project(pos);
      sumX+=rel.x*w;sumY+=rel.y*w;sumW+=w;
    }
    return sumW>0?{x:sumX/sumW,y:sumY/sumW,mode:'flee'}:null;
  }
  return null;
}

// Only the two standalone, loopback-only exercise launchers call this on their own fixtures.
async function markRehearsalMembers(service,roomId,ownerId,ids){
  const players=new Set(ids);
  await service.mutate(roomId,ownerId,room=>{
    for(const member of room.state.members)if(players.has(member.id))member.simulated=true;
    room.state.version++;
  });
}

function startMotion(service, store, log=console.error) {
  const rooms=new Map();
  const audience=new Map();
  const idleMs=30000;
  let leader=null, running=null, stopped=false;

  // Desks and joined player sockets emit this only after room authorization.
  // Other API processes forward at most one wakeup per room per ten seconds.
  function observe(roomId) {
    const now=service.now(),last=audience.get(roomId);
    if(!store.embedded&&!leader&&(!last||now-last.forwarded>=10000)){
      const forwarded=now;
      store.query("SELECT pg_notify('catmouse_simulation_audience',$1)",[roomId]).catch(error=>log('simulation notification',error.code||error.message));
      audience.set(roomId,{at:now,forwarded});
    }else audience.set(roomId,{at:now,forwarded:last?.forwarded||0});
  }
  service.updates.on('simulationAudience',observe);

  // A session-level advisory lock belongs to a dedicated database connection.
  // PostgreSQL releases it on process loss; other instances can then resume.
  async function lead() {
    if(store.embedded||leader)return true;
    const client=await store.db.connect();
    try{
      const result=await client.query("SELECT pg_try_advisory_lock(1667331187,1651471475) AS acquired");
      if(!result.rows[0].acquired){client.release();return false;}
      await client.query('LISTEN catmouse_simulation_audience');
    }catch(error){client.release(true);throw error;}
    leader=client;
    client.on('notification',({channel,payload})=>{
      if(channel==='catmouse_simulation_audience'&&rooms.has(payload))audience.set(payload,{at:service.now(),forwarded:0});
    });
    client.once('error',()=>{
      if(leader===client){leader=null;rooms.clear();client.release(true);}
    });
    return true;
  }

  async function hydrate(room, entry, member, match) {
    const actor=member.id,revision=entry.revision;
    let bot=entry.bots.get(actor);
    if(!bot) {
      let last=service.positions.get(room.id+':'+actor);
      if(last?.venueRevision!==revision)last=null;
      if(!last&&match){
        const recent=await store.query('SELECT lat,lng FROM match_track_points WHERE match_id=$1 AND player_id=$2 ORDER BY bucket DESC LIMIT 1',[match.id,actor]);
        last=recent.rows[0];
      }
      bot={walker:walkerForMember(entry.terrain,room.id+':'+actor,last),at:service.now(),round:null,day:null,metres:0,stepAt:0};
      entry.bots.set(actor,bot);
    }
    if((match?.id||null)!==bot.round){
      bot.round=match?.id||null;bot.day=null;bot.metres=0;bot.stepAt=0;bot.at=service.now();
      if(match){
        const previous=await store.query("SELECT reading,day FROM match_steps WHERE match_id=$1 AND player_id=$2 AND source='simulation'",[match.id,actor]);
        if(previous.rows.length){bot.day=previous.rows[0].day;bot.metres=previous.rows[0].reading*.72;}
      }
    }
    return bot;
  }

  async function drive(room, entry, member, match) {
    const part=match?.participants.find(p=>p.id===member.id);
    if(match&&!['active','joining'].includes(part?.status))return;
    const bot=await hydrate(room,entry,member,match);
    const at=service.now(),dt=Math.max(0,at-bot.at)/1000;
    const intent=decideIntent({member,part,match,room,entry,service,now:at});
    const point=moving(match?.phase)?bot.walker.advance(dt,intent):{...bot.walker.position,metres:0};
    bot.at=at;
    const fix={...entry.terrain.coordinate(point),coordinateSystem:'gcj02',accuracy:bot.weakUntil>at?176:6,sampledAt:at,sampleSeq:at};
    if(match)fix.matchId=match.id;
    const result=await service.location(room.id,member.id,fix,{venueRevision:entry.revision,matchId:match?.id||null});
    if(!result.accepted)return;
    bot.placed=true;
    if(!match){
      if(!member.ready)await service.ready(room.id,member.id,true);
      return;
    }
    if(!moving(match.phase))return;
    if(match.phase==='CHASING'&&part?.role==='cat'&&part?.status==='active'&&intent?.mode==='chase'&&intent.targetId){
      const catCoord=entry.terrain.coordinate(point);
      const mousePos=service.fresh(intent.targetId,room.id,entry.revision);
      if(mousePos&&distance(catCoord,mousePos)<=CAPTURE_DISTANCE_M){
        try{
          const tok=await service.token(room.id,intent.targetId);
          await service.capture(room.id,member.id,{matchId:match.id,token:tok.token,commandId:crypto.randomUUID()});
        }catch{}
      }
    }
    const day=steps.dayInChina(at);
    if(day!==bot.day){bot.day=day;bot.metres=0;}
    bot.metres+=point.metres;
    if(!bot.stepAt||at-bot.stepAt>=6500){
      await steps.record(service,room.id,member.id,match.id,{count:Math.floor(bot.metres/.72),at,day,source:'simulation'});
      bot.stepAt=at;
    }
  }

  async function update() {
    const now=service.now();
    for(const [id,seen] of audience)if(now-seen.at>idleMs)audience.delete(id);
    const {rows}=await store.query("SELECT id,state->'members' AS members,state->'venue' AS venue,state->'venueRevision' AS revision,state->'match' AS match FROM rooms WHERE state->'members' @> $1::jsonb",[memberFilter]);
    if(!rows.length){rooms.clear();return;}
    if(stopped||!await lead())return;
    const ids=new Set(rows.map(r=>r.id));
    for(const id of rooms.keys())if(!ids.has(id))rooms.delete(id);
    for(const row of rows){
      const revision=row.revision||0;
      let entry=rooms.get(row.id);
      if(!entry||entry.revision!==revision){
        entry={revision,terrain:terrainFor(row.venue),bots:new Map()};
        rooms.set(row.id,entry);
      }
      const members=row.members.filter(drives), present=new Set(members.map(p=>p.id));
      for(const id of entry.bots.keys())if(!present.has(id))entry.bots.delete(id);
      const snapshot=row.match?.id?row.match:null;
      for(const member of members){
        if(stopped||(!store.embedded&&!leader))return;
        // Lobby, post-match and paused rooms can sleep once their first sample
        // is accepted. A viewer, a new member or an active round wakes them.
        const bot=entry.bots.get(member.id);
        if(!moving(snapshot?.phase)&&!audience.has(row.id)&&bot?.placed&&
           (isLive(snapshot)?snapshot.participants.find(p=>p.id===member.id)?.status!=='joining':member.ready))continue;
        try{await drive(row,entry,member,isLive(snapshot)?snapshot:null);}
        catch(error){if(!expected.has(error.code||error.message))log('simulation member',row.id,error.code||error.message);}
      }
    }
  }
  function poll(){
    if(!stopped&&!running)running=update().catch(error=>log('simulation clock',error.code||error.message)).finally(()=>{running=null;});
    return running;
  }
  const timer=setInterval(poll,1500);timer.unref();
  function simulateWeak(roomId,actor){
    const bot=rooms.get(roomId)?.bots.get(actor);
    if(!bot)return false;
    bot.weakUntil=service.now()+9000;
    return true;
  }
  return {poll,simulateWeak,async close(){
    stopped=true;clearInterval(timer);service.updates.off('simulationAudience',observe);await running;
    if(leader){const client=leader;leader=null;client.release(true);}
    rooms.clear();
  }};
}
module.exports={startMotion,markRehearsalMembers,decideIntent};
