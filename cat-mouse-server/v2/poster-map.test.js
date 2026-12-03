'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {viewport,getMap,register}=require('./poster-map');
const sample={schema:'tracks-v1',scope:'self',coordinateSystem:'gcj02',players:[{id:'viewer',points:[{lat:31.887,lng:118.819,accuracy:5},{lat:31.889,lng:118.821,accuracy:5}]}]};
const clone=o=>JSON.parse(JSON.stringify(o));
function png(width=800,height=800){const b=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(b);b.writeUInt32BE(13,8);b.write('IHDR',12);b.writeUInt32BE(width,16);b.writeUInt32BE(height,20);return b;}
function response(bytes=png(),type='image/png'){return new Response(bytes,{status:200,headers:{'content-type':type}});}
test('viewport centers and fits authorized valid points in a north-up 800 square',()=>{
 const r=viewport(sample);assert.equal(r.width,800);assert.equal(r.height,800);assert.ok(r.zoom>=4&&r.zoom<=18);assert.ok(r.center.lat>31.887&&r.center.lat<31.889);assert.equal(r.center.lng,118.82);
 const testPoint=p=>{const x=(p.lng-r.center.lng)/360*256*2**r.zoom;const merc=lat=>Math.log(Math.tan(Math.PI/4+lat*Math.PI/360));const y=(merc(r.center.lat)-merc(p.lat))/(2*Math.PI)*256*2**r.zoom;assert.ok(Math.abs(x)<320&&Math.abs(y)<320);};sample.players[0].points.forEach(testPoint);
});
test('no usable points and unsupported geographic bounds fail closed',()=>{
 const s=clone(sample);s.players[0].points=[{lat:31,lng:118,accuracy:150}];assert.equal(viewport(s).center.lng,118);
 s.players[0].points[0].accuracy=150.01;assert.throws(()=>viewport(s),/POSTER_MAP_EMPTY/);
 s.players[0].points=[{lat:2,lng:118,accuracy:1}];assert.throws(()=>viewport(s),/POSTER_MAP_UNAVAILABLE/);
 s.players[0].points=[{lat:4,lng:74,accuracy:1},{lat:52,lng:134,accuracy:1}];assert.throws(()=>viewport(s),/POSTER_MAP_UNAVAILABLE/);
});
test('key remains server-side and upstream request contains only map centre and non-sensitive settings',async()=>{
 let seen;const out=await getMap(sample,'fixture-test-key',async(url,options)=>{seen={url:new URL(url),options};return response();});
 assert.deepEqual([...seen.url.searchParams.keys()].sort(),['center','format','key','maptype','scale','size','zoom']);
 assert.deepEqual(seen.options.headers, { Accept: 'image/png', Referer: 'https://seu-link.fit/' });
 assert.equal(seen.url.origin,'https://apis.map.qq.com');assert.equal(seen.url.pathname,'/ws/staticmap/v2/');assert.equal(seen.url.searchParams.get('size'),'800*800');assert.equal(seen.url.searchParams.get('maptype'),'roadmap');assert.equal(seen.options.redirect,'error');
 assert.equal(out.pngBase64,png().toString('base64'));assert.equal(JSON.stringify(out).includes('fixture-test-key'),false);assert.equal(JSON.stringify(out).includes('31.887'),false);
});
test('upstream failures, oversized or invalid images are sanitized',async()=>{
 await assert.rejects(getMap(sample,'',async()=>{throw Error('not called');}),/POSTER_MAP_NOT_CONFIGURED/);
 for(const fn of [async()=>{throw Error('fixture-test-key center=31.887,118.819');},async()=>response(Buffer.from('bad'),'application/json'),async()=>response(png(100,800)),async()=>new Response(new Uint8Array(5*1024*1024+1),{headers:{'content-type':'image/png'}})]){
  await assert.rejects(getMap(sample,'fixture-test-key',fn),e=>e.message==='POSTER_MAP_UNAVAILABLE'&&!e.message.includes('fixture-test-key')&&!e.message.includes('31.887'));
 }
});
test('authorized AMap request uses longitude first and caps zoom at 17', async () => {
  let handler, requested;
  const raw=clone(sample);
  raw.players[0].points.length=1;
  register({app:{post:(_,fn)=>{handler=fn;}},route:fn=>fn,auth:async()=>'viewer',rateLimit:()=>{},
    service:{exportTracks:async()=>raw},env:{AMAP_WEB_SERVICE_KEY:'test-amap',TENCENT_MAP_KEY:'test-tencent'},
    fetcher:async(url,opts)=>{requested=new URL(url);assert.equal(opts.redirect,'error');return response();}});
  const out=await handler({params:{id:'m'}});
  assert.equal(requested.origin+requested.pathname,'https://restapi.amap.com/v3/staticmap');
  assert.deepEqual(Object.fromEntries(requested.searchParams),{
    location:'118.819,31.887',zoom:'17',size:'800*800',scale:'1',key:'test-amap'
  });
  assert.equal(out.provider,'amap');
  assert.equal(out.zoom,18);
  // Two real AMap level-17 images shifted by 121 px west and 142 px north.
  const {standardProject}=require('../../room-tools/utils/track-poster');
  const projected=standardProject({lat:31.883015,lng:118.8274},
    {...out,center:{lat:31.882368,lng:118.828049}});
  assert.ok(Math.abs((projected.u-.5)*800+121)<1);
  assert.ok(Math.abs((projected.v-.5)*800+142)<1);
  assert.equal(JSON.stringify(out).includes('test-amap'),false);
  const rejectPlatform=async()=>response('{"status":"0","infocode":"10009","info":"test-amap"}','application/json');
  await assert.rejects(getMap(raw,'test-amap',rejectPlatform,'amap'),{message:'POSTER_MAP_AMAP_PLATFORM'});
});
test('Tencent daily limit returns a stable code without forwarding provider details', async () => {
  const fetcher = async () => response(JSON.stringify({ status: 121, message: 'fixture-test-key' }), 'application/json');
  await assert.rejects(getMap(sample, 'fixture-test-key', fetcher), { message: 'POSTER_MAP_DAILY_LIMIT' });
});
test('route authenticates and requests only the caller self track before using upstream',async()=>{
 let handler,seen=[],calls=0;const app={post:(path,fn)=>{assert.equal(path,'/api/v2/matches/:id/poster-map');handler=fn;}};
 register({app,route:fn=>fn,auth:async req=>{if(!req.authorized)throw Error('UNAUTHENTICATED');return 'viewer';},rateLimit:(...args)=>seen.push(args),service:{exportTracks:async(...args)=>{seen.push(args);return sample;}},env:{TENCENT_MAP_KEY:'fixture-test-key'},fetcher:async()=>{calls++;return response();}});
 await assert.rejects(handler({params:{id:'match'},authorized:false}),/UNAUTHENTICATED/);assert.equal(calls,0);assert.equal(seen.length,0);
 await handler({params:{id:'match'},authorized:true});assert.deepEqual(seen,[['poster-map:viewer',15,60000],['match','viewer','self']]);assert.equal(calls,1);
});
