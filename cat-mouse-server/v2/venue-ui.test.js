const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'../..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');
const plain=value=>JSON.parse(JSON.stringify(value));
const camera=require('../../utils/venue-camera');
const config=require('../../utils/venue-art-config');
const asset=config.src;

function designAsset(relativePath) {
  const designDir=process.env.CAT_MOUSE_DESIGN_DIR ||
    [path.join(root,'design'),path.resolve(root,'../design')].find(dir=>
      fs.existsSync(path.join(dir,'maps/xuanwu-lake/runtime-v1/manifest.json')));
  assert.ok(designDir,'Set CAT_MOUSE_DESIGN_DIR to the original design directory in a sparse checkout');
  return fs.readFileSync(path.join(designDir,relativePath));
}

function componentFixture(overrides={}){
 let definition,now=0,id=0;const ticks=[],queries=[],writes=[],timers=new Map(),animations=[];
 const wx={nextTick:fn=>ticks.push(fn),createAnimation:options=>{const a={ops:[],translate3d(x,y,z){this.ops.push(['translate',x,y,z]);return this;},scale(s){this.ops.push(['scale',s]);return this;},step(){return this;},export(){const data={options,ops:this.ops};animations.push(plain(data));return data;}};return a;}};
 vm.runInNewContext(read('components/venue-art/venue-art.js'),{Component:d=>definition=d,wx,Date:{now:()=>now},require:n=>['../../utils/play-camera-fit','../../utils/play-boundary'].includes(n)?require(n):n.includes('room-live')?require('../../utils/room-live'):n.includes('snapshot-v2')?require('../../utils/snapshot-v2'):n.includes('venue-boundary')?require('../../utils/venue-boundary'):n.includes('venue-catalog')?require('../../utils/venue-catalog'):n.includes('venue-resources')?{ready:()=>true,ensure:()=>Promise.resolve()}:n.includes('map-markers')?require('../../utils/map-markers'):n.includes('osm-art-registration')?require('../../utils/osm-art-registration'):n.includes('geo-registration')?require('../../utils/geo-registration'):n.includes('venue-camera')?camera:config,setTimeout:(fn,ms)=>{const key=++id;timers.set(key,{fn,at:now+ms});return key;},clearTimeout:key=>timers.delete(key)});
 const defaults=Object.fromEntries(Object.entries(definition.properties).map(([k,v])=>[k,v.value]));const instance={...definition.methods,data:{...defaults,...plain(definition.data),autoTour:false,...overrides}};
 instance.triggerEvent=()=>{};instance.setData=p=>{writes.push(plain(p));Object.assign(instance.data,p);};instance.createSelectorQuery=()=>({select:s=>{assert.equal(s,'.venueViewport');return {boundingClientRect:cb=>{queries.push(cb);return {exec(){}};}};}});
 const flush=()=>{while(ticks.length)ticks.shift()();};const measure=(width=390,height=600)=>{flush();assert.ok(queries.length);queries.shift()({width,height,left:0,top:0});};const attach=()=>definition.lifetimes.attached.call(instance),detach=()=>definition.lifetimes.detached.call(instance);const imageEvent=(generation=instance._imageSerial)=>({currentTarget:{dataset:{generation}}});const ready=()=>{attach();measure();instance.onImageLoad(imageEvent());flush();};const setNow=n=>now=n;const advance=ms=>{now+=ms;const due=[...timers].filter(([,t])=>t.at<=now);for(const [key,t]of due){timers.delete(key);t.fn();}};
 return {definition,instance,ticks,queries,writes,timers,animations,flush,measure,attach,detach,imageEvent,ready,setNow,advance};
}
function pageFixture(name,overrides={}) {
  let page;
  const effects=[];
  const forbidden=kind=>()=>{effects.push(kind);throw Error('unexpected page side effect: '+kind);};
  const wx=new Proxy(overrides.wx||{},{get:(target,key)=>key in target?target[key]:forbidden('wx.'+String(key))});
  const presentation=overrides.presentation||require('../../utils/presentation');
  const api=new Proxy({config:{mode:'local'}},{get:(target,key)=>key in target?target[key]:forbidden('api.'+String(key))});
  vm.runInNewContext(read('pages/'+name+'/'+name+'.js'),{
    Page:value=>page=value,wx,Date,Math,Number,Error,Promise,JSON,encodeURIComponent,
    require:p=>['../../utils/play-camera-fit','../../utils/play-boundary'].includes(p)?require(p):p.endsWith('/native-map-camera')?require('../../utils/native-map-camera'):p.endsWith('/vision-fog')?require('../../utils/vision-fog'):p.includes('location-scenarios')?require('../../utils/location-scenarios'):p.includes('room-live')?require('../../utils/room-live'):p.includes('venue-boundary')?require('../../utils/venue-boundary'):p.includes('venue-catalog')?require('../../utils/venue-catalog'):p.includes('venue-resources')?{ready:()=>true,ensure:()=>Promise.resolve()}:p.includes('map-markers')?require('../../utils/map-markers'):p.includes('capture-flow')?require('../../utils/capture-flow'):p.includes('qr-protocol')?require('../../utils/qr-protocol'):p.includes('capture-proof')?require('../../utils/capture-proof'):p.includes('presentation')?presentation:p.includes('location-v2')?(overrides.loc||new Proxy({},{get:(_,key)=>forbidden('location.'+String(key))})):p.includes('snapshot-v2')?{...require('../../utils/snapshot-v2'),shouldApply:()=>true}:p.includes('dev-preview')?(overrides.preview||{}):api,
    setTimeout:forbidden('setTimeout'),setInterval:forbidden('setInterval'),
    clearTimeout:forbidden('clearTimeout'),clearInterval:forbidden('clearInterval')
  });
  const writes=[];
  page.setData=patch=>{writes.push(plain(patch));Object.assign(page.data,patch);};
  return {page,effects,writes};
}


