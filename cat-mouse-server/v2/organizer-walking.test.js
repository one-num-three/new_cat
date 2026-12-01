'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {walkersFor,terrainFor,walkerForMember}=require('./organizer/walking-routes.cjs');
const {decideIntent}=require('./organizer/simulated-motion');
const {outsideDistance}=require('../shared/venue-boundary');
const sites=[
  {mapId:'xuanwu-v4',lat:32.0715232,lng:118.793971,radiusM:145,count:20},
  {mapId:'seu-jiulonghu-v1',lat:31.8877743,lng:118.8192074,radiusM:240,count:10}
];

test('individually added players spawn, walk and resume inside their room polygon',()=>{
  const venue={mapId:'native',lat:31,lng:119};
  const projection=terrainFor({...venue,radiusM:100});
  venue.boundary=[[-20,-20],[100,-20],[100,10],[15,10],[15,85],[-20,85]].map(([x,y])=>projection.coordinate({x,y}));
  const terrain=terrainFor(venue);
  for(let i=0;i<12;i++){
    const seed='native-room:'+i;
    const person=walkerForMember(terrain,seed);
    let metres=0;
    for(let j=0;j<120;j++){
      const next=person.advance(1.5);
      assert.equal(outsideDistance(venue,terrain.coordinate(next)),0);
      metres+=next.metres;
    }
    assert.ok(metres>30);
    const recovered=walkerForMember(terrain,seed,terrain.coordinate(person.position));
    assert.ok(Math.hypot(recovered.position.x-person.position.x,recovered.position.y-person.position.y)<.001);
  }
});

function roadSegments(venue) {
  const east=111320*Math.cos(venue.lat*Math.PI/180);
  const metres=([x,y])=>({x:(x-venue.lng)*east,y:(y-venue.lat)*111320});
  const {features}=require(path.join(__dirname,'organizer/web/venues',venue.mapId+'.json'));
  const result=[];
  for(const f of features.filter(f=>['path','road','artery'].includes(f.k)))for(const line of f.rings){
    for(let i=1;i<line.length;i++){
      const a=metres(line[i-1]),b=metres(line[i]),r=venue.radiusM+10;
      if(Math.min(a.x,b.x)>r||Math.max(a.x,b.x)<-r||Math.min(a.y,b.y)>r||Math.max(a.y,b.y)<-r)continue;
      result.push([a,b]);
    }
  }
  return result;
}
function nearRoad(p,segments) {
  return segments.some(([a,b])=>{
    const x=b.x-a.x,y=b.y-a.y;
    const t=Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
    return Math.hypot(p.x-a.x-x*t,p.y-a.y-y*t)<=6;
  });
}
for(const venue of sites)test(venue.mapId+' simulated pedestrians walk on open ground, slow down, turn and stop',t=>{
  const walkers=walkersFor(venue,venue.count,'walking-regression');
  const ground=terrainFor(venue),roads=roadSegments(venue);
  let samples=0,offRoad=0,rests=0,maxSpeed=0,curves=0;
  const moved=walkers.map(()=>0),headings=walkers.map(()=>null);
  for(let second=0;second<600;second++)walkers.forEach((walker,i)=>{
    const before=walker.position,p=walker.advance(1);
    assert.ok(ground.allows(p),'position outside legal ground');
    assert.ok(Math.hypot(p.x-before.x,p.y-before.y)<=p.metres+1e-6,'discontinuous step');
    assert.ok(p.metres<=2.7);
    moved[i]+=p.metres;maxSpeed=Math.max(maxSpeed,p.metres);
    if(p.metres<.01)rests++;
    if(p.metres>.5){
      const heading=Math.atan2(p.y-before.y,p.x-before.x);
      if(headings[i]!==null){
        const turn=Math.abs(Math.atan2(Math.sin(heading-headings[i]),Math.cos(heading-headings[i])));
        if(turn>.015 && turn<.6)curves++;
      }
      headings[i]=heading;
    }else headings[i]=null;
    if(second%5===0){samples++;if(!nearRoad(p,roads))offRoad++;}
  });
  assert.ok(moved.every(d=>d>160),'a walker was trapped');
  assert.ok(rests>venue.count*8 && curves>venue.count*25);
  assert.ok(offRoad/samples>.18,'simulated positions remain stuck to road centrelines');
  for(const walker of walkers){
    const before=walker.position;assert.deepEqual(walker.advance(0),{...before,metres:0});
    assert.ok(walker.advance(60).metres<8.1,'long gaps cause a catch-up jump');
  }
  t.diagnostic(JSON.stringify({people:venue.count,seconds:600,offRoadPc:Math.round(100*offRoad/samples),restingPersonSeconds:rests,maxMetresPerSecond:+maxSpeed.toFixed(2),curvingSamples:curves}));
});

