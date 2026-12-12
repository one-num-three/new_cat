'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {roadSites} = require('./supply-roads');
const {walkableRoad} = require('../shared/walkable-road');
const {insideClearance} = require('../shared/venue-boundary');
const {wgs84togcj02} = require('../shared/vendor/coordtransform');
const {distance} = require('./rules');
const failFetch = () => {throw Error('unexpected tile request');};
const first = () => 0;

function metresToLine(p, [a,b]) {
  const east = 111320 * Math.cos(p.lat*Math.PI/180);
  const x = (a[0]-p.lng)*east, y = (a[1]-p.lat)*111320;
  const dx = (b[0]-a[0])*east, dy = (b[1]-a[1])*111320;
  const t = Math.max(0,Math.min(1,-(x*dx+y*dy)/(dx*dx+dy*dy||1)));
  return Math.hypot(x+t*dx,y+t*dy);
}

test('public main roads in two bundled areas and overlapping native venues receive spaced 100m roadside circles', async () => {
  for(const [mapId,lat,lng] of [
    ['xuanwu-v4',32.070383,118.785959],['seu-sipailou-v1',32.058373,118.795994]
  ]){
    const venue = {mapId,lat,lng,radiusM:270};
    const lines = require('./organizer/web/venues/'+mapId+'.json').features.filter(f=>f.sidewalk).flatMap(f=>f.rings);
    const links = lines.flatMap(line=>line.slice(1).map((p,i)=>[line[i],p]));
    for(const mode of [mapId,'native-gcj02-v1']){
      const sites = await roadSites({...venue,mapId:mode},failFetch,first);
      assert.ok(sites.length >= 1 && sites.length <= 8,mapId);
      const main=require('./organizer/web/venues/'+mapId+'.json').features.filter(f=>f.mainRoad).flatMap(f=>f.rings).flatMap(line=>line.slice(1).map((p,i)=>[line[i],p]));
      for(const [i,site] of sites.entries()){
        assert.ok(insideClearance(venue,site)>=51);
        const gap=Math.min(...main.map(l=>metresToLine(site,l)));assert.ok(gap>=7.99 && gap<=30.01);
        assert.ok(links.some(link=>metresToLine(site,link)<.2));
        assert.ok(sites.slice(0,i).every(s=>distance(s,site)>34.8));
      }
    }
  }
});

// A tiny self-contained transportation MVT with a 400-unit east/west line.
const tileX=13723,tileY=6695,extent=4096,z=14;
function coordinate(x,y){
  const n=2**z, lng=(tileX+x/extent)/n*360-180;
  const lat=Math.atan(Math.sinh(Math.PI*(1-2*(tileY+y/extent)/n)))*180/Math.PI;
  return wgs84togcj02(lng,lat);
}
async function sampleTile(tags){
  const {default:Pbf}=await import('pbf'),tile=new Pbf();
  const features=Array.isArray(tags)?tags:[{tags}];
  const keys=[...new Set(features.flatMap(f=>Object.keys(f.tags)))];
  const values=[...new Set(features.flatMap(f=>Object.values(f.tags)))];
  tile.writeMessage(3,(_,layer)=>{
    layer.writeVarintField(15,2);layer.writeStringField(1,'transportation');layer.writeVarintField(5,extent);
    for(const feature of features)layer.writeMessage(2,(_,f)=>{
      f.writePackedVarint(2,Object.entries(feature.tags).flatMap(([k,v])=>[keys.indexOf(k),values.indexOf(v)]));
      f.writeVarintField(3,2);f.writePackedVarint(4,feature.geometry||[9,1800*2,2000*2,10,400*2,0]);
    });
    for(const k of keys)layer.writeStringField(3,k);
    for(const v of values)layer.writeMessage(4,(_,p)=>p.writeStringField(1,v));
  });
  return tile.finish();
}

function sidewalkTile(extra=[]){
  return sampleTile([{tags:{class:'path',subclass:'footway',footway:'sidewalk'}},
    {tags:{class:'primary'},geometry:[9,1800*2,2024*2,10,400*2,0]},...extra]);
}
test('outside the bundled maps the tile request uses only public XYZ; road locations return to GCJ-02',async()=>{
  const [lng,lat]=coordinate(2000,2000);
  const venue={mapId:'native-gcj02-v1',lng,lat,radiusM:170};
  const bytes=await sidewalkTile(),calls=[];
  const supply=await roadSites(venue,async xyz=>{calls.push(xyz);return bytes;},first);
  assert.deepEqual(calls,[{z:'14',x:String(tileX),y:String(tileY)}]);
  assert.ok(supply.length>=2);
  for(const p of supply){
    assert.ok(metresToLine(p,[coordinate(1800,2000),coordinate(2200,2000)])<.5);
    assert.ok(insideClearance(venue,p)>=51);
  }
  const blocked=await sampleTile({class:'path',subclass:'footway',access:'no'});
  await assert.rejects(roadSites(venue,async()=>blocked),/SUPPLY_NO_WALKABLE_ROAD/);
  await assert.rejects(roadSites(venue,async()=>Buffer.alloc(0)),/SUPPLY_NO_WALKABLE_ROAD/);
  await assert.rejects(roadSites(venue,async()=>{throw Error('unreachable');}),/SUPPLY_ROADS_UNAVAILABLE/);
});

