'use strict';

const fog = require('./vision-fog');
const ROOT = '/assets/board-pieces/';
const RAD = Math.PI / 180;
const FAR_METRES = 150;
const valid = p => p && Number.isFinite(p.lat) && Math.abs(p.lat) < 85 && Number.isFinite(p.lng) && Math.abs(p.lng) <= 180;

function distance(a,b) {
  if (!valid(a) || !valid(b)) return null;
  const h = Math.sin((b.lat-a.lat)*RAD/2)**2 + Math.cos(a.lat*RAD)*Math.cos(b.lat*RAD)*Math.sin((b.lng-a.lng)*RAD/2)**2;
  return 12742000 * Math.asin(Math.min(1,Math.sqrt(h)));
}
const metres = d => d == null ? '' : d < 1000 ? Math.round(d)+'m' : (d/1000).toFixed(1)+'km';
const bearing = (a,b) => {
  const dl = (b.lng-a.lng)*RAD, la = a.lat*RAD, lb = b.lat*RAD;
  return (Math.atan2(Math.sin(dl)*Math.cos(lb),Math.cos(la)*Math.sin(lb)-Math.sin(la)*Math.cos(lb)*Math.cos(dl))/RAD+360)%360;
};
const hasHeading = n => Number.isFinite(n) && n >= 0 && n < 360;

// Only compare consecutive accepted fixes in this match. Stationary GPS drift
// and old device courses must not turn the compass needle.
function motion(mine, quality, previous, now) {
  if (!valid(mine)) return null;
  const at = mine.receivedAt;
  const heading = hasHeading(mine.heading) ? mine.heading :
    quality && Math.abs(Date.now()-quality.at)<5000 && quality.accepted && hasHeading(quality.heading) ? quality.heading : null;
  if (heading != null) return {fix:mine, heading, since:now};
  if (previous && Number.isFinite(at) && Number.isFinite(previous.fix.receivedAt) && at > previous.fix.receivedAt && at-previous.fix.receivedAt<=15000 &&
      distance(previous.fix,mine) > Math.max(4,mine.accuracy||0,previous.fix.accuracy||0)) {
    return {fix:mine,heading:bearing(previous.fix,mine),since:now};
  }
  if (previous && now-previous.since<=15000) return previous;
  return {fix:mine,heading:null,since:now};
}

function shortName(name, simulated, fallback) {
  const serial = simulated && name.match(/\d{1,2}$/);
  return serial ? serial[0] : Array.from(name.replace(/\s+/g,'')).slice(0,2).join('') || fallback;
}

function person(p,member,myRole,myId,godView,mine,venue,heading,ordinal) {
  const self = p.id === myId && !!mine, enemy = !godView && p.relation === 'enemy';
  const role = p.role || member?.role || (enemy ? (myRole==='cat'?'mouse':'cat') : myRole);
  const roleName = role === 'cat' ? '猫' : '鼠';
  const kind = self ? 'self' : role === 'cat' ? 'cat' : 'mouse';
  const tone = self ? 'self' : enemy ? (role==='mouse'?'enemyMouse':'enemy') : 'ally';
  const name = String(member?.nickname || p.nickname || (self?'本人':roleName+'队成员'));
  const status = member?.status || p.status;
  const presence = p.presence || member?.presence;
  const disconnected = presence==='offline' || presence==='reconnecting';
  const weak = disconnected || p.stale || (Number.isFinite(p.accuracy) && p.accuracy>25);
  const inactive = status==='captured' || status==='left';
  const state = inactive?'out':weak?'weak':enemy?'seen':'active';
  const tag = self?'我':shortName(name,member?.simulated,roleName);
  const relation = self?'本人':godView?'':enemy?(p.visibility==='team'?'队伍共享':'视野内'):'队友';
  const situation = status==='captured'?'已被抓':status==='left'?'已退出':disconnected?'连接中断':p.stale?'定位过期':weak?'定位信号弱':p.masked?(p.maskKind==='quiet'?'静步中':'隐身中'):enemy?'已发现':'活动中';
  const range = self?0:distance(mine,p);
  const reference = !mine && valid(venue)?'集合点':'你';
  const piece = {key:'p/'+p.id,kind,state,name,tag,shared:enemy&&p.visibility==='team',reference,range:metres(range??distance(venue,p)),far:!self && range>FAR_METRES,
    description:[roleName+'队',relation,situation,member?.simulated?'测试模拟':''].filter(Boolean).join(' · '),
    layer:self?90:enemy?60:inactive||weak?30:45,
    chip:!self&&!godView&&!enemy?ordinal%4:-1, heading:self?heading:null};
  return {id:ordinal+1,lat:p.lat,lng:p.lng,tone,label:tag,piece};
}

