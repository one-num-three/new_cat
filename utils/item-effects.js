'use strict';

const ROOT = '/assets/item-tokens/';
const catalog = {
  quiet: {name:'静步靴', role:'cat'},
  cloak: {name:'隐身斗篷', role:'mouse'},
  eagle: {name:'鹰眼', role:'cat', locked:true},
  listen: {name:'听风铃', role:'mouse', locked:true},
  gold: {name:'金身', role:'mouse', locked:true}
};
const image = key => ROOT + key + '.png';
const pips = level => Number.isInteger(level) && level >= 1 && level <= 3 ? [1,2,3].slice(0,level) : [];
const trailLife = 5800;

function publishedZone(snapshot){
  const zone=snapshot.supplyZone===undefined?snapshot.supply?.zone:snapshot.supplyZone;
  if(snapshot.match?.phase!=='CHASING'||!zone||!Number.isFinite(zone.lat)||!Number.isFinite(zone.lng)||
     Math.abs(zone.lat)>=85||Math.abs(zone.lng)>180||!(zone.radiusM>0&&zone.radiusM<=500))return null;
  const remainingMs=zone.closesAt===undefined?zone.remainingMs:zone.closesAt-snapshot.serverTime;
  return Number.isFinite(remainingMs)&&remainingMs>0?{lat:zone.lat,lng:zone.lng,radiusM:zone.radiusM,remainingMs}:null;
}

function inventory(raw, match) {
  const item = catalog[raw?.kind];
  if (!item || item.locked || item.role !== match.myRole || match.myStatus !== 'active' ||
      !['HIDING','CHASING'].includes(match.phase) || !Array.isArray(raw.seconds)) return null;
  const available = match.phase === 'CHASING' && raw.held && raw.cooldownMs <= 0;
  let status = '等待下一处公共补给开放';
  if (raw.held) status = '已领取，持有 1 件';
  else if (raw.points < 2) status = '本局点数已用完';
  else if (match.phase === 'HIDING') status = '追逐开始后开放';
  else if (raw.claimedThisWindow) status = '本轮已领，等待下一处补给';
  else if (raw.zone) status = raw.inZone ? '正在领取 · '+Math.floor(raw.confirmedMs/1000)+' / 10 秒' : '到青色圈内停稳 10 秒';
  const locked = Object.entries(catalog).filter(([,v])=>v.role===item.role && v.locked)
    .map(([kind,v])=>({kind,name:v.name,icon:image(kind)}));
  return {...raw,name:item.name,icon:image(raw.kind),status,locked,
    confirmedSeconds:Math.floor(raw.confirmedMs/1000),cooldownSeconds:Math.ceil(raw.cooldownMs/1000),
    waveSeconds:Math.ceil((raw.zone?.remainingMs||0)/1000),
    levels:raw.seconds.map((seconds,i)=>({level:i+1,seconds,cost:i+2,pips:pips(i+1),enabled:available && raw.points>=i+2}))};
}

// The private supply snapshot is the sole source of authority. No effect is inferred
// from a roster, another player's fix, or a successful button press.
function sync(supply, match, mine, previous, now, distance) {
  const item = catalog[supply?.kind];
  if (!item || item.locked || item.role!==match.myRole || match.phase!=='CHASING' ||
      match.myStatus!=='active' || !Number.isFinite(supply.effectMs) || supply.effectMs<=0) return null;
  const same = previous?.kind === supply.kind && previous.until>now;
  const session = {kind:supply.kind,until:now+supply.effectMs,pips:pips(supply.effectLevel),trail:[],fix:null};
  if (supply.kind!=='quiet' || !Number.isFinite(mine?.lat) || !Number.isFinite(mine?.lng) || mine.stale) return session;
  const last=same && previous.fix;
  session.fix={lat:mine.lat,lng:mine.lng,time:mine.receivedAt};
  if (!last) return session;
  session.trail=previous.trail.filter(p=>now-p.at<trailLife);
  if (Number.isFinite(last.time) && Number.isFinite(mine.receivedAt) && mine.receivedAt<last.time) {
    session.fix=last;
    return session;
  }
  const gap=distance(last,mine);
  if (gap<Math.max(2,Math.min(10,Number(mine.accuracy)||0))) session.fix=last;
  else if (gap<100) session.trail=[...session.trail.slice(-2),{lat:last.lat,lng:last.lng,at:now}];
  else session.trail=[];
  return session;
}
function frame(session,now) {
  if (!session || session.until<=now) return null;
  return {kind:session.kind,seconds:Math.ceil((session.until-now)/1000),pips:session.pips,
    trail:session.trail.filter(p=>now-p.at<trailLife).map(p=>({lat:p.lat,lng:p.lng,alpha:Math.round(75*(1-(now-p.at)/trailLife))/100}))};
}
function projectTrail(effect,project) {
  return (effect?.trail||[]).flatMap((p,i)=>{
    const q=project(p);
    return q ? [{id:i,x:q.x,y:q.y,alpha:p.alpha}] : [];
  });
}
function native(nativePieces,effect) {
  const markers=nativePieces.markers;
  if (!effect) return markers;
  const i=nativePieces.groups.findIndex(g=>g.piece.kind==='self');
  if (i<0) return markers;
  const m=markers[i], content=(m.label?m.label.content+' · ':'')+effect.seconds+'s';
  markers[i]={...m,alpha:effect.kind==='quiet'?.53:1,
    ...(effect.kind==='cloak'?{iconPath:'/assets/board-pieces/fix-cloak.png',rotate:0}:{}),
    label:{...m.label,content,color:'#3A2415',bgColor:'#FFF3D0',anchorX:7,anchorY:5,padding:2,fontSize:10}};
  return markers.concat(effect.trail.map((p,j)=>({id:8101+j,latitude:p.lat,longitude:p.lng,
    iconPath:image('paw'),width:13,height:13,alpha:p.alpha,anchor:{x:.5,y:.5},zIndex:12})));
}
module.exports={inventory,publishedZone,sync,frame,projectTrail,native};
