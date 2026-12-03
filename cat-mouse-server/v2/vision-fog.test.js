const {test}=require('node:test');
const assert=require('node:assert/strict');
const fog=require('../../utils/vision-fog');
const osm=require('../../utils/osm-art-registration');
const model=require('../../utils/model-map');
const camera=require('../../utils/native-map-camera');
const pixels=require('../../utils/fog-pixels');
const modelCamera=require('../../utils/model-camera');
const {distance,TEAM_RANGE_VISION}=require('./rules');
const {mapSnapshot}=require('../../utils/dev-preview');

const origin={lat:31.887,lng:118.82};
const viewport=(lat=origin.lat,lng=origin.lng,mapScale=16,viewportWidth=390,viewportHeight=844)=>({latitude:lat,longitude:lng,mapScale,viewportWidth,viewportHeight});
const frame=fog.nativeFrame(viewport());
const offset=(east,north)=>({lat:origin.lat+north/111195,lng:origin.lng+east/(111195*Math.cos(origin.lat*Math.PI/180))});
function inside(p,poly){
 let result=false;
 for(let i=0,j=poly.length-1;i<poly.length;j=i++){
  const a=poly[i],b=poly[j];
  if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])result=!result;
 }
 return result;
}
function inSvg(uri,u,v){
 const d=decodeURIComponent(uri).match(/<path fill="black" d="([^"]*)"/)[1];
 return [...d.matchAll(/M([^Z]+)Z/g)].some(([,points])=>inside([u,v],points.split('L').map(p=>p.split(' ').map(n=>Number(n)/1000))));
}

test('only live supplied friendly fixes illuminate; sharing, role and head start follow the match rules',()=>{
 const id='self',m=mapSnapshot('mouse',id,'seu-jiulonghu-v1');
 const ally=m.visiblePositions[1],bad={id:'opponent',...offset(2,2)};
 m.roster.push({id:bad.id,role:'cat',status:'active',...bad},{id:'out',role:'mouse',status:'captured'},{id:'missing',role:'mouse',status:'active',...offset(25,25)});
 m.visiblePositions.push({...bad,relation:'enemy'},{id:'out',...offset(30,30)},bad,{id:ally.id,lat:NaN,lng:99});
 const vision=fog.coverage(m,id);
 assert.equal(vision.radiusM,200);assert.equal(vision.centers.length,2);
 assert.deepEqual(vision.centers[1],{lat:ally.lat,lng:ally.lng});
 m.match.vision={...TEAM_RANGE_VISION,teamShare:false};
 assert.equal(fog.coverage(m,id).centers.length,1);
 m.match.phase='HIDING';assert.equal(fog.coverage(m,id).centers.length,1);
 m.match.myRole='cat';assert.deepEqual(fog.coverage(m,id),{radiusM:300,centers:[]});
 m.match.phase='CHASING';assert.equal(fog.coverage(m,id).centers.length,1);
 m.visiblePositions=[];assert.deepEqual(fog.coverage(m,id).centers,[]);
 for(const phase of ['PAUSED','FINISHED','CANCELLED']){m.match.phase=phase;assert.equal(fog.coverage(m,id),null);}
 m.match.phase='CHASING';
 for(const status of ['joining','captured','left']){m.match.myStatus=status;assert.equal(fog.coverage(m,id),null);}
 m.match.myStatus='active';delete m.match.vision;assert.equal(fog.coverage(m,id),null);
});