function scene(snapshot,myId,localQuality,previous,ordinals=new Map()) {
  const {match,venue}=snapshot, referee=!!snapshot.isReferee;
  const activeRound=['HIDING','CHASING','PAUSED'].includes(match.phase);
  const spectator=match.myStatus==='captured' && match.capturedSpectate===true;
  const godView=(referee || spectator) && snapshot.godView===true && activeRound;
  const playing=!referee && match.myStatus==='active' && ['HIDING','CHASING'].includes(match.phase);
  const capturedAntiCheat=!referee && match.myStatus==='captured' && !godView && activeRound;
  const source=godView?snapshot.allPositions:(playing||capturedAntiCheat)?snapshot.visiblePositions:[];
  const members=new Map((snapshot.roster||[]).map(member=>[member.id,member]));
  if(myId && !referee)members.set(myId,{...members.get(myId),status:match.myStatus});
  const visible=(Array.isArray(source)?source:[]).filter(p=>p?.id && valid(p) &&
    (!capturedAntiCheat || p.id===myId || members.get(p.id)?.status==='captured'));
  const mine=referee?null:visible.find(p=>p.id===myId)||null;
  const now=Number.isFinite(snapshot.serverTime)?snapshot.serverTime:Date.now();
  const course=motion(mine,localQuality,previous,now);
  const points=[];
  for(const p of visible){
    if(!ordinals.has(p.id))ordinals.set(p.id,ordinals.size);
    points.push(person(p,members.get(p.id),match.myRole,myId,godView,mine,venue,course?.heading??null,ordinals.get(p.id)));
  }
  if (valid(venue)) {
    const range=metres(distance(mine,venue));
    points.push({id:1000,lat:venue.lat,lng:venue.lng,tone:'venue',label:'集合',
      piece:{key:'venue',kind:'flag',state:'active',tag:range||'集合',name:'集合点',range,description:'本场集合位置',layer:75,far:false,chip:-1}});
  }
  const accuracyRing=mine && mine.accuracy>0 && Number.isFinite(mine.accuracy) ? fog.circle(mine,mine.accuracy) : [];
  const tipRing=course && hasHeading(course.heading)?fog.circle(mine,8):[];
  const headingTip=tipRing.length?tipRing[Math.round(course.heading/(360/tipRing.length))%tipRing.length]:null;
  return {points,mine,godView,course,accuracyRing,headingTip};
}

// Cache rendered pins only. Historical points never enter scene(), fog, range or item rules.
function stalePin(p){
  if(p.piece.lastKnown)return p;
  return {...p,piece:{...p.piece,lastKnown:true,state:'weak',heading:null,shared:false,far:false,range:'',
    description:p.tone==='enemy'?'上次看到的对手位置':'上次确认的位置'}};
}

function rememberPins(snapshot,viewer,roomId,points,previous){
  const m=snapshot.match;
  if(!viewer||!roomId||!m?.id||m.myStatus!=='active'||snapshot.isReferee||snapshot.godView||
      !(['HIDING','CHASING'].includes(m.phase)||m.phase==='PAUSED'&&m.pauseReason==='lost_position'))return null;
  const scope=JSON.stringify([roomId,viewer,m.id,m.myRole]);
  const current=new Map(points.filter(p=>p.piece.kind!=='flag').map(p=>[p.piece.key,p]));
  for(const p of current.values())if(p.tone==='enemy')p.seenAt=Date.now();
  if(previous?.scope===scope){
    const roster=new Map((snapshot.roster||[]).map(p=>[p.id,p]));
    const retained=new Set(snapshot.retainedEnemyIds||[]);
    for(const [key,p] of previous.pins){
      if(current.has(key))continue;
      const id=key.slice(2),member=roster.get(id);
      const ally=p.tone==='ally'&&member?.role===m.myRole&&member.status==='active';
      const opponent=p.tone==='enemy'&&member?.role!==m.myRole&&member?.status==='active'&&retained.has(id)&&Date.now()-p.seenAt<=30000;
      if(id===viewer||ally||opponent){
        const pin=stalePin(p);current.set(key,pin);points.push(pin);
      }
    }
  }
  return {scope,viewer,roomId,pins:current};
}

function sprite(piece, heading=piece.heading, flash=false) {
  if(piece.kind==='self') {
    const suffix=piece.state==='weak'||piece.state==='out'?'-'+piece.state:hasHeading(heading)?'-course':'';
    return ROOT+'fix'+suffix+'.png';
  }
  let stem=piece.kind;
  if(piece.kind!=='flag') {
    if(piece.state!=='active') stem+='-'+piece.state;
    else if(piece.chip>=0) stem+='-'+piece.chip;
    if(flash && piece.state==='seen') stem+='-flash';
    if(piece.shared && piece.state==='seen')stem+='-shared';
  }
  if(piece.far) stem+='-far';
  return ROOT+stem+'.png';
}