test('a walking line crossing a surface road does not yield a stop in the intersection',async()=>{
  const bytes=await sidewalkTile([{tags:{class:'primary'},geometry:[9,2000*2,1800*2,10,0,400*2]}]);
  const [lng,lat]=coordinate(2000,2000), crossRoad=[coordinate(2000,1800),coordinate(2000,2200)];
  const venue={mapId:'native-gcj02-v1',lat,lng,radiusM:53};
  await assert.rejects(roadSites(venue,async()=>bytes),/SUPPLY_NO_WALKABLE_ROAD/);
  const sides=await roadSites({...venue,radiusM:170},async()=>bytes,first);
  assert.ok(sides.length>1);
  assert.ok(sides.every(s=>metresToLine(s,crossRoad)>7.99));
});

test('isolated paths, gated residential lanes and sidewalks crossing or too far from main roads cannot receive drops',async()=>{
 const [lng,lat]=coordinate(2000,2000),venue={mapId:'native-gcj02-v1',lat,lng,radiusM:170};
 const walk={class:'path',subclass:'footway',footway:'sidewalk'};
 for(const [w,r,geom] of [
   [walk,{class:'minor'},null],[walk,{class:'motorway'},null],[walk,{class:'secondary',access:'private'},null],
   [{...walk,access:'customers'},{class:'primary'},null],
   [{class:'path',subclass:'footway'},{class:'primary'},null],
   [walk,{class:'primary'},[9,1800*2,2120*2,10,400*2,0]],
   [walk,{class:'primary'},[9,2000*2,1800*2,10,0,400*2]]
 ]){
   const bytes=await sampleTile([{tags:w},{tags:r,geometry:geom||[9,1800*2,2024*2,10,400*2,0]}]);
   await assert.rejects(roadSites(venue,async()=>bytes),/SUPPLY_NO_WALKABLE_ROAD/);
 }
 const fenced=await sidewalkTile([{tags:{class:'fence'},geometry:[9,1750*2,2010*2,10,500*2,0]}]);
 await assert.rejects(roadSites(venue,async()=>fenced),/SUPPLY_NO_WALKABLE_ROAD/);
 await assert.rejects(roadSites({mapId:'seu-jiulonghu-v1',lat:31.883731,lng:118.826225,radiusM:270},failFetch),/SUPPLY_NO_WALKABLE_ROAD/);
});
test('small legal fields can place a full circle between coarse road samples',async()=>{
  const bytes=await sidewalkTile();
  for(let x=1940;x<=2020;x+=3){
    const [lng,lat]=coordinate(x,2000),east=111320*Math.cos(lat*Math.PI/180);
    const boundary=[[-53,-53],[53,-53],[53,53],[-53,53]].map(([dx,dy])=>({lng:lng+dx/east,lat:lat+dy/111320}));
    const venue={lat,lng:lng-35/east,boundary,mapId:'native-gcj02-v1'};
    const [site]=await roadSites(venue,async()=>bytes,first);
    assert.ok(insideClearance(venue,site)>=51);
  }
});

test('a pedestrian path must have space for the circle; unsafe or restricted way tags cannot generate sites',async()=>{
  for(const bad of [{foot:'permit'},{foot:'use_sidepath'},{access:false},{bridge:'yes'},{brunnel:'ford'},{footway:'crossing'},
    {indoor:1},{highway:'motorway'},{highway:'steps'},{highway:'cycleway'}]){
    assert.equal(walkableRoad({highway:'footway',...bad}),false);
  }
  const lat=31.883731,lng=118.826225;
  const boundary=[[-30,-100],[30,-100],[30,100],[-30,100]].map(([x,y])=>({lng:lng+x/(111320*Math.cos(lat*Math.PI/180)),lat:lat+y/111320}));
 await assert.rejects(roadSites({mapId:'seu-jiulonghu-v1',lng,lat,boundary},failFetch),/SUPPLY_NO_WALKABLE_ROAD/);
});