test('geographic native shade matches the union of disjoint, overlapping and nearly coincident circles',()=>{
 const centers=[offset(0,0),offset(210,10),offset(-510,115),offset(1,1)];
 for(const radiusM of [200,300]){
  const polygons=fog.nativeFog({centers,radiusM},'day',frame).map(t=>t.points.map(p=>[p.longitude,p.latitude]));
  for(let x=-900.1;x<750;x+=29)for(let y=-510.3;y<520;y+=27){
   const p=offset(x,y),nearest=Math.min(...centers.map(c=>distance(p,c)));
   if(Math.abs(nearest-radiusM)<1.2)continue; // inscribed arcs have <0.7 m chord error
   const layers=polygons.filter(t=>inside([p.lng,p.lat],t)).length;
   assert.equal(layers,nearest>radiusM?1:0,JSON.stringify({x,y,nearest,radiusM}));
  }
  const outside=offset(180000,-90000);
  const distant=fog.nativeFog({centers,radiusM},'day',fog.nativeFrame(viewport(outside.lat,outside.lng)));
  assert.equal(distant.filter(t=>inside([outside.lng,outside.lat],t.points.map(p=>[p.longitude,p.latitude]))).length,1);
 }
 assert.deepEqual(fog.nativeFog(null),[]);
 assert.ok(fog.nativeFog({centers:[],radiusM:300},'day',frame).length>0);
 const seam=fog.nativeFog({centers:[{lat:30,lng:179.9995}],radiusM:300},'day',fog.nativeFrame(viewport(30,179.9995,14))).map(t=>t.points.map(p=>[p.longitude,p.latitude]));
 for(const ring of seam)for(const [lng,lat] of ring)assert.ok(Math.abs(lng)<=180 && Math.abs(lat)<=85);
 assert.equal(seam.some(r=>inside([-179.9995,30],r)),false);
 assert.equal(seam.filter(r=>inside([-179.98,30],r)).length,1);
});

test('artwork registration and model registration agree on the world-space holes as players move',()=>{
 const id='seu-jiulonghu-v1',m=mapSnapshot('mouse','self',id);
 const vision=fog.coverage(m,'self'),uri=osm.visionMask(vision,null,id),rings=model.visionRings(vision,id);
 assert.equal(rings.length,2);
 for(let x=-630.5;x<650;x+=69)for(let y=-440.3;y<450;y+=71){
  const p=offset(x,y),near=Math.min(...vision.centers.map(c=>distance(p,c)));
  if(Math.abs(near-vision.radiusM)<3)continue;
  const uv=osm.project(p,'gcj02',id),pt=model.project(p,id);
  if(uv)assert.equal(inSvg(uri,uv.u,uv.v),near<vision.radiusM,'art '+x+','+y);
  if(pt)assert.equal(rings.some(r=>inside([pt.x,pt.z],r.map(q=>[q.x,q.z]))),near<vision.radiusM,'3D '+x+','+y);
 }
 const valid=osm.project(vision.centers[0],'gcj02',id);
 assert.equal(inSvg(osm.visionMask({...vision,centers:[]},null,id),valid.u,valid.v),false);
 assert.equal(inSvg(osm.visionMask(vision,{status:'invalid'},id),valid.u,valid.v),false);
 assert.equal(osm.visionMask(null,null,id),'');assert.equal(model.visionRings(null,id),null);
});

test('native fog covers the full phone viewport past the old radius-plus-50m edge after pan, zoom and resize',()=>{
 const team={radiusM:200,centers:[origin]};
 for(const [dx,dy,zoom,width,height] of [[150,20,17,390,868],[300,-270,15.25,320,716],[2000,470,18,430,932],[550,110,16,844,390],[0,0,5,430,932]]){
  const center=offset(dx,dy),view=viewport(center.lat,center.lng,zoom,width,height);
  const rings=fog.nativeFog(team,'day',fog.nativeFrame(view)).map(tile=>tile.points.map(p=>[p.longitude,p.latitude]));
  const scale=256*2**zoom,rad=Math.PI/180,cy=Math.asinh(Math.tan(center.lat*rad));
  assert.ok(rings.length>0);
  for(const poly of rings){
   const x=poly.map(p=>p[0]),y=poly.map(p=>p[1]);
   assert.ok(Math.max(...x)-Math.min(...x)<=45.00001 && Math.max(...y)-Math.min(...y)<=45.00001);
   if(zoom>=15)assert.ok(Math.max(...y)-Math.min(...y)<.25 && Math.max(...x)-Math.min(...x)<.25,'no near-polar or world-sized compensating polygons');
  }
  for(const x of [-.499,-.255,.001,.255,.499])for(const y of [-.499,-.25,.001,.25,.499]){
   const lng=center.lng+x*width/scale*360,lat=Math.atan(Math.sinh(cy-y*height/scale*2*Math.PI))/rad;
   const meters=distance(origin,{lat,lng});
   if(Math.abs(meters-team.radiusM)>1)assert.equal(rings.filter(r=>inside([lng,lat],r)).length,meters>team.radiusM?1:0);
  }
 }
 const {lat,lng}=origin;
 assert.deepEqual(fog.nativeFrame(viewport(lat+.000001,lng+.000001)),frame);
 const page={active:true,data:viewport(),setData(){assert.fail('mask updates cannot command the camera');}};
 let observed;page.refreshNativePixels=()=>{observed=camera.view(page);};
 camera.recordGesture(page,{type:'end',detail:{causedBy:'drag',scale:16,centerLocation:{latitude:lat+.1,longitude:lng+.1}}},'map',{});
 assert.equal(observed.longitude,lng+.1,'panning at a constant zoom refreshes the frame');
});