// The position dot is centred at the fix. Other pieces sit on their wooden bases.
function geometry(piece) {
  const size=piece.kind==='self'?44:piece.kind==='flag'?32:36;
  const x=piece.kind==='flag'?8/24:0.5, y=piece.kind==='self'?0.5:20/24;
  return {width:size,height:size,anchor:{x,y},left:-size*x,top:-size*y};
}
function screenHeading(origin,tip) {
  return origin && tip && Math.hypot(tip.x-origin.x,tip.y-origin.y)>0.00001 ?
    (Math.atan2(tip.x-origin.x,origin.y-tip.y)/RAD+360)%360 : null;
}

// Keep each representative at an actual fix. Group nearby like pieces first,
// and collect every overlapping hit target so even stacked opponents are reachable.
function layout(points, scale=1) {
  const groups=[];
  // Keep the real fix of the representative. Never count the meeting flag as a player.
  const rank=p=>p.piece.kind==='flag'?0:p.piece.layer;
  const ordered=points.slice().sort((a,b)=>rank(b)-rank(a)||a.piece.key.localeCompare(b.piece.key));
  for(const p of ordered){
    let nearest=null,min=38;
    for(const g of groups){
      const d=Math.hypot(g.x-p.x,g.y-p.y)*scale;
      if(d<min){nearest=g;min=d;}
    }
    if(nearest){
      nearest.keys.push(p.piece.key);
      if(p.piece.kind!=='flag')nearest.count++;
      continue;
    }
    const heading=p.piece.kind==='self' && 'headingTip' in p?screenHeading(p,p.headingTip):p.piece.heading;
    groups.push({...p,...geometry(p.piece),keys:[p.piece.key],count:p.piece.kind==='flag'?0:1,
      sprite:sprite(p.piece,heading),heading:heading??null,
      rotation:p.piece.kind==='self'&&p.piece.state==='active'&&hasHeading(heading)?heading:0});
  }
  for(const g of groups)g.hitKeys=g.keys;
  return groups;
}

function native(points,scale,now,seenAt) {
  const world=256*2**scale;
  const projected=points.map(p=>{
    const sin=Math.sin(p.lat*RAD);
    return {...p,x:world*p.lng/360,y:-world*Math.log((1+sin)/(1-sin))/(4*Math.PI)};
  });
  const groups=layout(projected);
  const markers=groups.map(g=>{
    const p=g.piece, content=g.count>1?'×'+g.count:'';
    const flash=p.state==='seen' && now-(seenAt?.get(p.key)??-Infinity)<800;
    return {id:g.id,latitude:g.lat,longitude:g.lng,iconPath:sprite(p,g.heading,flash),width:g.width,height:g.height,anchor:g.anchor,
      ...(p.kind==='self'?{rotate:g.rotation,title:'我的位置'}:{}),
      zIndex:p.layer,alpha:p.far?0.7:1,...(content?{label:{content,fontSize:10,color:'#3A2415',bgColor:'#FFF0CE',borderWidth:1,borderColor:'#6E482D',
        padding:2,borderRadius:3,anchorX:p.kind==='self'?8:-Array.from(content).length*3-3,anchorY:p.kind==='self'?-14:3,textAlign:'center'}}:{})};
  });
  return {markers,groups};
}

function card(points,keys,selected=keys?.[0]) {
  if(!Array.isArray(keys)||!keys.length) return null;
  const visible=new Map(points.map(p=>[p.piece.key,p.piece]));
  if(!visible.has(selected)) return null;
  const present=keys.filter(key=>visible.has(key)), p=visible.get(selected);
  return {keys:present,index:present.indexOf(selected),key:selected,name:p.name,status:p.description,shared:p.shared,range:p.range,
    sprite:sprite(p,null),position:p.lastKnown?'位置尚未更新':p.kind==='self'?'当前位置':p.range?'距'+(p.reference||'你')+' '+p.range:'等待本人定位'};
}

function guidePoint(fix,name) {
  return {...fix,id:1,tone:'self',label:name,piece:{key:'guide/self',kind:'self',state:fix.accuracy>25?'weak':'active',
    tag:'我',name,description:'本人位置',layer:90,heading:null}};
}

module.exports={scene,rememberPins,stalePin,sprite,geometry,layout,native,card,guidePoint,screenHeading,metres,distance,bearing};
