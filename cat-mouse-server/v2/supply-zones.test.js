'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const supply=require('./supply-zones'),{rangeSight,makeClue}=require('./visibility'),{TEAM_RANGE_VISION}=require('./rules');
const xy=(x=0,y=0)=>({lat:32+y/111195,lng:118+x/(111195*Math.cos(32*Math.PI/180))});
const cat={id:'c',role:'cat',status:'active'},mouse={id:'m',role:'mouse',status:'active'};
const site=(id,x,y)=>({id,...xy(x,y)});
const sites=[site('west',-125,0),site('east',125,0),site('away',0,250)];
const fix=(t,x=0,y=0,accuracy=5)=>({...xy(x,y),accuracy,receivedAt:t,sampledAt:t});
function match(){
  const m={id:'round',phase:'CHASING',endsAt:360000,participants:[cat,mouse],supply:supply.begin({sites:[site('center',0,0)]},360000)};
  supply.rotate(m,new Map(),0);return m;
}
test('survey verifies consent, current high-quality fix, full circle clearance and separation',()=>{
  const venue={...xy(),radiusM:200},config={enabled:false,sites:[]},add={action:'addHere',walkableConfirmed:true};
  const edit=(cmd,p=fix(10000))=>supply.edit(config,cmd,venue,p,10000);
  assert.throws(()=>edit({action:'enable'}),/SUPPLY_NO_WALKABLE_ROAD/);
  assert.throws(()=>edit({action:'addHere'}),/CONFIRM_WALKABLE/);
  for(const p of [null,fix(4999),fix(10000,0,0,150.01),fix(10000,0,0,-1)])assert.throws(()=>edit(add,p),/SITE_FIX_REQUIRED/);
  assert.throws(()=>edit(add,fix(10000,150)),/SUPPLY_EDGE/);
  edit(add,fix(10000,0,0,150));assert.throws(()=>edit(add,fix(10000,34)),/SUPPLY_SITES_CLOSE/);
  for(const x of [-140,-100,-60,40,80,120])edit(add,fix(10000,x));
  edit(add,fix(10000,0,100));assert.throws(()=>edit(add,fix(10000,0,-100)),/SUPPLY_SITE_LIMIT/);
  edit({action:'enable'});for(const s of [...config.sites])edit({action:'remove',siteId:s.id});
  assert.equal(config.enabled,false);assert.equal(config.sites.length,0);
});
test('concave field rejects a center near an indentation or outside the walkable polygon',()=>{
  const boundary=[[-180,-180],[180,-180],[180,180],[60,180],[60,0],[-60,0],[-60,180],[-180,180]].map(([x,y])=>xy(x,y));
  const add=p=>supply.edit({sites:[]},{action:'addHere',walkableConfirmed:true},{...xy(0,-100),boundary},p,10);
  assert.throws(()=>add(fix(10,0,70)),/SUPPLY_EDGE/);assert.throws(()=>add(fix(10,0,-20)),/SUPPLY_EDGE/);
  assert.doesNotThrow(()=>add(fix(10,0,-80)));
});
test('waves rotate among accessible candidates; hidden or captured players cannot influence scoring',()=>{
  const m=match(),positions=new Map([['c',xy(-85)],['m',xy(85)]]);
  const observations=supply.publicObservers(m,positions,0);
  assert.deepEqual([0,1,2].map(i=>supply.chooseSite(sites,observations,i,null,()=>0).id),['away','away','away']);
  assert.notEqual(supply.chooseSite(sites,observations,1,'west',()=>0).id,'west');
  positions.set('m',xy(400));assert.deepEqual(supply.publicObservers(m,positions,1),[]);
  positions.set('m',xy(10));m.supply.wallets.m={effectUntil:3000};assert.deepEqual(supply.publicObservers(m,positions,2000),[]);
  m.participants=[cat,{...mouse,status:'captured'}];assert.deepEqual(supply.publicObservers(m,positions,4000),[]);
  assert.equal(supply.chooseSite([sites[0]],[],1,sites[0].id,()=>0).id,sites[0].id);
});
test('placement prefers a modest walk, with nearest available distance bands on small and large fields',()=>{
 const players=[{role:'cat',...xy(0)},{role:'mouse',...xy(0)}];
 const pick=(xs)=>supply.chooseSite(xs.map(x=>site(String(x),x,0)),players,0,null,()=>0).id;
 assert.equal(pick([20,185,700]),'185');
 assert.equal(pick([20,70,100]),'100');
 assert.equal(pick([350,550,750]),'350');
});
test('when available a nonoverlapping site is preferred over the previous neighborhood',()=>{
  const bank=[site('old',0,0),site('near',65,0),site('other',205,0)];
  assert.equal(supply.chooseSite(bank,[],1,'old',()=>0).id,'other');
});
test('site scoring respects custom sight radii and disabled sharing',()=>{
  const m=match(),positions=new Map([['c',xy(0)],['m',xy(140)]]);
  m.vision={...TEAM_RANGE_VISION,catM:100,mouseM:200};
  assert.deepEqual(supply.publicObservers(m,positions,0),[]);
  positions.set('m',xy(50));assert.equal(supply.publicObservers(m,positions,0).length,2);
  m.vision.mouseTeamShare=false;assert.deepEqual(supply.publicObservers(m,positions,0),[]);
});
test('distinct fixes and both clocks must cover ten seconds, replays and bursts cannot advance',()=>{
  const m=match();let s=null;
  const push=(now,time=now)=>s=supply.observe(m,'m',{...fix(now),sampledAt:time},s);
  push(0);push(4000);push(8000);push(9999);assert.equal(s.confirmedMs,9999);
  push(10000,9999);assert.equal(s.confirmedMs,9999);push(10001,10000);assert.equal(s.confirmedMs,10000);
  s=null;push(500,0);push(1000,4000);assert.equal(s.confirmedMs,500);
  push(1000,5000);assert.equal(s.confirmedMs,500);
});
test('an overlapping replacement resets standing time while an already claimed charge stays spent this wave',()=>{
 const m=match();let stay=supply.observe(m,'m',fix(0));
 stay=supply.observe(m,'m',fix(4000),stay);assert.equal(stay.confirmedMs,4000);
 const old=m.supply.zone.dropId;
 m.supply.sites=[site('other',35,0)];supply.rotate(m,new Map(),4500,()=>0);
 assert.notEqual(m.supply.zone.dropId,old);
 assert.equal(supply.observe(m,'m',fix(5000),stay).confirmedMs,0);
 assert.equal(supply.grant(m,'m'),true);
 supply.use(m,mouse,1,6000,0);
 supply.rotate(m,new Map(),7000,()=>0);
 assert.equal(supply.observe(m,'m',fix(7000)),null);
 assert.equal(supply.grant(m,'m'),false);
});
test('uncertainty, leaving the circle, walking, gaps, pause and a new wave reset the dwell',()=>{
  const m=match();const start=supply.observe(m,'m',fix(0));
  const mid=supply.observe(m,'m',fix(4000),start);
  assert.equal(supply.observe(m,'m',fix(8000,50.1,0,150),mid),null);
  assert.equal(supply.observe(m,'m',fix(8000,0,0,151),mid),null);
  assert.equal(supply.observe(m,'m',{...fix(11000),sampledAt:4000},mid),null);
  assert.equal(supply.observe(m,'m',fix(9001),mid).confirmedMs,0);
  assert.equal(supply.observe(m,'m',fix(8000,17),mid).confirmedMs,0);
  m.trackSegment=1;assert.equal(supply.observe(m,'m',fix(8000),mid).confirmedMs,0);
  supply.rotate(m,new Map(),120000);assert.equal(supply.observe(m,'m',{...fix(120000),sampledAt:119999},mid),null);
  assert.equal(supply.observe(m,'m',fix(120000),mid).confirmedMs,0);
});
test('a straight 1.4 m/s walk through the zone with good fixes does not count as standing ten seconds',()=>{
  const m=match();let stay=null;
  for(let t=0;t<=20000;t+=2000){stay=supply.observe(m,'m',fix(t,t*.0014),stay);assert.ok(stay.confirmedMs<10000);}
});
test('150m accuracy can earn after ten seconds inside the measured 50m circle; outside never accumulates dwell',()=>{
  const m=match();let stay=null;
  for(const t of [0,4000,8000,10000]){
    assert.equal(supply.observe(m,'m',fix(t,50.2,0,150),null),null);
    stay=supply.observe(m,'m',fix(t,49.8,0,150),stay);
  }
  assert.equal(stay.confirmedMs,supply.DWELL);
});
test('a supply circle is only disclosed on a confirmed inside fix and private views contain no site lists',()=>{
  const m=match();
  for(const p of [undefined,fix(0,50.1),fix(0,0,0,151),{...fix(0),supplyInvalidAt:1}])
    assert.equal(supply.privateView(m,cat,p,0).zone,null);
  assert.equal(supply.privateView(m,cat,fix(0),5001).zone,null);
  const view=supply.privateView(m,mouse,fix(20,49,0,150),20);
  assert.deepEqual(Object.keys(view.zone).sort(),['lat','lng','radiusM','remainingMs','window']);
  assert.equal(view.zone.radiusM,50);assert.equal(view.sites,undefined);assert.equal(view.wallets,undefined);
  assert.equal(supply.privateView(m,{...cat,status:'captured'},fix(0),0),null);
  m.phase='PAUSED';assert.equal(supply.privateView(m,mouse,fix(0),0),null);
});
test('tiers charge once, cap inventory, honor chase clock and leave same-team views intact',()=>{
  for(const [p,durations] of [[cat,[12,20,26]],[mouse,[16,26,34]]])for(const level of [1,2,3]){
    const m=match();assert.throws(()=>supply.use(m,p,level,0),/SUPPLY_EMPTY/);
    assert.equal(supply.grant(m,p.id),true);assert.equal(supply.grant(m,p.id),false);
    assert.throws(()=>supply.use(m,{...p,status:'captured'},level,1),/FORBIDDEN/);
    assert.equal(supply.use(m,p,level,0).points,5-level);
    assert.equal(supply.privateView(m,p,fix(1),1).effectLevel,level);
    assert.equal(supply.privateView(m,p,fix(1),durations[level-1]*1000).effectLevel,null);
    assert.equal(supply.masked(m,p.id,durations[level-1]*1000-1),true);
    assert.equal(supply.masked(m,p.id,durations[level-1]*1000),false);
    assert.equal(supply.grant(m,p.id),false);
    m.supply.zone.window++;assert.equal(supply.grant(m,p.id),true);
    assert.throws(()=>supply.use(m,p,1,20000),/SUPPLY_COOLDOWN/);
    assert.throws(()=>supply.use(m,p,1,m.endsAt),/SUPPLY_UNAVAILABLE/);
    if(level===3)assert.throws(()=>supply.use(m,p,3,120000),/SUPPLY_POINTS/);
    assert.throws(()=>supply.use(m,p,4,120000),/INVALID_CONFIG/);
    m.phase='PAUSED';m.remainingMs=355000;assert.throws(()=>supply.use(m,p,1,1000000),/SUPPLY_UNAVAILABLE/);
    m.phase='CHASING';m.endsAt=1355000;assert.equal(supply.masked(m,p.id,1000000),true);
  }
});
test('opponent mask takes priority over shared exact, local haptics and anonymous far clues',()=>{
  const m=match(),p=new Map([['c',xy(0)],['m',xy(20)]]);
  for(const who of [mouse,cat]){supply.grant(m,who.id);supply.use(m,who,1,0);}
  for(const who of [mouse,cat])assert.deepEqual(rangeSight(m,who,p,1,TEAM_RANGE_VISION),{exact:[],intel:[],nearby:false});
  p.set('m',xy(400));m.intel=[makeClue('m',p.get('m'),0,30000)];
  assert.deepEqual(rangeSight(m,cat,p,100,TEAM_RANGE_VISION).intel,[]);
  assert.deepEqual(rangeSight(m,cat,p,16000,TEAM_RANGE_VISION),{exact:[],intel:[],nearby:false});
  p.set('m',xy(20));
  assert.deepEqual(rangeSight(m,cat,p,16000,TEAM_RANGE_VISION).exact.map(v=>v.id),['m']);
});