test('native region events preserve drag/zoom and delayed callbacks cannot undo an explicit locate',()=>{
 const writes=[],page={active:true,data:{latitude:32,longitude:118,mapScale:17},setData(p,after){writes.push(p);Object.assign(this.data,p);after?.();}};
 let pending,command;
 const wx={createMapContext:()=>({getCenterLocation:o=>{pending=o.success;},moveToLocation:p=>{command=p;}})};
 camera.recordGesture(page,{type:'regionchange',detail:{type:'end',causedBy:'scale',scale:14,centerLocation:{latitude:33,longitude:119}}},'map',wx);
 assert.deepEqual(camera.view(page),{latitude:33,longitude:119,mapScale:14});
 camera.recordGesture(page,{type:'end',causedBy:'drag',detail:{scale:15}},'map',wx);
 assert.equal(writes.length,0);
 camera.locate(page,{lat:32,lng:118},'map',wx);
 pending({latitude:34,longitude:120});assert.equal(command.latitude,32);assert.equal(command.longitude,118);
 command.fail();
 assert.deepEqual(camera.view(page),{latitude:32,longitude:118,mapScale:15});
 camera.recordGesture(page,{type:'end',causedBy:'update',detail:{scale:17,centerLocation:{latitude:0,longitude:0}}},'map',wx);
 assert.equal(page.data.mapScale,15);assert.equal(page.data.latitude,32);
});

test('an explicit zoom from an observed native scale works even when it equals the previous binding',()=>{
 const writes=[],p={active:true,data:{mapScale:17,latitude:32,longitude:118},setData(patch,done){writes.push(patch);Object.assign(this.data,patch);done?.();}};
 const center={latitude:32.1,longitude:118.1};
 camera.recordGesture(p,{type:'end',causedBy:'scale',detail:{scale:16,centerLocation:center}},'map',{});
 assert.equal(writes.length,0);
 camera.zoom(p,1);assert.deepEqual(writes.map(x=>x.mapScale),[16,17]);
 assert.deepEqual(camera.view(p),{...center,mapScale:17});
});

test('missing native gesture values are read from the SDK and outdated replies cannot rewind a newer pinch',()=>{
 const pending=[],page={active:true,data:{latitude:32,longitude:118,mapScale:17},setData(){assert.fail('gesture must not command the native camera');}};
 const platform={createMapContext:()=>({getCenterLocation:o=>pending.push(o.success),getScale:o=>pending.push(o.success)})};
 const finish=center=>({type:'end',detail:{causedBy:'scale',...center}});
 camera.recordGesture(page,finish({}),'map',platform);
 const stale=pending.splice(0);
 camera.recordGesture(page,finish({}),'map',platform);
 pending[1]({scale:17.375});pending[0]({latitude:31,longitude:119});
 stale[0]({latitude:0,longitude:0});stale[1]({scale:11});
 assert.deepEqual(camera.view(page),{latitude:31,longitude:119,mapScale:17.375});
});

