const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const {build}=require('./build-supply-preview.cjs');
const {distance}=require('./rules');
const {insideClearance}=require('../shared/venue-boundary');
const folder=path.resolve(__dirname,'../../room-tools/pages/supply-preview');
const samples=require(path.join(folder,'samples'));
test('offline waves match the production selector and report ground distances for every roster',async()=>{
 const actual=await build();
 assert.deepEqual(actual,samples);
 for(const venue of actual)for(const layout of venue.scenarios){
  assert.equal(layout.players.length,6);
  if(!venue.sites.length){assert.equal(layout.waves.length,0);continue;}
  assert.equal(layout.waves.length,3);let previous;
  for(const wave of layout.waves){
   const site=venue.sites.find(s=>s.id===wave.siteId);
   assert.ok(insideClearance({...venue,radiusM:venue.venueRadius},site)>=50);
   const nearest=Math.min(...layout.players.map(p=>distance(p,site)));
   assert.ok(Math.abs(nearest-wave.nearest)<1);
   assert.ok(Math.abs(Math.max(0,nearest-50)-wave.edge)<1);
   if(venue.sites.length>1)assert.notEqual(wave.siteId,previous);previous=wave.siteId;
  }
 }
});
test('map and layout selection reset the wave and preserve pan across successive drops',()=>{
 let page,development=true,redirects=0;
 vm.runInNewContext(fs.readFileSync(path.join(folder,'supply-preview.js'),'utf8'),{
  require:n=>n==='./samples'?samples:{enabled:()=>development},Page:p=>page=p,wx:{reLaunch:()=>redirects++}
 });
 page.setData=function(patch){Object.assign(this.data,patch);};
 page.onLoad();assert.equal(page.data.wave,0);assert.equal(page.data.markers.length,7);
 const frame=page.data.fitPoints;
 page.next();assert.equal(page.data.fitPoints,frame);assert.equal(page.data.wave,1);
 page.toggleRoads();assert.equal(page.data.showRoads,false);
 page.changeMap({detail:{value:'2'}});assert.notEqual(page.data.fitPoints,frame);assert.equal(page.data.hasSite,false);
 page.changeMap({detail:{value:'0'}});
 page.changeLayout({detail:{value:'2'}});assert.equal(page.data.wave,0);
 assert.ok(page.data.publicCount>=0);assert.ok(page.data.circles.some(c=>c.radius===50));
 page.next();page.next();page.next();assert.equal(page.data.wave,0);
 development=false;page.onLoad();assert.equal(redirects,1);
});
