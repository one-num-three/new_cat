'use strict';
const {randomInt}=require('node:crypto');
const {distance,RANGE_VISION}=require('./rules');
const {masked}=require('./supply-zones');
const RANGE_M=120;
const ALERT_M=100;
// 只从当前有效、存活且未退出的鼠推导共享视野，绝不先广播全员坐标。
function mouseSight(service,room,viewer,participants,now){
 const revision=room.state.venueRevision||0,mine=service.fresh(viewer.id,room.id,revision);
 const observers=room.state.match.settings?.mouseTeamVision
  ?participants.filter(p=>p.role==='mouse'&&p.status==='active').map(p=>service.fresh(p.id,room.id,revision)).filter(Boolean)
  :mine?[mine]:[];
 const cats=[];let nearby=false;
 for(const cat of participants.filter(p=>p.role==='cat'&&p.status==='active')){
  if(masked(room.state.match,cat.id,now))continue;
  const position=service.fresh(cat.id,room.id,revision);if(!position)continue;
  if(mine&&distance(mine,position)<=ALERT_M+1e-6)nearby=true;
  if(room.state.match.settings?.mouseTeamVision&&observers.some(p=>distance(p,position)<=RANGE_M))cats.push({id:cat.id,relation:'enemy',role:'cat',visibility:'team',lat:position.lat,lng:position.lng,accuracy:position.accuracy,receivedAt:position.receivedAt});
 }
 return {cats,nearby};
}
function makeClue(id, position, bucket, intelMs) {
 const rad=Math.PI/180, lat=position.lat*rad, lng=position.lng*rad;
 const angle=randomInt(3600)*rad/10, offset=randomInt(25,56)/6371000;
 const centerLat=Math.asin(Math.sin(lat)*Math.cos(offset)+Math.cos(lat)*Math.sin(offset)*Math.cos(angle));
 const centerLng=lng+Math.atan2(Math.sin(angle)*Math.sin(offset)*Math.cos(lat),Math.cos(offset)-Math.sin(lat)*Math.sin(centerLat));
 return {id,cellLat:centerLat/rad,cellLng:(centerLng/rad+540)%360-180,radiusM:RANGE_VISION.clueRadiusM,expiresAt:(bucket+1)*intelMs};
}

function containsClue(clue,position){
 return distance(position,{lat:clue.cellLat,lng:clue.cellLng})<=clue.radiusM;
}

 function rangeSight(match, viewer, positions, now, vision) {
  const sight={exact:[],intel:[],nearby:false};
  const origin=positions.get(viewer.id),isCat=viewer.role==='cat';
  const share=isCat?(vision.catTeamShare??!!vision.teamShare):(vision.mouseTeamShare??!!vision.teamShare);
  if(viewer.status!=='active'||!['HIDING','CHASING'].includes(match.phase)||(isCat&&match.phase==='HIDING')||(!origin&&!share))return sight;
  const range=isCat?vision.catM:vision.mouseM;
  const active=match.participants.filter(p=>p.status==='active');
  const team=active.filter(p=>p.role===viewer.role).map(p=>positions.get(p.id));
  const observers=share?team.filter(Boolean):[];
  for(const p of active){
   if(p.role===viewer.role||masked(match,p.id,now))continue;
   const pos=positions.get(p.id);if(!pos)continue;
   const personalDistance=origin?distance(origin,pos):Infinity;
   if(personalDistance<=range||observers.some(observer=>distance(observer,pos)<=range)){
    if(!isCat&&personalDistance<=ALERT_M+1e-6)sight.nearby=true;
    sight.exact.push({id:p.id,role:p.role,relation:'enemy',visibility:share?'team':'local',lat:pos.lat,lng:pos.lng});
   }
  }
  return sight;
 }
module.exports={mouseSight,RANGE_M,ALERT_M,makeClue,containsClue,rangeSight};
