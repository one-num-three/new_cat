'use strict';

const path = require('node:path');
const {createHash} = require('node:crypto');

const TAU = 2 * Math.PI;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const between = (random, low, high) => low + random() * (high - low);
const angleTo = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const towards = (p, heading, metres) => ({
  x: p.x + Math.cos(heading) * metres, y: p.y + Math.sin(heading) * metres
});

function randomFor(seed) {
  let value = createHash('sha256').update(seed).digest().readUInt32LE();
  return () => {
    value = (Math.imul(1664525, value) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

function insideRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x) inside = !inside;
  }
  return inside;
}

function distanceToLine(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const ratio = Math.max(0, Math.min(1, ((p.x-a.x)*dx + (p.y-a.y)*dy)/(dx*dx + dy*dy || 1)));
  return Math.hypot(p.x-a.x-ratio*dx, p.y-a.y-ratio*dy);
}

function terrainFor(venue) {
  const known=['xuanwu-v4','seu-jiulonghu-v1','seu-sipailou-v1'].includes(venue.mapId);
  const data=known?require(path.join(__dirname,'web','venues',venue.mapId+'.json')):{features:[]};
  const east = 111320 * Math.cos(venue.lat*Math.PI/180);
  const project=p=>({x:(p.lng-venue.lng)*east,y:(p.lat-venue.lat)*111320});
  const coordinate=p=>({lng:venue.lng+p.x/east,lat:venue.lat+p.y/111320});
  const boundary=venue.boundary?.map(project);
  const radius=boundary?Math.max(...boundary.map(p=>Math.hypot(p.x,p.y))):venue.radiusM*.91;
  const obstacles = [];
  for (const f of data.features) {
    if (!['building', 'water', 'wall', 'stream'].includes(f.k)) continue;
    const rings = f.rings.map(r => r.map(([lng,lat]) => ({x:(lng-venue.lng)*east, y:(lat-venue.lat)*111320})));
    const pts = rings.flat(), xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const box = [Math.min(...xs)-1.5,Math.min(...ys)-1.5,Math.max(...xs)+1.5,Math.max(...ys)+1.5];
    if (box[0] > radius || box[1] > radius || box[2] < -radius || box[3] < -radius) continue;
    obstacles.push({rings, box, area: f.k==='building'||f.k==='water'});
  }
  function allows(p) {
    if (Math.hypot(p.x,p.y) > radius || (boundary && !insideRing(p,boundary))) return false;
    for (const {rings,box,area} of obstacles) {
      if (p.x < box[0] || p.x > box[2] || p.y < box[1] || p.y > box[3]) continue;
      if (area) {
        // GeoJSON interior rings include the walkable islands in Xuanwu Lake.
        if (insideRing(p,rings[0]) && !rings.slice(1).some(ring => insideRing(p,ring))) return false;
      } else {
        for (const ring of rings) for (let i=1;i<ring.length;i++) {
          if (distanceToLine(p,ring[i-1],ring[i]) < 1.5) return false;
        }
      }
    }
    return true;
  }
  return {allows, radius, boundary, project, coordinate};
}

function cubic(a, b, c, d, t) {
  const u = 1-t, w1 = u*u*u, w2 = 3*u*u*t, w3 = 3*u*t*t, w4 = t*t*t;
  return {x:w1*a.x+w2*b.x+w3*c.x+w4*d.x, y:w1*a.y+w2*b.y+w3*c.y+w4*d.y};
}

// Each leg starts tangent to the previous leg. The spacing table gives metres of
// travel independent of render frequency, including on broad, off-road turns.
function legFrom(start, heading, bearing, length, random, legal) {
  const end = towards(start,bearing,length);
  if (!legal(end)) return null;
  const terminal = bearing + between(random,-.8,.8);
  const b = towards(start,heading,length*between(random,.27,.42));
  const c = towards(end,terminal+Math.PI,length*between(random,.22,.4));
  const count = Math.ceil(length*2);
  const points = [start], lengths = [0];
  for(let i=1;i<=count;i++) {
    const p = cubic(start,b,c,end,i/count);
    if (!legal(p)) return null;
    lengths.push(lengths[i-1]+distance(points[i-1],p));
    points.push(p);
  }
  return {points,lengths,total:lengths.at(-1),terminal};
}

