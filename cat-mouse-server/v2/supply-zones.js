'use strict';
const {randomUUID, randomInt} = require('node:crypto');
const {distance, visionFor, TEAM_RANGE_VISION, acceptsAccuracy} = require('./rules');
const {insideClearance} = require('../shared/venue-boundary');

const VERSION = 'supply-v1';
const RADIUS = 50, DWELL = 10000, MAX_GAP = 5000, WINDOW = 120000, COOLDOWN = 45000;
const ITEMS = {
  cat: {kind:'quiet', seconds:[12,20,26]},
  mouse: {kind:'cloak', seconds:[16,26,34]},
};
const initialWallet = () => ({points:6, held:false, lastWindow:-1, uses:0, effectUntil:0, readyAt:0});
const walletOf = (m,id) => m.supply.wallets[id] || initialWallet();
const clock = (m,now) => Math.max(0,m.supply.chaseMs + (m.extendedMs || 0) - (m.phase === 'PAUSED' ? m.remainingMs : m.endsAt - now));
const reject = code => { throw Object.assign(new Error(code),{code}); };

function edit(config, input, venue, fix, now) {
  if (input.action === 'addHere') {
    if (input.walkableConfirmed !== true) reject('CONFIRM_WALKABLE');
    if (!fix || now-fix.sampledAt>MAX_GAP || !acceptsAccuracy(fix.accuracy)) reject('SITE_FIX_REQUIRED');
    if (insideClearance(venue,fix)<RADIUS+1) reject('SUPPLY_EDGE');
    if (config.sites.length>=8) reject('SUPPLY_SITE_LIMIT');
    if (config.sites.some(s=>distance(s,fix)<35)) reject('SUPPLY_SITES_CLOSE');
    config.sites.push({id:randomUUID(),lat:fix.lat,lng:fix.lng});
  } else if (input.action === 'remove') {
    if (!config.sites.some(s=>s.id===input.siteId)) reject('SUPPLY_SITE_MISSING');
    config.sites=config.sites.filter(s=>s.id!==input.siteId);
    if (!config.sites.length) config.enabled=false;
  } else {
    if (input.action==='enable' && !config.sites.length) reject('SUPPLY_NO_WALKABLE_ROAD');
    config.enabled=input.action==='enable';
  }
}
function begin(config,chaseMs) {
  return {version:VERSION,chaseMs,sites:structuredClone(config.sites),zone:null,wallets:{}};
}
function masked(m,id,now) {
  return !!m.supply && m.phase==='CHASING' && (m.supply.wallets[id]?.effectUntil||0)>clock(m,now);
}
// A public circle must not encode a private enemy fix. Only score positions already
// disclosed to both teams. A mutually visible pair is a conservative subset.
function publicObservers(m,positions,now) {
  const vision=m.vision||visionFor(m.rulesVersion)||TEAM_RANGE_VISION;
  if(!(vision.catTeamShare??vision.teamShare)||!(vision.mouseTeamShare??vision.teamShare)) return [];
  const sharedRadius=Math.min(vision.catM,vision.mouseM);
  const known=m.participants.filter(p=>p.status==='active' && positions.has(p.id) && !masked(m,p.id,now));
  const shared=new Set(),cats=known.filter(p=>p.role==='cat'),mice=known.filter(p=>p.role==='mouse');
  for(const cat of cats) for(const mouse of mice) {
    if(distance(positions.get(cat.id),positions.get(mouse.id))<=sharedRadius) {shared.add(cat);shared.add(mouse);}
  }
  return Array.from(shared,p=>({role:p.role,lat:positions.get(p.id).lat,lng:positions.get(p.id).lng}));
}
function chooseSite(sites, observations, window, previous, pick=randomInt) {
  const last=sites.find(s=>s.id===previous);
  const others=sites.length>1 ? sites.filter(s=>s.id!==previous) : sites;
  const separate=last?others.filter(s=>distance(s,last)>=2*RADIUS):[];
  const choices=separate.length?separate:others;
  let best=-Infinity, tied=[];
  for(const site of choices) {
    let cat=Infinity, mouse=Infinity;
    for(const p of observations) {
      const band=Math.min(40,Math.floor(distance(site,p)/25));
      if(p.role==='cat') cat=Math.min(cat,band); else mouse=Math.min(mouse,band);
    }
    let score=0;
    if(Number.isFinite(cat)&&Number.isFinite(mouse)) {
      score=window%3===0 ? Math.min(cat,mouse) : window%3===1 ? mouse-cat : cat-mouse;
    }
    if(score>best){best=score;tied=[site];} else if(score===best)tied.push(site);
  }
  return tied[pick(tied.length)];
}
function windowDue(m,now) {
  return !!m.supply && m.phase==='CHASING' && now<m.endsAt &&
    m.supply.zone?.window!==Math.floor(clock(m,now)/WINDOW);
}
function rotate(m,positions,now,pick=randomInt) {
  const window=Math.floor(clock(m,now)/WINDOW);
  const site=chooseSite(m.supply.sites,publicObservers(m,positions,now),window,m.supply.zone?.siteId,pick);
  m.supply.zone={window,siteId:site.id,lat:site.lat,lng:site.lng,openedAt:now};
}
function key(m) { return [m.id,m.trackSegment||0,m.supply.zone.window].join('/'); }
function canEarn(wallet,window) { return !wallet.held && wallet.points>=2 && wallet.lastWindow!==window; }
function discoverable(zone,point,now) {
  return !!zone && !!point && !point.supplyInvalidAt && point.sampledAt>=zone.openedAt && now-point.sampledAt<=MAX_GAP &&
    acceptsAccuracy(point.accuracy) && distance(zone,point)<=RADIUS;
}
// Evidence never leaves the current process. Only the award and wallet commit to storage.
function observe(m,actor,point,previous) {
  const zone=m.supply.zone;
  if(!zone || !canEarn(walletOf(m,actor),zone.window))return null;
  const now=point.receivedAt;
  if(!discoverable(zone,point,now))return null;
  const stayKey=key(m);
  const restart=()=>({key:stayKey,anchor:{lat:point.lat,lng:point.lng,accuracy:point.accuracy},confirmedMs:0,
    last:now,sample:point.sampledAt});
  if(!previous || previous.key!==stayKey)return restart();
  if(point.sampledAt<=previous.sample || now<=previous.last)return previous;
  const dt=now-previous.last, ds=point.sampledAt-previous.sample;
  // Small uncertainty needs less drift allowance. Cap it below 10 seconds of ordinary walking.
  const drift=Math.max(8,Math.min(12,.8*(previous.anchor.accuracy+point.accuracy)));
  if(dt>MAX_GAP || ds>MAX_GAP || distance(previous.anchor,point)>drift)return restart();
  return {...previous,last:now,sample:point.sampledAt,confirmedMs:Math.min(DWELL,previous.confirmedMs+Math.min(dt,ds))};
}
function grant(m,actor) {
  const wallet=walletOf(m,actor),window=m.supply.zone.window;
  if(!canEarn(wallet,window))return false;
  m.supply.wallets[actor]={...wallet,held:true,lastWindow:window};
  return true;
}
async function award(db,m,actor) {
  const wallet=walletOf(m,actor), window=m.supply.zone.window;
  if(!canEarn(wallet,window))return false;
  const row=await db.query('INSERT INTO supply_awards (match_id,actor_id,window_no) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING window_no',[m.id,actor,window]);
  return row.rows.length>0&&grant(m,actor);
}
function use(m,p,level,now,chargeWindow) {
  if(!m?.supply || m.phase!=='CHASING' || now>=m.endsAt)reject('SUPPLY_UNAVAILABLE');
  if(p?.status!=='active' || !ITEMS[p.role])reject('FORBIDDEN');
  if(!Number.isInteger(level)||level<1||level>3)reject('INVALID_CONFIG');
  const wallet=walletOf(m,p.id), elapsed=clock(m,now), cost=level+1;
  if(!wallet.held)reject('SUPPLY_EMPTY');
  if(chargeWindow!==undefined&&chargeWindow!==wallet.lastWindow)reject('SUPPLY_CHANGED');
  if(wallet.readyAt>elapsed)reject('SUPPLY_COOLDOWN');
  if(wallet.points<cost)reject('SUPPLY_POINTS');
  const effectUntil=elapsed+ITEMS[p.role].seconds[level-1]*1000;
  m.supply.wallets[p.id]={...wallet,held:false,uses:wallet.uses+1,points:wallet.points-cost,
    effectLevel:level,effectUntil,readyAt:effectUntil+COOLDOWN};
  return {matchId:m.id,kind:ITEMS[p.role].kind,level,points:wallet.points-cost};
}
function fieldZone(m,now) {
  const z=m?.supply?.zone;
  if(!z||m.phase!=='CHASING'||now>=m.endsAt||z.openedAt>now||z.window!==Math.floor(clock(m,now)/WINDOW))return null;
  const remaining=Math.min(m.endsAt-now,(z.window+1)*WINDOW-clock(m,now));
  return remaining>0?{lat:z.lat,lng:z.lng,radiusM:RADIUS,openedAt:z.openedAt,closesAt:now+remaining}:null;
}
function privateView(m,me,fix,now) {
  if(!m?.supply || me?.status!=='active' || !['HIDING','CHASING'].includes(m.phase))return null;
  const w=walletOf(m,me.id), chase=m.phase==='CHASING', elapsed=chase?clock(m,now):0;
  const zone=fieldZone(m,now),z=zone?m.supply.zone:null, stay=fix?.supplyStay;
  const visible=discoverable(z,fix,now);
  const inProgress=visible && stay?.key===key(m) && now-stay.last<=MAX_GAP;
  return {version:VERSION,kind:ITEMS[me.role].kind,points:w.points,held:w.held,chargeWindow:w.held?w.lastWindow:null,
    effectLevel:chase && now<m.endsAt && w.effectUntil>elapsed && Number.isInteger(w.effectLevel) ? w.effectLevel : null,
    effectMs:Math.min(Math.max(0,w.effectUntil-elapsed),Math.max(0,m.endsAt-now)),
    cooldownMs:Math.max(0,w.readyAt-elapsed),inZone:!!inProgress,confirmedMs:inProgress?stay.confirmedMs:0,
    claimedThisWindow:!!z&&w.lastWindow===z.window,seconds:ITEMS[me.role].seconds,
    zone:visible?{window:z.window,lat:z.lat,lng:z.lng,radiusM:RADIUS,remainingMs:zone.closesAt-now}:null};
}
module.exports={VERSION,RADIUS,DWELL,WINDOW,MAX_GAP,edit,begin,masked,publicObservers,
  chooseSite,windowDue,rotate,observe,grant,award,use,privateView,fieldZone};
