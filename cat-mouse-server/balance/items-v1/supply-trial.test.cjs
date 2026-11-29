'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {simulate}=require('./model.cjs'),{distance}=require('../../v2/rules');
const boundary=require('../../../utils/venue-boundary');
test('meter-based overlay closes on itself and tracks 50 m at both latitudes without clue inflation',()=>{
  for(const lat of [32,50]){
    const center={lat,lng:118,radiusM:50},ring=boundary.sample(boundary.outline(center));
    assert.deepEqual(ring[0],ring.at(-1));assert.ok(ring.length>=48);
    for(const p of ring)assert.ok(Math.abs(distance(center,p)-50)<.15);
  }
});
test('repeatable walking campaigns obey the shared budget, inventory cap and use transitions',()=>{
  const scene={nodes:5,spacing:42,seeking:.55},variant={kit:'quiet+cloak',economy:'upfront',zones:'encounter'};
  const first=simulate(531,scene,variant);assert.deepEqual(first,simulate(531,scene,variant));
  let acquired=0,used=0;
  for(let seed=531;seed<560;seed++)for(const p of simulate(seed,scene,variant).players){
    assert.ok(p.awards>=p.uses&&p.awards-p.uses<=1);assert.ok(p.awards<=3);assert.ok(p.spent<=6);
    assert.equal(p.spent,p.tiers.reduce((v,l)=>v+l+1,0));acquired+=p.awards;used+=p.uses;
  }
  assert.ok(acquired>0&&used>0);
});
test('Jiulonghu art and 3D show a separate supply perimeter, withdraw it outside calibration and clear it on hide',()=>{
  const id='seu-jiulonghu-v1',model=require('../../../utils/model-map'),map=require('../../../utils/venue-catalog').get(id);
  const center={lat:31.882368,lng:118.828049,radiusM:50};
  const file=require.resolve('../../../components/venue-art/venue-art.js');
  let definition;
  require('node:vm').runInNewContext(require('node:fs').readFileSync(file,'utf8'),{
    Component:d=>{definition=d;},require:require('node:module').createRequire(file)
  });
  const ui={_alive:true,_fit:{width:390,height:760},data:{imageId:id,src:map.src,sourceWidth:map.width,sourceHeight:map.height,osmReference:true},
    setData(patch){Object.assign(this.data,patch);},triggerEvent(name,status){this.projection=status;}};
  const apply=zone=>{ui.data.geoData={points:[],regions:[],supplyZone:zone};definition.methods._overlays.call(ui);return model.overlay(ui.data.geoData,id);};
  const inside=apply(center);assert.ok(inside.supplyRing.length>=48);assert.ok(ui.data.supplyLines.length>=48);
  assert.equal(inside.regions.length,0);assert.equal(ui.data.overlayRegions.length,0);assert.equal(ui.projection.omittedRegions,0);
  assert.ok(ui.data.supplyLines.every(line=>Number.isFinite(line.width)&&line.width>0));
  const outside=apply({...center,lat:35});assert.equal(outside.supplyRing,undefined);assert.equal(outside.omittedRegions,1);
  assert.equal(ui.data.supplyLines.length,0);assert.equal(ui.projection.omittedRegions,1);
  const hidden=apply(null);assert.equal(hidden.supplyRing,undefined);assert.equal(ui.projection.omittedRegions,0);
});