function walker(terrain, start, home, random) {
  let position = {...start}, heading = random()*TAU, speed = 0;
  let leg = null, index = 1, travelled = 0, age = 0, rest = 0;
  let pace = 1.25, stopAfter = false, legs = 0;
  const normal = between(random,.95,1.6), phase = random()*TAU;
  const legal = p => terrain.allows(p) && (!home || distance(home,p)<31);
  function currentHeading() {
    if (!leg) return heading;
    const a = leg.points[index-1], b = leg.points[index];
    return a && b ? angleTo(a, b) : heading;
  }
  function desiredAngle(intent) {
    const mode = intent.mode || 'chase';
    return mode === 'flee' || mode === 'scatter'
      ? angleTo(intent, position)
      : angleTo(position, intent);
  }
  function choose(intent) {
    if (intent) {
      const mode = intent.mode || 'chase';
      const desired = desiredAngle(intent);
      const targetDist = mode === 'chase' ? distance(position, intent) : 30;
      if (mode === 'chase' && targetDist < 0.8) return false;
      const tiers = [
        { tries: 16, spread: 0.42, minLen: mode === 'chase' ? Math.min(8, Math.max(2, targetDist)) : 14, maxLen: mode === 'chase' ? Math.min(24, Math.max(8, targetDist)) : 30 },
        { tries: 14, spread: 1.2, minLen: mode === 'chase' ? Math.min(6, Math.max(2, targetDist)) : 10, maxLen: mode === 'chase' ? Math.min(20, Math.max(6, targetDist)) : 24 },
        { tries: 15, spread: Math.PI, minLen: 4, maxLen: 12 }
      ];
      for (const tier of tiers) {
        for (let i = 0; i < tier.tries; i++) {
          const bearing = desired + between(random, -tier.spread, tier.spread);
          const lo = Math.min(tier.minLen, tier.maxLen), hi = Math.max(tier.minLen, tier.maxLen);
          const length = mode === 'chase' ? Math.min(targetDist, between(random, lo, hi)) : between(random, lo, hi);
          if (length < 1.5) continue;
          const initial = tier.spread <= 0.42 ? heading : bearing;
          const candidate = legFrom(position, initial, bearing, length, random, legal);
          if (!candidate) continue;
          leg = { ...candidate, mode }; index = 1; travelled = 0; legs++;
          pace = mode === 'chase' ? between(random, 3.0, 4.1)
            : mode === 'flee' ? between(random, 2.7, 3.7)
            : between(random, 2.2, 3.1);
          stopAfter = false;
          return true;
        }
      }
      return false;
    }
    const aim = heading;
    for(let i=0;i<40;i++) {
      const spread = i<15 ? 1.24 : Math.PI;
      const turn = between(random,-spread,spread);
      const bearing = aim+turn;
      const length = between(random,i<22?13:6,home?30:60);
      // Tight spaces allow a pedestrian to stop and turn on the spot.
      const initial = i<28 ? heading : bearing;
      if (speed>.25 && (i>=28 || Math.abs(angleDiff(bearing,heading))>1.65)) continue;
      const candidate = legFrom(position,initial,bearing,length,random,legal);
      if (!candidate) continue;
      leg={...candidate, mode:null}; index=1; travelled=0; legs++;
      pace = normal*between(random,.83,1.17);
      stopAfter = legs%4===0 || random()<.28;
      return true;
    }
    return false;
  }
  function step(dt,intent) {
    age+=dt;
    if (intent) {
      rest = 0;
      const mode = intent.mode || 'chase';
      if (leg) {
        const remainingNow = leg.total - travelled;
        const drift = Math.abs(angleDiff(currentHeading(), desiredAngle(intent)));
        if (leg.mode !== mode || remainingNow > 24 || drift > 0.65) {
          heading = currentHeading();
          leg = null;
        }
      }
    }
    if(rest>0){rest-=dt;speed=0;return 0;}
    if(!leg && !choose(intent)){
      speed=0;
      if(intent){heading=desiredAngle(intent);return 0;}
      rest=between(random,.5,1.5);heading+=between(random,-1.3,1.3);return 0;
    }
    const remaining = leg.total-travelled;
    const cruise = pace*(1+.07*Math.sin(age*.44+phase)+.035*Math.sin(age*.15+phase));
    const target = stopAfter ? Math.min(cruise, Math.sqrt(Math.max(0,2*.85*remaining))) : cruise;
    speed += Math.max(-.85*dt,Math.min(.78*dt,target-speed));
    const moved=Math.min(remaining,dt*speed);
    travelled+=moved;
    while(index<leg.points.length-1 && leg.lengths[index]<travelled)index++;
    const a=leg.points[index-1],b=leg.points[index];
    const mix=(travelled-leg.lengths[index-1])/(leg.lengths[index]-leg.lengths[index-1]||1);
    position={x:a.x+(b.x-a.x)*mix,y:a.y+(b.y-a.y)*mix};
    if(remaining-moved<1e-6){
      heading=leg.terminal;leg=null;
      if(stopAfter){speed=0;rest=between(random,2,7.5);}
    }
    return moved;
  }
  return {
    get position(){return {...position};},
    advance(seconds,intent) {
      let moved=0;
      // Substeps keep turns and acceleration consistent after an uneven server tick.
      for(let left=Math.min(3,Math.max(0,seconds));left>1e-8;left-=.25) moved+=step(Math.min(.25,left),intent);
      return {...position,metres:moved};
    }
  };
}