for(const [w,h]of [[390,640],[320,489],[320,280],[1024,1180],[844,240],[390,1600],[1254,1254]])test('immersive cover fills viewport uniformly '+w+'x'+h,()=>{const fit=camera.fitCover(w,h,config.width,config.height);assert.ok(fit.valid);assert.ok(fit.width>=w-1e-9&&fit.height>=h-1e-9);assert.ok(Math.abs(fit.width/fit.height-config.width/config.height)<1e-12);assert.ok(fit.x<=0&&fit.y<=0);for(const p of camera.perimeter(w,h,fit.width,fit.height)){assert.ok(p.x<=0&&p.y<=0);assert.ok(p.x+fit.width*p.scale>=w-1e-9);assert.ok(p.y+fit.height*p.scale>=h-1e-9);}});
test('dragging to the padded corner stops there and reversing immediately moves the map',()=>{
 const f=componentFixture(),c=f.instance;f.ready();
 const touch=(x,y)=>({touches:[{clientX:x,clientY:y}]});
 c.onTouchStart(touch(150,200));c.onTouchMove(touch(2000,2000));
 const pad=camera.panPadding(390,600);
 assert.equal(c.data.x,pad);assert.equal(c.data.y,pad);
 c.onTouchMove(touch(1990,1990));c.onTouchCancel();
 assert.equal(c.data.x,pad-10);assert.equal(c.data.y,pad-10);
 const frames=f.animations.length;f.advance(300);
 assert.equal(f.animations.length,frames);assert.equal(f.animations.at(-1).options.duration,0);
});
test('off-centre pinch preserves its focal point and releases without an extra frame at the edge',()=>{
 const f=componentFixture(),c=f.instance;f.ready();
 const pinch=(x,y,gap)=>({touches:[{clientX:x-gap,clientY:y},{clientX:x+gap,clientY:y}]});
 const u=(100-c.data.x)/c.data.scaleValue,v=(150-c.data.y)/c.data.scaleValue;
 c.onTouchStart(pinch(100,150,20));c.onTouchMove(pinch(110,160,43));
 assert.equal(c.data.scaleValue,2.15);assert.ok(Math.abs((110-c.data.x)/c.data.scaleValue-u)<1e-8);
 assert.ok(Math.abs((160-c.data.y)/c.data.scaleValue-v)<1e-8);
 f.advance(35);c.onTouchMove(pinch(1500,1300,100));
 const final=plain(c._camera),frames=f.animations.length;assert.equal(final.scale,4);
 for(const e of [{touches:[{clientX:1500,clientY:1300}]},{touches:[]}])c.onTouchEnd(e);
 f.advance(1000);assert.deepEqual(plain(c._camera),final);assert.equal(f.animations.length,frames);
 assert.equal(f.timers.size,0);
});
test('cover rejects invalid sizes and camera never publishes nonfinite values',()=>{for(const v of [0,-1,NaN,Infinity,'390',null])assert.equal(camera.fitCover(v,600).valid,false);assert.deepEqual(camera.boundCamera(0,1,1,1),{x:0,y:0,scale:1});const c=camera.boundCamera(320,240,320,320,{x:Infinity,y:NaN,scale:Infinity});assert.ok(Object.values(c).every(Number.isFinite));});
test('camera scale is bounded to1–4 and pinch preserves its focal point before edge clamping',()=>{assert.equal(camera.clampScale(99),4);assert.equal(camera.clampScale(NaN),1);const c={x:-100,y:-100,scale:2},z=camera.zoomAt(c,3,150,150,300,300,300,300);assert.equal((150-z.x)/z.scale,(150-c.x)/c.scale);assert.equal((150-z.y)/z.scale,(150-c.y)/c.scale);});
test('single image starts in cover instead of letterboxed contain',()=>{const f=componentFixture();f.ready();const fit=camera.fitCover(390,600,config.width,config.height);assert.equal(f.instance.data.fitWidth,fit.width);assert.equal(f.instance.data.fitHeight,fit.height);assert.equal(f.instance.data.imageNodes.length,1);assert.equal(f.instance.data.imageState,'ready');});
test('automatic tour uses one native animation per leg and exactly one timer',()=>{const f=componentFixture({autoTour:true});f.ready();assert.equal(f.instance.data.mode,'auto');assert.equal(f.instance.data.showControls,false);assert.equal(f.timers.size,1);const first=f.instance._segment.to;f.advance(7500);assert.equal(f.timers.size,1);assert.notDeepEqual(plain(f.instance._segment.to),plain(first));assert.equal(f.animations.at(-1).options.duration,7500);for(let i=0;i<9;i++){f.advance(7500);assert.equal(f.timers.size,1);}});
test('touch immediately freezes interpolated auto position and permanently hands over until explicit resume',()=>{const f=componentFixture({autoTour:true});f.ready();f.setNow(3750);const expected=f.instance._sample();f.instance.onTouchStart({touches:[{clientX:150,clientY:150}]});assert.equal(f.timers.size,0);assert.equal(f.instance.data.mode,'manual');assert.equal(f.instance.data.showControls,true);assert.ok(Math.abs(f.instance.data.x-expected.x)<.001);f.instance.onTouchEnd({touches:[]});f.advance(20000);assert.equal(f.timers.size,0);f.instance.resumeTour();f.flush();assert.equal(f.timers.size,1);});
test('manual pan permits bounded margins and throttles move paints',()=>{const f=componentFixture();f.ready();f.instance.zoomIn();f.instance.onTouchStart({touches:[{clientX:180,clientY:300}]});const before=f.writes.length;for(let i=0;i<100;i++)f.instance.onTouchMove({touches:[{clientX:180-i*3,clientY:300-i*3}]});assert.ok(f.writes.length-before<10);f.instance.onTouchEnd({touches:[]});const c=f.instance._camera;const pad=camera.panPadding(390,600);assert.ok(c.x<=pad&&c.y<=pad);assert.ok(c.x+f.instance.data.fitWidth*c.scale>=390-pad);assert.ok(c.y+f.instance.data.fitHeight*c.scale>=600-pad);assert.equal(f.instance._gesture,null);});
test('two finger pinch changes uniform scale and ends cleanly',()=>{const f=componentFixture();f.ready();f.instance.onTouchStart({touches:[{clientX:140,clientY:300},{clientX:240,clientY:300}]});f.instance.onTouchMove({touches:[{clientX:90,clientY:300},{clientX:290,clientY:300}]});f.instance.onTouchEnd({touches:[]});assert.equal(f.instance.data.scaleValue,2);assert.equal(f.instance.data.mode,'manual');});

