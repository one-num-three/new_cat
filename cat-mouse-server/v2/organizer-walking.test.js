'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {walkersFor,terrainFor}=require('./organizer/walking-routes.cjs');
const sites=[
  {mapId:'xuanwu-v4',lat:32.0715232,lng:118.793971,radiusM:145,count:20},
  {mapId:'seu-jiulonghu-v1',lat:31.8877743,lng:118.8192074,radiusM:240,count:10}
];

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
