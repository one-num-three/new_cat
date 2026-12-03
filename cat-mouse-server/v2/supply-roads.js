'use strict';

const {randomInt, randomUUID} = require('node:crypto');
const {insideClearance, outline} = require('../shared/venue-boundary');
const {gcjToWgs} = require('../shared/display-wgs84');
const {wgs84togcj02} = require('../shared/vendor/coordtransform');
const {walkableRoad} = require('../shared/walkable-road');
const {RADIUS} = require('./supply-zones');
const native = require('../shared/native-venue');

const localMaps = ['xuanwu-v4', 'seu-jiulonghu-v1', 'seu-sipailou-v1'];
const TILE_Z = 14;
const N = 2 ** TILE_Z;

const wrapLng=d=>((d+540)%360)-180;
function bounds(points,ref=points[0]) {
  const ds=points.map(p=>wrapLng(p.lng-ref.lng));
  return {
    west: ref.lng+Math.min(...ds), east: ref.lng+Math.max(...ds),
    south: Math.min(...points.map(p => p.lat)), north: Math.max(...points.map(p => p.lat)),
    refLng: ref.lng
  };
}

function closestFraction(x, y, dx, dy) {
  return Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)));
}

function trafficIndex(roads, venue, box, east) {
  // A sidewalk may run alongside a street. Reject points in the street or
  // crossing it. Index short geographic segments so checks stay local.
  const cells = new Map(), bin = 48;
  const west = wrapLng(box.west - venue.lng) * east, eastEdge = wrapLng(box.east - venue.lng) * east;
  const south = (box.south - venue.lat) * 111320, north = (box.north - venue.lat) * 111320;
  for (const {line, buffer} of roads) for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const ax = wrapLng(a[0] - venue.lng) * east, ay = (a[1] - venue.lat) * 111320;
    const dx = wrapLng(b[0] - a[0]) * east, dy = (b[1] - a[1]) * 111320;
    const segment = {ax, ay, dx, dy, buffer};
    const x0 = Math.floor(Math.max(west, ax + Math.min(0, dx) - buffer) / bin);
    const x1 = Math.floor(Math.min(eastEdge, ax + Math.max(0, dx) + buffer) / bin);
    const y0 = Math.floor(Math.max(south, ay + Math.min(0, dy) - buffer) / bin);
    const y1 = Math.floor(Math.min(north, ay + Math.max(0, dy) + buffer) / bin);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const key = x + '/' + y;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(segment);
    }
  }
  return (x,y) => (cells.get(Math.floor(x/bin)+'/'+Math.floor(y/bin)) || []).some(s => {
    const t = closestFraction(x - s.ax, y - s.ay, s.dx, s.dy);
    return Math.hypot(x - s.ax - t*s.dx, y - s.ay - t*s.dy) <= s.buffer;
  });
}

// Interpolate on pedestrian lines in GCJ-02. Binning before sampling avoids a
// bias towards ways with many digitized vertices.
function sampleSites(venue, data, box, pick) {
  const cells = new Map(), east = 111320 * Math.cos(venue.lat * Math.PI / 180);
  const traffic=trafficIndex(data.flatMap(d=>d.traffic),venue,box,east);
  const segments=[];
  function consider(lng, lat) {
    const rel = venue.lng + wrapLng(lng - venue.lng);
    if (rel < box.west || rel > box.east || lat < box.south || lat > box.north) return;
    const x = wrapLng(lng - venue.lng) * east, y = (lat - venue.lat) * 111320;
    const key = Math.floor(x / 16) + '/' + Math.floor(y / 16);
    if (!cells.has(key) && !traffic(x,y) && insideClearance(venue, {lat, lng: wrapLng(lng)}) >= RADIUS + 1) {
      cells.set(key, {lat, lng: wrapLng(lng), x, y});
    }
  }
  for (const line of data.flatMap(d=>d.walks)) {
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const aRel = venue.lng + wrapLng(a[0] - venue.lng), dLng = wrapLng(b[0] - a[0]), bRel = aRel + dLng;
      if (Math.max(aRel, bRel) < box.west || Math.min(aRel, bRel) > box.east ||
          Math.max(a[1], b[1]) < box.south || Math.min(a[1], b[1]) > box.north) continue;
      const dx = dLng, dy = b[1] - a[1];
      const length=Math.hypot(dx * east, dy * 111320);
      segments.push({a,dx,dy,length});
      const t=closestFraction(-wrapLng(a[0]-venue.lng)*east,(venue.lat-a[1])*111320,dx*east,dy*111320);
      consider(a[0]+t*dx,a[1]+t*dy);
      const steps = Math.max(1, Math.ceil(length / 14));
      for (let j = 0; j <= steps; j++) consider(a[0] + dx * j / steps, a[1] + dy * j / steps);
    }
  }
  // A polygon just over 102 m wide can have only a few metres of usable road.
  // Subdivide only when the midpoint could reach the required clearance within
  // half a segment. Keep the first feasible spot if the coarse pass found none.
  function refine(s, lo, hi){
    const t=(lo+hi)/2,half=s.length*(hi-lo)/2,lng=s.a[0]+s.dx*t,lat=s.a[1]+s.dy*t;
    if(insideClearance(venue,{lat,lng:wrapLng(lng)})+half<RADIUS+1)return false;
    consider(lng,lat);
    return cells.size>0 || (half>.25 && (refine(s,lo,t)||refine(s,t,hi)));
  }
  if(!cells.size)segments.some(s=>refine(s,0,1));
  const pool = [...cells.values()], selected = [];
  while (pool.length && selected.length < 8) {
    const index = pick(pool.length), candidate = pool[index];
    pool[index] = pool.at(-1);
    pool.pop();
    if (selected.every(p => Math.hypot(candidate.x - p.x, candidate.y - p.y) >= 35)) selected.push(candidate);
  }
  return selected.map(({lat, lng}) => ({lat, lng, id: randomUUID()}));
}