test('desktop and player supply windows keep elapsed chase time across extensions and pauses',()=>{
 const m=match(),now=40000;
 const before=supply.fieldZone(m,now);assert.equal(before.closesAt,120000);
 m.extendedMs=600000;m.endsAt+=600000;
 assert.deepEqual(supply.fieldZone(m,now),before);
 assert.equal(supply.privateView(m,mouse,fix(now),now).zone.remainingMs,before.closesAt-now);
 m.phase='PAUSED';assert.equal(supply.fieldZone(m,now),null);
 m.phase='CHASING';m.endsAt+=15000;
 assert.equal(supply.fieldZone(m,now+15000).closesAt,before.closesAt+15000);
 m.phase='CANCELLED';assert.equal(supply.fieldZone(m,now),null);
});

test('the public map contains just the current wave and closes exactly at the window or match deadline',()=>{
 const m=match(),z=m.supply.zone;
 for(const phase of ['LOBBY','HIDING','PAUSED','FINISHED','CANCELLED'])assert.equal(supply.fieldZone({...m,phase},1000),null);
 assert.equal(supply.fieldZone(null,0),null);
 assert.equal(supply.fieldZone({...m,supply:null},1000),null);
 assert.equal(supply.fieldZone({...m,supply:{...m.supply,zone:null}},1000),null);
 assert.equal(supply.fieldZone({...m,supply:{...m.supply,zone:{...z,openedAt:1001}}},1000),null);
 assert.equal(supply.fieldZone({...m,supply:{...m.supply,zone:{...z,window:1}}},1000),null);
 assert.ok(supply.fieldZone(m,119999));assert.equal(supply.fieldZone(m,120000),null);
 assert.equal(supply.fieldZone(m,m.endsAt),null);
});