test('art encounter keeps the mouse and the selected visible cat together regardless of distant points',()=>{
  const f=componentFixture();f.ready();const c=f.instance;
  c.data.geoData={playMap:true};
  const self={x:260,y:270,tone:'self',piece:{key:'p/me'}},cat={x:280,y:290,tone:'enemy',piece:{key:'p/cat'}};
  c._boardPoints=[self,cat,{x:10,y:590,tone:'venue',piece:{key:'venue'}}];
  const before=plain(c._camera);
  assert.equal(c.focusPoint('self',true,'p/absent'),false);assert.deepEqual(plain(c._camera),before);
  assert.equal(c.focusPoint('self',true,'p/cat'),true);
  const view=c._camera;assert.ok(view.scale>before.scale);
  assert.ok(Math.abs(view.x+270*view.scale-c._vp.width/2)<.01);
  assert.ok(Math.abs(view.y+280*view.scale-c._vp.height*.52)<.01);
});

test('manual zoom can shrink initial cover to the whole map without stretching either axis',()=>{
 const f=componentFixture();f.ready();const c=f.instance;assert.equal(c.data.canZoomOut,true);for(let i=0;i<10;i++)c.zoomOut();
 assert.ok(Math.abs(c.data.fitWidth*c.data.scaleValue-390)<1e-8);assert.ok(Math.abs(c.data.fitHeight*c.data.scaleValue-390)<1e-8);assert.equal(c.data.canZoomOut,false);assert.ok(Math.abs(c._camera.y-105)<1e-8);assert.equal(c._camera.x,0);
 const before=c.data.scaleValue;c.zoomIn();assert.ok(c.data.scaleValue>before);assert.equal(c.data.canZoomOut,true);assert.equal(f.timers.size,0);
});

test('wider viewport rechecks manual whole-map minimum even when cover image dimensions do not change',()=>{
 const f=componentFixture();f.attach();f.measure(320,600);f.instance.onImageLoad(f.imageEvent());f.flush();for(let i=0;i<10;i++)f.instance.zoomOut();assert.ok(Math.abs(f.instance.data.scaleValue-320/600)<1e-8);
 f.instance.remeasure();f.measure(390,600);assert.ok(Math.abs(f.instance.data.scaleValue-390/600)<1e-8);assert.equal(f.instance.data.canZoomOut,false);assert.ok(Math.abs(f.instance.data.x)<=camera.panPadding(390,600));assert.equal(f.timers.size,0);
});