function tileAt(p) {
  const latitude = p.lat * Math.PI / 180;
  return {
    x: Math.max(0, Math.min(N - 1, Math.floor((p.lng + 180) / 360 * N))),
    y: Math.max(0, Math.min(N - 1, Math.floor((1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2 * N)))
  };
}

function venueTiles(venue, box) {
  // Bound requests even for very large custom polygons. Typical fields need 1–4 tiles.
  const corners = [[box.west, box.south], [box.east, box.north], [box.east, box.south], [box.west, box.north]];
  const project = p => {
    const wgs = gcjToWgs({ lat: p.lat, lng: wrapLng(p.lng) }, 'gcj02');
    if (!wgs) throw Error('SUPPLY_NO_WALKABLE_ROAD');
    return tileAt(wgs);
  };
  const tiles = corners.map(([lng, lat]) => project({lng, lat})), center = project(venue);
  const unwrapTileX = x => { let dx = x - center.x; if (dx > N / 2) dx -= N; else if (dx < -N / 2) dx += N; return center.x + dx; };
  const xs = tiles.map(t => unwrapTileX(t.x));
  const minX = Math.max(center.x - 2, Math.min(...xs));
  const maxX = Math.min(center.x + 2, Math.max(...xs));
  const minY = Math.max(center.y - 2, Math.min(...tiles.map(t => t.y)));
  const maxY = Math.min(center.y + 2, Math.max(...tiles.map(t => t.y)));
  const ordered = [];
  for (let x = minX; x <= maxX; x++) for (let y = minY; y <= maxY; y++) ordered.push({x: ((x % N) + N) % N, y, d: Math.hypot(x - center.x, y - center.y)});
  return ordered.sort((a,b) => a.d - b.d).slice(0, 9).map(({x, y}) => ({x, y}));
}

async function tileRoads(getTile, {x, y}) {
  const bytes = await getTile({z: String(TILE_Z), x: String(x), y: String(y)});
  const result={walks:[],traffic:[]};
  if (!bytes.length) return result;
  const [{VectorTile}, {default: Pbf}] = await Promise.all([import('@mapbox/vector-tile'), import('pbf')]);
  const roads = new VectorTile(new Pbf(bytes)).layers.transportation;
  for (let i = 0; roads && i < roads.length; i++) {
    const f = roads.feature(i), p = f.properties;
    if (f.type !== 2) continue;
    const walk=p.class==='path' && walkableRoad(p,p.subclass);
    const major=['motorway','trunk','primary','secondary','tertiary'].includes(p.class);
    const traffic=(!p.brunnel && (major||['minor','service','track','rail','transit','busway'].includes(p.class)));
    if(!walk&&!traffic)continue;
    const g = f.toGeoJSON(x, y, TILE_Z).geometry;
    for (const line of g.type === 'LineString' ? [g.coordinates] : g.coordinates) {
      const coords=line.map(([lng, lat]) => wgs84togcj02(lng, lat));
      if(walk)result.walks.push(coords);
      else result.traffic.push({line:coords,buffer:major?8:4});
    }
  }
  return result;
}

async function roadSites(venue, getTile, pick = randomInt) {
  const box = bounds(outline(venue), venue);
  const local = venue.mapId === native.id ? localMaps : localMaps.filter(id => id === (venue.mapId || localMaps[0]));
  const maps = local.map(id => {
    const {features}=require('./organizer/web/venues/' + id + '.json');
    return {walks:features.filter(f=>f.walkable).flatMap(f=>f.rings),
      traffic:features.filter(f=>!f.walkable&&['artery','road'].includes(f.k))
        .flatMap(f=>f.rings.map(line=>({line,buffer:f.k==='artery'?8:4})))};
  });
  const sites = sampleSites(venue, maps, box, pick);
  if (sites.length) return sites;
  if (venue.mapId === native.id) {
    const tiles = venueTiles(venue, box);
    const reads = await Promise.allSettled(tiles.map(t => tileRoads(getTile, t)));
    const available = reads.filter(r=>r.status==='fulfilled').map(r=>r.value);
    const onlineSites = sampleSites(venue, available, box, pick);
    if (onlineSites.length) return onlineSites;
    if (reads.some(r => r.status === 'rejected')) throw Error('SUPPLY_ROADS_UNAVAILABLE');
  }
  throw Error('SUPPLY_NO_WALKABLE_ROAD');
}

module.exports = {roadSites};