test('a continuous native drag refreshes fog before release and late region replies lose to the final pinch',async()=>{
 const p={active:true,data:{...viewport(),geoData:{vision:{centers:[origin],radiusM:200}}},
   setData(){assert.fail('observed viewport must not rebind the camera');}};
 const pending=[],frames=[];
 p.refreshNativePixels=()=>frames.push(fog.nativeFrame({...p.data,...camera.view(p)}));
 let signal;
 const arrivals=()=>new Promise(resolve=>{signal=resolve;});
 const api={createMapContext:()=>({getRegion:query=>{pending.push(query);signal?.();}})};
 const event=(type,extra={})=>({type,detail:{causedBy:'gesture',...extra}});
 const range=(lat,lng)=>({southwest:{latitude:lat-.004,longitude:lng-.002},northeast:{latitude:lat+.004,longitude:lng+.002}});
 camera.recordGesture(p,event('begin'),'map',api);
 assert.equal(pending.length,1);
 pending[0].success(range(32.12,119.24));const next=arrivals();pending[0].complete();
 const during=camera.view(p);
 assert.ok(Math.abs(during.longitude-119.24)<1e-7 && frames.length===1);
 await next;assert.equal(pending.length,2);
 const first=frames[0];
 pending[1].success(range(32.54,119.32));
 assert.notDeepEqual(frames[1],first,'coverage follows a held finger across multiple viewport widths');
 const last=arrivals();pending[1].complete();await last;
 camera.recordGesture(p,event('end',{scale:15.75,centerLocation:{latitude:32.6,longitude:119.4}}),'map',api);
 pending[2].success(range(10,20));pending[2].complete();
 assert.deepEqual(camera.view(p),{latitude:32.6,longitude:119.4,mapScale:15.75});
 assert.equal(p.nativeRegionTimer,null);
 camera.recordGesture(p,event('begin'),'map',api);const atHide=pending.at(-1);
 camera.cancelRegionRead(p);atHide.success(range(0,30));atHide.complete();
 assert.equal(camera.view(p).longitude,119.4);
});

test('stair-step shadow and both grain colours paint only outside the union of clear cells',()=>{
 const bounds={left:-8,top:-8,right:48,bottom:48};
 const rings=[[[.2,.1],[7,2.6],[2.6,8]],[[4,0],[11,0],[11,4],[4,4]]];
 const rows=pixels.clearRows(rings,bounds),panels=pixels.shadowRects(rows,bounds),marks=pixels.speckles(rows,bounds);
 const empty=(x,y)=>!(rows.get(y)||[]).some(([l,r])=>l<=x&&x<r);
 for(let y=bounds.top;y<bounds.bottom;y++)for(let x=bounds.left;x<bounds.right;x++){
  assert.equal(panels.filter(([l,t,r,b])=>x>=l&&x<r&&y>=t&&y<b).length,empty(x,y)?1:0);
  if(rings.some(ring=>inside([x+.5,y+.5],ring)))assert.equal(empty(x,y),false);
 }
 assert.deepEqual(new Set(marks.map(m=>m.motif.tone)),new Set(['ink','glint']));
 for(const {x,y} of marks)assert.ok(empty(x,y));
 const svg=decodeURIComponent(fog.artMask([[[.1,.1],[.7,.1],[.44,.7]]],1200,600));
 assert.match(svg,/<pattern id="grain" patternUnits="userSpaceOnUse"/);
 assert.match(svg,/fill="url\(#grain\)"/);
 assert.equal(inSvg(encodeURIComponent(svg),.4,.2),true);
});