function walkersFor(venue,count,seed) {
  const terrain=terrainFor(venue),random=randomFor(seed+':spawn'),origin={x:0,y:0};
  const candidates=[];
  for(let i=0;i<3600;i++){
    const p=towards(origin,random()*TAU,Math.sqrt(random())*terrain.radius*.92);
    if(terrain.allows(p))candidates.push(p);
  }
  const byCentre=[...candidates].sort((a,b)=>distance(a,origin)-distance(b,origin));
  if(byCentre.length<count)throw Error('NO_WALKABLE_GROUND');
  const meeting=byCentre[0],positions=[meeting];
  const companion=byCentre.find(p=>distance(p,meeting)>8&&distance(p,meeting)<20);
  if(count>1)positions.push(companion||meeting);
  while(positions.length<count){
    // A few participants naturally start together. The rest use the wider field.
    const group=positions.length%4===2 && positions.length>3;
    const pool=group?candidates.filter(p=>{const d=distance(p,positions.at(-1));return d>=9&&d<=23;}):candidates;
    const source=pool.length?pool:candidates;
    let picked=null,best=-1;
    for(let i=0;i<(group?8:30);i++){
      const p=source[Math.floor(random()*source.length)];
      const nearest=Math.min(...positions.map(q=>distance(p,q)));
      if(nearest>best){best=nearest;picked=p;}
    }
    positions.push(picked);
  }
  return positions.map((p,i)=>walker(terrain,p,i<2?meeting:null,randomFor(seed+':'+i)));
}

// Added players use the actual room boundary, including custom native-map polygons.
function walkerForMember(terrain, seed, previous) {
  const random=randomFor(seed);
  let start=previous&&terrain.project(previous);
  if(!start || !terrain.allows(start)){
    const xs=terrain.boundary?.map(p=>p.x),ys=terrain.boundary?.map(p=>p.y);
    const left=xs?Math.min(...xs):-terrain.radius,right=xs?Math.max(...xs):terrain.radius;
    const bottom=ys?Math.min(...ys):-terrain.radius,top=ys?Math.max(...ys):terrain.radius;
    start=null;
    for(let i=0;i<512;i++){
      const candidate={x:between(random,left,right),y:between(random,bottom,top)};
      if(terrain.allows(candidate)){start=candidate;break;}
    }
  }
  // An entirely obstructed venue still has its organizer-confirmed meeting point.
  // Stay there until the host selects a venue with ground on which to walk.
  if(!start)return {position:{x:0,y:0},advance:()=>({x:0,y:0,metres:0})};
  return walker(terrain,start,null,random);
}

module.exports={walkersFor,terrainFor,walkerForMember};