test('pinch inward reaches whole-map bound and single-finger drag moves horizontally in both directions after zoom',()=>{
 const f=componentFixture();f.ready();const c=f.instance;
 c.onTouchStart({touches:[{clientX:90,clientY:300},{clientX:290,clientY:300}]});c.onTouchMove({touches:[{clientX:175,clientY:300},{clientX:205,clientY:300}]});c.onTouchEnd({touches:[]});assert.ok(Math.abs(c.data.scaleValue-.65)<1e-8);
 for(let i=0;i<6;i++)c.zoomIn();const touch=(x)=>({touches:[{clientX:x,clientY:300}]});const initial=c._camera.x;c.onTouchStart(touch(200));c.onTouchMove(touch(250));c.onTouchEnd({touches:[]});const right=c._camera.x;assert.ok(right>initial);c.onTouchStart(touch(200));c.onTouchMove(touch(100));c.onTouchEnd({touches:[]});assert.ok(c._camera.x<right);assert.ok(c._camera.x<=0);assert.equal(c._gesture,null);
});
test('invalid touches and zero-distance pinch do not publish NaN',()=>{const f=componentFixture();f.ready();f.instance.onTouchStart({touches:[{clientX:NaN,clientY:2}]});assert.equal(f.instance._gesture,null);f.instance.onTouchStart({touches:[{clientX:2,clientY:2},{clientX:2,clientY:2}]});f.instance.onTouchMove({touches:[{clientX:9,clientY:2},{clientX:20,clientY:2}]});assert.ok([f.instance.data.x,f.instance.data.y,f.instance.data.scaleValue].every(Number.isFinite));});
test('reset stays full-bleed at1x and unchanged layout retains manual zoom',()=>{const f=componentFixture();f.ready();f.instance.zoomIn();const scale=f.instance.data.scaleValue;f.instance.remeasure();f.measure();assert.equal(f.instance.data.scaleValue,scale);f.instance.reset();assert.equal(f.instance.data.scaleValue,1);assert.equal(f.instance.data.x,camera.fitCover(390,600,config.width,config.height).x);});
test('manual focal position survives viewport change and invalid viewport stops animation',()=>{const f=componentFixture();f.ready();f.instance.zoomIn();f.instance.remeasure();f.measure(320,280);assert.equal(f.instance.data.scaleValue,1.25);assert.ok(f.instance.data.fitWidth>=320&&f.instance.data.fitHeight>=280);f.instance.remeasure();f.measure(0,0);assert.equal(f.instance.data.fitReady,false);assert.equal(f.timers.size,0);});
test('latest query wins; stale image callback and retry do not resurrect old assets',()=>{const f=componentFixture();f.attach();f.flush();const stale=f.queries.shift();f.instance.remeasure();f.measure(320,400);const before=f.writes.length;stale({width:999,height:999});assert.equal(f.writes.length,before);f.instance.onImageLoad(f.imageEvent());const old=f.instance._imageSerial;f.instance.onImageError(f.imageEvent());f.instance.retry();f.instance.onImageLoad(f.imageEvent(old));assert.equal(f.instance.data.imageState,'loading');f.measure();f.instance.onImageLoad(f.imageEvent());assert.equal(f.instance.data.imageState,'ready');});
test('page hide suspends tour, show resumes only untouched auto, detach cancels timer and late writes',()=>{const f=componentFixture({autoTour:true});f.ready();const timer=[...f.timers.values()][0].fn;f.definition.pageLifetimes.hide.call(f.instance);assert.equal(f.timers.size,0);f.definition.pageLifetimes.show.call(f.instance);f.flush();assert.equal(f.timers.size,1);f.instance.onTouchStart({touches:[{clientX:5,clientY:5}]});f.definition.pageLifetimes.hide.call(f.instance);f.definition.pageLifetimes.show.call(f.instance);assert.equal(f.timers.size,0);f.detach();const before=f.writes.length;timer();f.flush();f.instance.onImageLoad(f.imageEvent());f.instance.zoomIn();f.instance.onTouchEnd({touches:[]});assert.equal(f.writes.length,before);});
test('viewer keeps one uniformly-scaled image and shared coordinate scene without network sampling',()=>{const f=componentFixture();assert.deepEqual(Object.keys(f.definition.properties).sort(),['appearance','imageId','autoTour','compact','layoutKey','sourceHeight','sourceWidth','src','registration','geoData','calibrationMode','pins','scrollTop','osmReference'].sort());const w=read('components/venue-art/venue-art.wxml'),css=read('components/venue-art/venue-art.wxss');assert.equal((w.match(/class="venueImage"/g)||[]).length,1);assert.match(w,/class="geoMarker"/);assert.doesNotMatch(w,/movable-area|venueFooter|markers=|latitude=|longitude=/);assert.match(w,/catchtouchmove="onTouchMove"/);assert.match(w,/animation="{{imageAnimation}}"/);assert.doesNotMatch(css,/scale[XY]\s*\(/);for(const file of ['components/venue-art/venue-art.js','pages/venue/venue.js'])assert.doesNotMatch(read(file),/getLocation|connectSocket|\brequest\s*\(|StorageSync|setInterval/);});
test('public guide is registered and refreshes real layout without joining a game',()=>{
  const app=JSON.parse(read('app.json'));assert.ok(app.pages.includes('pages/venue/venue'));
  const config=JSON.parse(read('pages/venue/venue.json'));
  assert.equal(config.usingComponents['venue-art'],'/components/venue-art/venue-art');
  let metrics={viewportWidth:390,viewportHeight:844,fontScale:1,navHeight:87,safeBottom:34};
  const f=pageFixture('venue',{presentation:{metrics:()=>({...metrics}),resize:e=>({...metrics,viewportWidth:e.size.windowWidth,viewportHeight:e.size.windowHeight})}});
  f.page.onLoad();assert.equal(f.page.data.venueSource,asset);assert.equal(f.page.data.layoutKey,'390:844:1:87:34');
  metrics={...metrics,fontScale:1.3};f.page.onShow();assert.equal(f.page.data.layoutKey,'390:844:1.3:87:34');
  f.page.onResize({size:{windowWidth:320,windowHeight:693}});assert.equal(f.page.data.layoutKey,'320:693:1.3:87:34');
  assert.deepEqual(f.effects,[]);assert.equal(f.page.data.match,undefined);assert.equal(f.page.data.roomId,undefined);
  const w=read('pages/venue/venue.wxml');assert.match(w,/场地导览 · 定位未开启/);assert.match(w,/<venue-art\b[^>]*layout-key="{{layoutKey/);
});

test('toggling the theme redraws the mounted art mask without repositioning the map or rebuilding it on a repeated theme',()=>{
 const view=require('../../utils/venue-catalog').get('seu-jiulonghu-v1');
 const vision={radiusM:200,centers:view.demoPoints.slice(0,2)};
 const f=componentFixture({imageId:view.id,src:view.src,sourceWidth:view.width,sourceHeight:view.height,osmReference:true,geoData:{playMap:true,points:[],vision}});
 f.ready();
 const c=f.instance,mask=c.data.visionMask,cam=plain(c._camera);
 assert.match(decodeURIComponent(mask),/<mask id="v"/);
 const observer=Object.entries(f.definition.observers).find(([key])=>key.split(',').includes('appearance'))[1];
 c.data.appearance='night';observer.call(c);
 assert.notEqual(c.data.visionMask,mask);
 assert.deepEqual(plain(c._camera),cam);
 f.writes.length=0;observer.call(c);
 assert.equal(f.writes.some(patch=>'visionMask' in patch),false);
 c.data.geoData={playMap:true,points:[]};observer.call(c);
 assert.equal(c.data.visionMask,'');
});

test('a spectator can locate the public supply ring on pixel art beyond team vision',()=>{
 const view=require('../../utils/venue-catalog').get('seu-jiulonghu-v1');
 const zone={lat:31.882368,lng:118.828049,radiusM:50};
 const geoData={playMap:true,supplyZone:zone,points:[],vision:{radiusM:200,centers:[]}};
 const f=componentFixture({imageId:view.id,src:view.src,sourceWidth:view.width,sourceHeight:view.height,osmReference:true,geoData});
 f.ready();const c=f.instance;c.zoomIn();
 assert.ok(c.data.supplyLines.length>10);assert.equal(c.data.boardPins.length,0);
 assert.equal(c.focusPoint('supply'),true);assert.ok(Number.isFinite(c._camera.x));
 const markup=read('components/venue-art/venue-art.wxml');
 assert.ok(markup.indexOf('wx:if="{{outsideMask}}"')<markup.indexOf('wx:for="{{supplyLines}}"'));
 c.data.geoData={...geoData,supplyZone:null};c._overlays();
 assert.equal(c.data.supplyLines.length,0);assert.equal(c.focusPoint('supply'),false);
});

test('map display toggle changes only artMode and never restarts server or location work',()=>{
  const f=pageFixture('map');
  Object.assign(f.page.data,{artMode:true,devPreview:false,mapCalibration:{id:'test'},match:{id:'live-match',phase:'CHASING'},canScan:true,canShowCode:false,canResume:false,clock:'04:45',markers:[{id:1,latitude:32.1,longitude:118.8}],circles:[{radius:200}],offline:false});
  f.page.active=true;f.page.locationRunning=true;f.page.pollTimer=31;f.page.clockTimer=32;f.page.socket={identity:'unchanged'};
  const before=plain(f.page.data),match=f.page.data.match,markers=f.page.data.markers,circles=f.page.data.circles,socket=f.page.socket;
  for(const desired of [false,true,false,true]){
    f.page.toggleMapMode();assert.equal(f.page.data.artMode,desired);
    assert.deepEqual({...plain(f.page.data),artMode:true},before);
    assert.equal(f.page.data.match,match);assert.equal(f.page.data.markers,markers);assert.equal(f.page.data.circles,circles);
  }
  for(const patch of f.writes)assert.deepEqual(Object.keys(patch).sort(),['artMode','error','modelMode']);
  assert.equal(f.page.locationRunning,true);assert.equal(f.page.pollTimer,31);assert.equal(f.page.clockTimer,32);assert.equal(f.page.socket,socket);assert.deepEqual(f.effects,[]);
});

test('WeChat rebinding the same image after a GPS fix preserves a panned and zoomed artwork scene',()=>{
 const f=componentFixture({autoTour:false,osmReference:true});f.ready();const c=f.instance;
 c.zoomIn();c.onTouchStart({touches:[{clientX:165,clientY:180}]});
 c.onTouchMove({touches:[{clientX:100,clientY:195}]});c.onTouchEnd({touches:[]});
 const previous=plain(c._camera),serial=c._imageSerial;
 c.data.geoData={vision:{radiusM:200,centers:[{lat:32.0719,lng:118.79328}]},points:[],regions:[]};
 f.definition.observers['imageId,src'].call(c,c.data.imageId,c.data.src);
 c._overlays();assert.equal(c._imageSerial,serial);assert.deepEqual(plain(c._camera),previous);
 assert.match(decodeURIComponent(c.data.visionMask),/<path fill="black" d="M/);
 c.data.geoData={points:[],regions:[]};c._overlays();assert.equal(c.data.visionMask,'');
});

test('map defaults to the approved image without inventing uncalibrated positions',()=>{
 const f=pageFixture('map');f.page.devPreview=true;f.page.data.devPreview=true;f.page.toggleMapMode();
 assert.equal(f.page.data.artMode,false);assert.deepEqual(f.effects,[]);
 const w=read('pages/map/map.wxml');assert.match(w,/<map wx:else[^>]*markers="{{markers}}"[^>]*circles="{{circles}}"/);
 assert.match(w,/wx:elif="{{artMode}}"/);assert.match(w,/auto-tour="{{false}}"/);
});

test('actual developer map cases use the approved illustration without timers, storage, network or GPS',()=>{
  const module={exports:{}};
  vm.runInNewContext(read('utils/dev-preview.js'),{module,require:p=>p.includes('room-live')?require('../../utils/room-live'):p.includes('venue-boundary')?require('../../utils/venue-boundary'):p.includes('venue-catalog')?require('../../utils/venue-catalog'):({mode:'local'}),wx:{getAccountInfoSync:()=>({miniProgram:{envVersion:'develop'}})},Date});
  const preview=module.exports;
  const cases=preview.cases.filter(item=>item.path.startsWith('/pages/map/map'));
  assert.ok(cases.length>0);
  for(const item of cases){
    const f=pageFixture('map',{preview});
    assert.equal(f.page.data.artMode,true,'approved art starts as the map background');
    f.page.onLoad({devPreview:item.id});f.page.onShow();
    assert.equal(f.page.data.devPreview,true,item.id);assert.equal(f.page.data.artMode,true,item.id);
    assert.equal(f.page.data.parkArt,asset,item.id);const before=plain(f.page.data);
    f.page.toggleMapMode();assert.equal(f.page.data.artMode,false);assert.deepEqual({...plain(f.page.data),nativePolygons:before.nativePolygons,artMode:true},before,item.id);
    const boundary=before.venuePolygons,vision=before.geoData?.vision;
    const fog=require('../../utils/vision-fog');
    const frame=fog.nativeFrame(before);
    const shade=require('../../utils/play-boundary').nativeShade(boundary[0]?.points,frame);
    const smoothFog=fog.nativeFog(vision,before.themeMode,frame);
    assert.deepEqual(plain(f.page.data.nativePolygons),plain([...shade,...smoothFog,...boundary]),item.id);
    assert.equal(f.page.locationRunning,undefined,item.id);assert.deepEqual(f.effects,[],item.id);
  }
});

test('art boundary follows the same image projection and is omitted entirely for a foreign registration',()=>{
 const image=require('../../utils/venue-catalog').get('seu-jiulonghu-v1'),base=image.demoPoints[0],boundary=[{lat:base.lat-.0005,lng:base.lng-.0005},{lat:base.lat-.0005,lng:base.lng+.0005},{lat:base.lat+.0005,lng:base.lng+.0005},{lat:base.lat+.0005,lng:base.lng-.0005}];
 const f=componentFixture({imageId:image.id,src:image.src,osmReference:true,geoData:{boundary}});f.instance._alive=true;f.instance._fit={width:600,height:600};f.instance._overlays();assert.ok(f.instance.data.boundaryLines.length>=4);assert.equal(f.instance.data.overlayPoints.length,0);assert.equal(f.instance.data.overlayRegions.length,0);const line=f.instance.data.boundaryLines[0],p=require('../../utils/osm-art-registration').project(boundary[0],'gcj02',image.id);assert.ok(Math.abs(line.x-p.u*600)<.001&&Math.abs(line.y-p.v*600)<.001);
 f.instance.data.registration={imageId:'xuanwu-v4'};f.instance._overlays();assert.equal(f.instance.data.boundaryLines.length,0);f.instance._reloadImage();assert.equal(f.instance.data.boundaryLines.length,0);
});

test('home, gallery and preview-map guide buttons navigate without authentication or room mutation',()=>{
  for(const name of ['index','dev']){
    const destinations=[],f=pageFixture(name,{wx:{navigateTo:options=>destinations.push(options.url)}});
    if(name==='map'){
      f.page.openVenue();assert.deepEqual(destinations,[],'live game stays on its native map page');
      f.page.data.devPreview=true;
    }
    const before=plain(f.page.data);f.page.openVenue();
    assert.deepEqual(destinations,['/pages/venue/venue'],name);assert.deepEqual(plain(f.page.data),before,name);assert.deepEqual(f.effects,[],name);
    assert.match(read('pages/'+name+'/'+name+'.wxml'),/<button\b[^>]*bindtap="openVenue"/);
  }
});

test('finished snapshots stop tracking, drop tactical data and keep the public venue framed in the result map',()=>{
  const location=[];
  const f=pageFixture('map',{wx:{getStorageSync:key=>{assert.equal(key,'v2UserId');return 'self';}},loc:{stop:()=>location.push('stop')}});
  f.page.active=true;f.page.devPreview=false;f.page.locationRunning=true;
  const boundary=[{lat:32.068,lng:118.788},{lat:32.068,lng:118.792},{lat:32.073,lng:118.792},{lat:32.073,lng:118.788}];
  const snapshot={version:1,serverTime:100,owner:false,rules:{mice:6},match:{id:'m-real',phase:'FINISHED',myRole:'cat',myStatus:'active',captured:4,target:4,outcome:'cat_win',remainingMs:0},
    roster:[{id:'self',role:'cat',nickname:'本人'},{id:'authorized',role:'cat',nickname:'队友'},{id:'hidden',role:'mouse',nickname:'不可见角色',lat:1,lng:2}],
    visiblePositions:[{id:'self',lat:32.0711,lng:118.7922},{id:'authorized',lat:32.0722,lng:118.7933}],
    intel:[{cellLat:32.0733,cellLng:118.7944,radiusM:120}],venue:{mapId:'native-gcj02-v1',lat:32.07,lng:118.79,boundary},events:[]};
  const untouched=plain(snapshot);f.page.apply(snapshot);
  assert.deepEqual(plain(snapshot),untouched);
  assert.deepEqual(plain(f.page.data.markers.map(p=>[p.latitude,p.longitude])),[[32.07,118.79]]);
  assert.deepEqual(plain(f.page.data.circles),[]);
  assert.deepEqual(plain(f.page.data.geoData.regions),[]);
  assert.equal(f.page.data.geoData.vision,null);
  assert.equal(f.page.data.hasSelf,false);
  assert.deepEqual(plain(f.page.data.venuePolygons[0].points),boundary.map(p=>({latitude:p.lat,longitude:p.lng})));
  assert.deepEqual(location,['stop']);assert.equal(f.page.locationRunning,false);assert.deepEqual(f.effects,[]);

  // A fresh session can receive an already finished match. Keep its compact
  // result map framing through the following public snapshot.
  const expected=require('../../utils/play-camera-fit').initialNative(boundary,f.page.data.viewportWidth-40,180);
  const camera=()=>({latitude:f.page.data.latitude,longitude:f.page.data.longitude,mapScale:f.page.data.mapScale});
  assert.deepEqual(camera(),expected);
  f.page.apply({...snapshot,serverTime:snapshot.serverTime+1});
  assert.deepEqual(camera(),expected);
});

test('every presentation state points to the active uncalibrated venue artwork without changing action gates',()=>{
  const {project}=require('../../utils/presentation');
  for(const phase of ['HIDING','CHASING','PAUSED','FINISHED','CANCELLED'])for(const role of ['cat','mouse'])for(const offline of [false,true]){
    const result=project({owner:true,match:{phase,myRole:role,myStatus:'active'},roster:[]},offline);
    assert.equal(result.parkArt,asset);
    assert.equal(result.canScan,!offline&&phase==='CHASING'&&role==='cat');
    assert.equal(result.canShowCode,!offline&&phase==='CHASING'&&role==='mouse');
    assert.equal(result.canResume,!offline&&phase==='PAUSED');
  }
});

test('packaged venue PNG and unchanged approved source match independently recorded hashes',()=>{
  const manifest=JSON.parse(designAsset('maps/xuanwu-lake/runtime-v1/manifest.json'));
  const approved=JSON.parse(designAsset('maps/xuanwu-lake/huanzhou-yingzhou-v3/manifest.json'));
  const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
  assert.equal(manifest.path,'assets/maps/xuanwu-lake-v3.png');
  assert.equal(manifest.source,'design/maps/xuanwu-lake/huanzhou-yingzhou-v3/huanzhou-yingzhou-corridor.png');
  const source=designAsset(manifest.source.slice('design/'.length)),runtime=fs.readFileSync(path.join(root,manifest.path));
  assert.equal(hash(source),'c3abcab8c59bdd55d3529d8457fb03c53a8f852f2529f1dd6515f5447f34b4a6');
  assert.equal(hash(source),approved.output_sha256);assert.equal(hash(source),manifest.sourceSha256);
  assert.equal(hash(runtime),manifest.sha256);assert.equal(runtime.length,manifest.bytes);
  for(const bytes of [source,runtime]){
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(bytes.toString('ascii',12,16),'IHDR');
    assert.equal(bytes.readUInt32BE(16),1154);assert.equal(bytes.readUInt32BE(20),1363);
  }
  assert.equal(manifest.width,1154);assert.equal(manifest.height,1363);
  assert.ok(runtime.length<source.length,'runtime asset should reduce byte size without changing dimensions');
});

test('venue runtime has explicit no-georeferencing metadata and no invented calibration',()=>{
  const manifest=JSON.parse(designAsset('maps/xuanwu-lake/runtime-v1/manifest.json'));
  assert.equal(manifest.georeferenced,false);assert.equal(manifest.geographicOverlay,false);
  assert.match(manifest.attribution,/OpenStreetMap contributors/);
  assert.equal(manifest.sourceLicenseUrl,'https://www.openstreetmap.org/copyright');
  assert.doesNotMatch(JSON.stringify(manifest),/"(?:bbox|gcp|gcps|homography|affine|worldFile|latitude|longitude)"\s*:/i);
  for(const file of ['components/venue-art/venue-art.js','utils/venue-camera.js']){
    assert.doesNotMatch(read(file),/two-maps-v1|registration\.json|\.pgw|\bbbox\b|\bGCP\b|cellLat|cellLng|\.lat\b|\.lng\b/,file);
  }
  const map=read('pages/map/map.js');
  assert.doesNotMatch(map,/venue-camera|registration\.json|homography|latLngToPixel|geoToPixel|projectToArt/);
});




test('generated square map and packaged JPEG are independently locked without inventing calibration',()=>{
  const m=JSON.parse(designAsset('maps/xuanwu-lake/immersive-v4/manifest.json'));
  const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
  assert.equal(m.width,1254);assert.equal(m.height,1254);
  assert.equal(m.georeferenced,false);assert.equal(m.geographicOverlay,false);
  assert.equal(m.source,'design/maps/xuanwu-lake/immersive-v4/map-expanded-source.png');
  assert.equal(m.sourceSha256,'8efcec9c8b99a73c544bee57b52b276e0cabe0a40bbf0841fd2c840999d02de6');
  assert.equal(hash(designAsset(m.source.slice('design/'.length))),m.sourceSha256);
  assert.equal(m.path,'assets/maps/xuanwu-lake-v4.jpg');
  assert.equal(hash(fs.readFileSync(path.join(root,m.path))),m.sha256);
  assert.equal(config.src,'/venue-xuanwu/assets/xuanwu-lake-v4.jpg');
  assert.equal(hash(fs.readFileSync(path.join(root,config.src))),m.sha256);
  assert.equal(config.width,m.width);assert.equal(config.height,m.height);assert.ok(m.bytes<950000);
});


test('touch before the deferred first tour leg prevents that stale leg from starting',()=>{const f=componentFixture({autoTour:true});f.attach();f.measure();f.instance.onImageLoad(f.imageEvent());f.instance.onTouchStart({touches:[{clientX:10,clientY:10}]});f.flush();assert.equal(f.timers.size,0);assert.equal(f.instance.data.mode,'manual');});


test('geographic overlays share the image scene, clear on invalidation and keep normalized anchors during pan',()=>{
 const geo=require('../../utils/geo-registration'),model=geo.compile(require('./geo-fixture.cjs').fixture());
 const pos=geo.pixelToGeo({u:.4,v:.5},model),f=componentFixture({registration:model,geoData:{points:[{...pos,tone:'self',label:'本人'}],regions:[{...pos,radiusM:50}]}});f.ready();
 assert.equal(f.instance.data.overlayPoints.length,1);assert.equal(f.instance.data.showSelf,true);const x=f.instance.data.overlayPoints[0].x;
 f.instance.zoomIn();f.instance.focusSelf();assert.equal(f.instance.data.overlayPoints[0].x,x);assert.equal(f.instance.data.mode,'manual');
 f.instance.data.geoData={points:[],regions:[]};f.instance._overlays();assert.equal(f.instance.data.overlayPoints.length,0);assert.equal(f.instance.data.overlayRegions.length,0);
 f.instance.data.geoData={points:[{...pos,tone:'self'}]};f.instance.data.src='wrong-image.jpg';f.instance._overlays();assert.equal(f.instance.data.overlayPoints.length,0);
});
test('calibration tap reports source image coordinates but pan and canceled touches do not create points',()=>{
 const f=componentFixture({calibrationMode:true});const events=[];f.instance.triggerEvent=(...args)=>{if(args[0]==='point')events.push(args);};f.ready();
 const p={clientX:195,clientY:300};f.instance.onTouchStart({touches:[p]});f.instance.onTouchEnd({touches:[],changedTouches:[p]});assert.equal(events.length,1);assert.ok(Math.abs(events[0][1].u-.5)<1e-9);assert.ok(Math.abs(events[0][1].v-.5)<1e-9);
 f.instance.onTouchStart({touches:[p]});const q={clientX:120,clientY:280};f.instance.onTouchMove({touches:[q]});f.instance.onTouchEnd({touches:[],changedTouches:[q]});assert.equal(events.length,1);f.instance.onTouchStart({touches:[p]});f.instance.onTouchCancel();assert.equal(events.length,1);
});

test('OSM authorized points share uniform art camera; disabled reference and foreign image clear overlays',()=>{
 const f=componentFixture({osmReference:true,geoData:{points:[{lat:32.07189947570167,lng:118.79328555598251,tone:'self',label:'本人'}],regions:[]}}),events=[];
 f.instance.triggerEvent=(...a)=>events.push(a);f.ready();assert.equal(f.instance.data.overlayPoints.length,1);assert.equal(f.instance.focusSelf(),true);const before=f.instance.data.overlayPoints[0].x;f.instance.zoomIn();assert.equal(f.instance.data.overlayPoints[0].x,before);
 f.instance.data.src='wrong.jpg';f.instance._overlays();assert.equal(f.instance.data.overlayPoints.length,0);assert.equal(f.instance.focusSelf(),false);
 f.instance.data.src=config.src;f.instance.data.geoData={points:[],regions:[]};f.instance._overlays();assert.equal(f.instance.data.overlayPoints.length,0);assert.equal(f.timers.size,0);assert.equal(events.at(-1)[1].source,'osm');
 const old=config.osmReferenceEnabled;try{config.osmReferenceEnabled=false;f.instance.data.geoData={points:[{lat:32.07189947570167,lng:118.79328555598251,tone:'self'}]};f.instance._overlays();assert.equal(f.instance.data.overlayPoints.length,0);assert.equal(events.at(-1)[1].source,'none');}finally{config.osmReferenceEnabled=old;}
});

test('calibration coordinates account for document scroll without deforming the image',()=>{const f=componentFixture();f.ready();f.instance._vp.top=200;f.instance._vpScrollTop=0;f.instance.data.scrollTop=150;const q=f.instance._points({touches:[{clientX:100,clientY:100,pageX:100,pageY:250}]})[0];assert.equal(q.y,50);});

test('art readiness supports either image/measurement order and never permits focusing an unloaded image',()=>{
 for(const imageFirst of [true,false]){
  const f=componentFixture(),ready=[];f.instance.triggerEvent=name=>{if(name==='ready')ready.push(name);};f.attach();assert.equal(f.instance.focusSelf(),false);
  if(imageFirst){f.instance.onImageLoad(f.imageEvent());assert.equal(ready.length,0);f.measure();}
  else{f.measure();assert.equal(ready.length,0);f.instance.onImageLoad(f.imageEvent());}
  assert.equal(ready.length,1);f.detach();f.instance.onImageLoad(f.imageEvent());assert.equal(ready.length,1);
 }
});