test('native pixel flecks are fixed to the ground across camera pans and clipped away from precise visibility',()=>{
 const view={latitude:origin.lat,longitude:origin.lng,mapScale:16,viewportWidth:390,viewportHeight:844};
 const team={centers:[origin,offset(240,60)],radiusM:200};
 const win=fog.nativeWindow(view),tiles=fog.nativePixels(team,win);
 const flecks=tiles.filter(t=>[pixels.colors.ink,pixels.colors.glint].includes(t.fillColor));
 assert.ok(flecks.length>4 && flecks.length<=160);
 for(const tile of tiles)for(const point of tile.points){
  assert.ok(team.centers.every(c=>distance({lat:point.latitude,lng:point.longitude},c)>=team.radiusM-1));
 }
 const panned=fog.nativePixels(team,fog.nativeWindow({...view,longitude:view.longitude+.003}));
 const anchored=new Set(panned.map(t=>JSON.stringify(t.points)));
 assert.ok(flecks.filter(t=>anchored.has(JSON.stringify(t.points))).length>flecks.length/2);
 const spread={radiusM:300,centers:Array.from({length:12},(_,i)=>offset(210*(i%4),205*Math.floor(i/4)))};
 assert.ok(JSON.stringify(fog.nativePixels(spread,win)).length<170000);
 const remote={centers:[{lat:0,lng:0}],radiusM:200};
 const seamView=fog.nativeWindow({...view,latitude:0,longitude:179.999});
 assert.deepEqual(fog.nativePixels(remote,seamView),fog.nativePixels({...remote,centers:[]},seamView));
 for(const tile of fog.nativePixels({centers:[{lat:0,lng:179.999}],radiusM:300},seamView)){
  const xs=tile.points.map(p=>p.longitude);assert.ok(Math.max(...xs)-Math.min(...xs)<=90.000001);
 }
 assert.deepEqual(fog.nativePixels(null,win),[]);
});

test('3D pixel grid uses the same ground projection as markers after tilt, rotation, pan and zoom',()=>{
 const width=600,height=920,cssHeight=736,landmark={x:250,y:1,z:-125};
 for(const state of [{x:64,z:70,yaw:0,pitch:.88,size:2200},{x:-95,z:45,yaw:1.3,pitch:.61,size:1000}]){
  const m=modelCamera.matrix(state,width,height),plane=modelCamera.fogPlane(m,state.size,width,height,cssHeight);
  const [a,b,c,d,e,f]=plane.transform,x=landmark.x/plane.step,y=landmark.z/plane.step;
  const projected=modelCamera.project(landmark,m,width,height);
  assert.ok(Math.abs(a*x+c*y+e-projected.x)<.001 && Math.abs(b*x+d*y+f-projected.y)<.001);
  const {left,top,right,bottom}=plane.bounds;
  assert.ok(x>=left&&x<right&&y>=top&&y<bottom);
 }
});

test('day, dusk and night deepen the shadow without changing the union, drawing outlines or darkening overlaps',()=>{
 const team={centers:[origin,offset(175,0)],radiusM:200},imageId='seu-jiulonghu-v1';
 const alpha=hex=>parseInt(hex.slice(7),16)/255;
 const dayPolygons=fog.nativeFog(team,'day',frame).map(p=>p.points);
 const initialMask=osm.visionMask(team,null,imageId);
 const cutout=uri=>decodeURIComponent(uri).match(/<path fill="black" d="([^"]*)"/)[1];
 assert.ok(cutout(initialMask).length>0);
 let previous=0;
 for(const mode of ['day','dusk','night']){
  const profile=pixels.palette(mode),native=fog.nativeFog(team,mode,frame);
  const mask=osm.visionMask(team,null,imageId,mode);
  assert.equal(cutout(mask),cutout(initialMask));
  assert.deepEqual(native.map(p=>p.points),dayPolygons);
  assert.ok(native.every(p=>p.strokeWidth===0 && p.fillColor===profile.native));
  for(const tone of ['veil','deep','ink','glint'])assert.ok(decodeURIComponent(mask).includes('fill="'+profile[tone].slice(0,7)+'"'));
  const combined=1-(1-alpha(profile.veil))*(1-alpha(profile.deep));
  assert.ok(combined>previous && Math.abs(alpha(profile.native)-combined)<.04);
  previous=combined;
 }
 assert.deepEqual(pixels.palette('unknown'),pixels.palette('day'));
});
