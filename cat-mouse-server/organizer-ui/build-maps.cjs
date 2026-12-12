'use strict';
// 从项目原有的 OSM 场地资料生成浏览器底图，和小程序的位置统一使用 GCJ-02。
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {wgs84togcj02}=require('../../utils/vendor/coordtransform');
const {walkableRoad,roadsideWalk,publicMainRoad,roadsideBarrier,restrictedArea}=require('../shared/walkable-road');
const root=path.resolve(process.argv[2]||path.join(__dirname,'../..'));
const out=path.join(__dirname,'../v2/organizer/web/venues');
const sources={
  'xuanwu-v4':'design/maps/xuanwu-lake/source-v1/region.wgs84.geojson',
  'seu-jiulonghu-v1':'design/maps/seu-campuses-v1/jiulonghu-reference.geojson',
  'seu-sipailou-v1':'design/maps/seu-campuses-v1/sipailou-reference.geojson'
};
function style(type,q,layer){
  if(q.place==='island'||q.place==='islet')return 'island';
  if(q.natural==='water'||layer==='water'||q.water)return 'water';
  if(q.waterway)return 'stream';
  if(q.building||layer==='building')return 'building';
  if(q.highway)return ['footway','path','steps','pedestrian','cycleway'].includes(q.highway)?'path':['primary','secondary','tertiary'].includes(q.highway)?'artery':'road';
  if(q.barrier||layer==='wall')return 'wall';
  if(q.leisure==='pitch'||q.leisure==='track')return 'sport';
  if(q.natural==='wood'||q.landuse==='forest'||q.leisure==='park'||layer==='land'||q.landuse==='grass')return 'green';
  return type==='Polygon'?'land':type==='Point'?'poi':'line';
}
function coord(p){const a=wgs84togcj02(p[0],p[1]);return a.map(n=>Math.round(n*1e6)/1e6);}
fs.mkdirSync(out,{recursive:true});
// The deployed server and the mini program have separate package roots.
// Keep both on the same transform when refreshing the GCJ-02 pedestrian data.
const shared=path.join(__dirname,'../shared');
fs.mkdirSync(path.join(shared,'vendor'),{recursive:true});
for(const file of ['display-wgs84.js','vendor/coordtransform.js','vendor/coordtransform.LICENSE']){
  fs.copyFileSync(path.join(__dirname,'../../utils',file),path.join(shared,file));
}
for(const [id,file] of Object.entries(sources)){
  const buf=fs.readFileSync(path.join(root,file)), features=[];
  for(const f of JSON.parse(buf).features){
    const g=f.geometry,q=f.properties.tags||f.properties,k=style(g.type,q,f.properties.layer);
    const rings=g.type==='Polygon'?g.coordinates:g.type==='LineString'?[g.coordinates]:g.type==='Point'?[[g.coordinates]]:null;
    if(!rings)continue;
    features.push({k,n:q['name:zh-Hans']||q['name:zh']||q.name||'',...(g.type==='LineString'&&walkableRoad(q)?{walkable:true}:{}),...(g.type==='LineString'&&roadsideWalk(q)?{sidewalk:true}:{}),...(g.type==='LineString'&&publicMainRoad(q)?{mainRoad:true}:{}),...(roadsideBarrier(q)?{barrier:true}:{}),...(g.type==='Polygon'&&restrictedArea(q)?{restricted:true}:{}),rings:rings.map(r=>r.map(coord))});
  }
  const rank=['land','green','water','island','sport','building','stream','wall','line','artery','road','path','poi'];
  features.sort((a,b)=>rank.indexOf(a.k)-rank.indexOf(b.k));
  fs.writeFileSync(path.join(out,id+'.json'),JSON.stringify({crs:'gcj02',source:file,sha256:crypto.createHash('sha256').update(buf).digest('hex'),attribution:'© OpenStreetMap contributors · ODbL 1.0',features})+'\n');
}
