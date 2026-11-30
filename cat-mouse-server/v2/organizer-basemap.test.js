'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('./server');
const {createBasemap}=require('./organizer/basemap');

const META='https://tiles.openfreemap.org/planet';
const template=META+'/20261122_124456_pt/{z}/{x}/{y}.pbf';
const mime='application/vnd.mapbox-vector-tile';
// One valid empty MVT layer, named "a" with layer version 2.
const vector=Buffer.from([26,5,10,1,97,120,2]);
const metadata=(src=template,headers={})=>Response.json({tilejson:'3.0.0',tiles:[src],maxzoom:14},{headers:{'cache-control':'public, max-age=3600',...headers}});
const tile=(headers={})=>new Response(vector,{headers:{'content-type':mime,'cache-control':'public, max-age=90',...headers}});
const xyz={z:'0',x:'0',y:'0'};
const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));

test('room owner tile endpoint rechecks every request and keeps vector data same-origin and restricts optional raster images to the four tile hosts',async t=>{
  const net=globalThis.fetch,calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.match(url,/^https:\/\/tiles\.openfreemap\.org\/planet/);calls.push(url);
    assert.deepEqual(Object.keys(options.headers).sort(),['Accept','User-Agent']);
    assert.equal(options.redirect,'error');
    return url===META?metadata():tile();
  });
  const ctx=await createServer({env:{NODE_ENV:'test',DATA_DIR:'memory://'}});
  t.after(()=>ctx.close());await new Promise(ok=>ctx.server.listen(0,'127.0.0.1',ok));
  const base='http://127.0.0.1:'+ctx.server.address().port;
  for(const file of ['','index.html','desk.html','screen.html','map-app/app.js']){
    const response=await net(base+'/organizer/'+file);
    assert.equal(response.status,200);assert.equal(response.headers.get('referrer-policy'),'no-referrer');
    const policy=response.headers.get('content-security-policy').split('; ');
    assert.deepEqual(policy.find(d=>d.startsWith('img-src ')).split(' ').slice(1),[
      "'self'",...['01','02','03','04'].map(n=>'https://webrd'+n+'.is.autonavi.com'),'data:'
    ]);assert.ok(policy.includes("connect-src 'self'"));
    if(file.endsWith('.html')||file==='')assert.match(await response.text(),/name="referrer" content="no-referrer"/);
  }
  const host=await ctx.store.createSession(),other=await ctx.store.createSession();
  const config={total:4,cats:1,mice:3,target:3,nickname:'测试',venueFormat:'polygon-v1',venue:{mapId:'native-gcj02-v1',lat:30,lng:118,radiusM:120,confirmed:true,
    boundary:[{lat:29.999,lng:117.999},{lat:29.999,lng:118.001},{lat:30.001,lng:118.001},{lat:30.001,lng:117.999}]}};
  const room=await ctx.service.create(host.id,config),foreign=await ctx.service.create(other.id,config);
  const post=(path,body,headers={})=>net(base+'/api/v2/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Request':'1',...headers},body:JSON.stringify(body)});
  const pair=await post('rooms/'+room.roomId+'/organizer/pair',{},{Authorization:'Bearer '+host.token});
  const login=await post('organizer/login',{code:(await pair.json()).code});
  assert.equal(login.status,200);const Cookie=login.headers.get('set-cookie').split(';')[0];
  const get=(id=room.roomId,tail='0/0/0.pbf',headers={Cookie})=>net(base+'/api/v2/organizer/workspace/rooms/'+id+'/basemap/'+tail,{headers});
  assert.equal((await get(undefined,undefined,{})).status,401);
  assert.equal((await get(undefined,undefined,{Authorization:'Bearer '+host.token})).status,401);
  assert.equal((await get(foreign.roomId)).status,403);
  for(const path of ['15/0/0.pbf','01/0/0.pbf','2/4/0.pbf','2/-1/0.pbf','2/0/4.pbf','0/0/0.pbf?url=elsewhere']){
    assert.equal((await get(undefined,path)).status,400,path);
  }
  assert.equal(calls.length,0);
  const first=await get();assert.equal(first.status,200);assert.equal(first.headers.get('content-type'),mime);
  assert.match(first.headers.get('cache-control'),/private, no-store/);assert.equal(first.headers.get('vary'),'Cookie');
  assert.deepEqual(Buffer.from(await first.arrayBuffer()),vector);
  assert.equal((await get()).status,200);assert.deepEqual(calls,[META,META+'/20261122_124456_pt/0/0/0.pbf']);
  assert.equal((await get(foreign.roomId)).status,403);
  await post('organizer/logout',{}, {Cookie});assert.equal((await get()).status,401);
  assert.equal(calls.length,2);
});