test('walker chase closes distance and flee increases separation within boundary',()=>{
  const venue={mapId:'native',lat:31,lng:119,radiusM:320};
  const terrain=terrainFor(venue);
  const chaser=walkerForMember(terrain,'chase-bot',{lat:31,lng:119});
  const target=terrain.coordinate({x:140,y:80});
  const startProj=chaser.position;
  const startChaseDist=Math.hypot(140-startProj.x,80-startProj.y);
  for(let i=0;i<24;i++){
    const p=chaser.advance(1.5,{x:140,y:80,mode:'chase'});
    assert.ok(terrain.allows(p));
    assert.equal(outsideDistance(venue,terrain.coordinate(p)),0);
  }
  const endChaseDist=Math.hypot(140-chaser.position.x,80-chaser.position.y);
  assert.ok(endChaseDist<startChaseDist-40,'chaser should close gap toward target');
  assert.ok(target.lat>0);

  const runner=walkerForMember(terrain,'flee-bot',{lat:31,lng:119});
  const threat={x:runner.position.x-10,y:runner.position.y-10};
  const startFleeDist=Math.hypot(runner.position.x-threat.x,runner.position.y-threat.y);
  for(let i=0;i<24;i++){
    const p=runner.advance(1.5,{x:threat.x,y:threat.y,mode:'flee'});
    assert.ok(terrain.allows(p));
    assert.equal(outsideDistance(venue,terrain.coordinate(p)),0);
  }
  const endFleeDist=Math.hypot(runner.position.x-threat.x,runner.position.y-threat.y);
  assert.ok(endFleeDist>startFleeDist+40,'runner should gain distance away from threat');
});

test('decideIntent locks chase/flee within sight, returns null out of sight, and respects cloak',()=>{
  const venue={mapId:'native',lat:31,lng:119,radiusM:600};
  const terrain=terrainFor(venue);
  const now=1_700_000_000_000;
  const entry={revision:1,terrain};
  const cat={id:'cat-1',role:'cat',status:'active'};
  const mouseNear={id:'mouse-1',role:'mouse',status:'active'};
  const mouseFar={id:'mouse-2',role:'mouse',status:'active'};
  const pos=new Map([
    ['cat-1',terrain.coordinate({x:0,y:0})],
    ['mouse-1',terrain.coordinate({x:150,y:0})],
    ['mouse-2',terrain.coordinate({x:420,y:0})]
  ]);
  const service={fresh:(id)=>pos.get(id)||null};
  const room={id:'room-1'};
  const baseMatch={id:'match-1',phase:'CHASING',rulesVersion:'pilot-0.5',participants:[cat,mouseNear,mouseFar]};

  const catChase=decideIntent({member:{id:'cat-1'},part:cat,match:baseMatch,room,entry,service,now});
  assert.equal(catChase?.mode,'chase');
  assert.equal(catChase?.targetId,'mouse-1');

  const mouseFlee=decideIntent({member:{id:'mouse-1'},part:mouseNear,match:baseMatch,room,entry,service,now});
  assert.equal(mouseFlee?.mode,'flee');

  const farMouseFlee=decideIntent({member:{id:'mouse-2'},part:mouseFar,match:{...baseMatch,participants:[cat,mouseFar]},room,entry,service,now});
  assert.equal(farMouseFlee,null);

  const noSightCat=decideIntent({member:{id:'cat-1'},part:cat,match:{...baseMatch,participants:[cat,mouseFar]},room,entry,service,now});
  assert.equal(noSightCat,null);

  const cloakedMatch={
    ...baseMatch,
    endsAt:now+350000,
    supply:{chaseMs:360000,wallets:{'mouse-1':{effectUntil:25000}}}
  };
  const cloakedCat=decideIntent({member:{id:'cat-1'},part:cat,match:cloakedMatch,room,entry,service,now});
  assert.equal(cloakedCat,null,'cloaked mouse should not be detected by bot cat');
});