test('cache freshness follows upstream Age and private, no-store, no-cache and Vary: * responses',async()=>{
  let clock=1800000000000,count=0,cacheHeaders={'Age':'89'};
  const get=createBasemap({now:()=>clock,fetcher:async url=>url===META?metadata():(count++,tile(cacheHeaders))});
  await get(xyz);clock+=900;await get(xyz);assert.equal(count,1);
  clock+=100;await get(xyz);assert.equal(count,2);
  for(const headers of [{'Cache-Control':'no-store'},{'Cache-Control':'private, max-age=500'},{'Cache-Control':'no-cache'},{Vary:'*'}]){
    cacheHeaders=headers;clock+=2000;
    const start=count;await get(xyz);await get(xyz);assert.equal(count,start+2);
  }
  let revision=0;
  const changed=createBasemap({now:()=>clock,fetcher:async url=>url===META?metadata(template.replace('20261122',String(++revision)),{'cache-control':'max-age=1'}):(count++,tile())});
  const start=count;await changed(xyz);clock+=1000;await changed(xyz);assert.equal(count,start+2);
});

test('only approved TileJSON paths and bounded protobuf payloads are accepted, and failures can retry',async()=>{
  for(const src of ['https://example.org/{z}/{x}/{y}.pbf',template+'?open=1',template.replace('/planet/','/elsewhere/'),
    template.replace('tiles.openfreemap.org','tiles.openfreemap.org:444'),template.replace('20261122_124456_pt','..'),template.replace('{x}','{path}'),
    template+'\n']){
    const calls=[];
    const get=createBasemap({fetcher:async(url,opts)=>{calls.push(url);assert.equal(opts.redirect,'error');return metadata(src);}});
    await assert.rejects(get(xyz));assert.deepEqual(calls,[META]);
  }
  const limit=2*1024*1024;
  const failures=[()=>new Response('err',{status:503}),()=>new Response('<html>'),()=>tile({'Content-Length':String(limit+1)}),
    ()=>new Response(new Uint8Array(limit+1),{headers:{'Content-Type':mime}}),
    ()=>new Response('error',{headers:{'Content-Type':mime}}),()=>Promise.reject(new TypeError('fetch failed'))];
  for(const previous of failures){
    let attempts=0;
    const get=createBasemap({fetcher:async url=>url===META?metadata():++attempts===1?previous():tile()});
    await assert.rejects(get(xyz));assert.deepEqual(await get(xyz),vector);assert.equal(attempts,2);
  }
});

test('coalesces identical concurrent work and bounds global unique tile requests and cache footprint',async()=>{
  let release;const hold=new Promise(ok=>{release=ok;});
  let active=0,max=0,metadataCalls=0,tileCalls=0;
  const get=createBasemap({fetcher:async url=>{
    if(url===META){metadataCalls++;await nextTurn();return metadata();}
    active++;max=Math.max(max,active);tileCalls++;
    await hold;active--;return tile();
  }});
  const coord=i=>({z:'9',x:String(i),y:'0'});
  const queries=Array.from({length:40},(_,i)=>get(coord(i)));
  const duplicate=get(coord(0));
  await assert.rejects(get(coord(40)),/RATE_LIMITED/);
  assert.equal(active,8);release();await Promise.all([...queries,duplicate]);
  assert.equal(max,8);assert.equal(tileCalls,40);assert.equal(metadataCalls,1);
  await get(coord(0));assert.equal(tileCalls,40);
  for(let i=40;i<=296;i++)await get(coord(i));
  const before=tileCalls;await get(coord(0));assert.equal(tileCalls,before+1);
  const large=Buffer.alloc(1024*1024);large[0]=26;
  let largeCalls=0;const bounded=createBasemap({fetcher:async url=>{
    if(url===META)return metadata();
    largeCalls++;return new Response(large,{headers:{'Content-Type':mime,'Cache-Control':'max-age=900'}});
  }});
  for(let i=0;i<17;i++)await bounded(coord(i));
  await bounded(coord(0));assert.equal(largeCalls,18);
});
