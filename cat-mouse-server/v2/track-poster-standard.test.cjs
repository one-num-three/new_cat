const test=require('node:test'),assert=require('node:assert/strict');
const poster=require('../../room-tools/utils/track-poster'),catalog=require('../../utils/venue-catalog');
const layer={kind:'standard',path:'sample.png',center:{lat:31.88777433108612,lng:118.81920737398848},zoom:16,width:800,height:800};
test('the 150 m precision limit is inclusive in both the backend and the poster; rejected fixes split the route',()=>{
 const client=require('../../utils/location-policy'),server=require('./rules'),{usableSegments}=require('../../room-tools/utils/track-export');
 assert.equal(client.MAX_ACCURACY_M,server.MAX_ACCURACY_M);
 const points=[50,125,150,150.01,130].map((accuracy,i)=>({...layer.center,accuracy,sampledAt:1000+i*2000,recordedAt:1000+i*2000,segment:0,phase:'CHASING'}));
 assert.deepEqual(usableSegments(points).map(run=>run.map(p=>p.accuracy)),[[50,125,150],[130]]);
});
const sample={schema:'tracks-v1',scope:'self',coordinateSystem:'gcj02',outcome:'cat_win',players:[{role:'mouse',points:Array.from({length:11},(_,i)=>({lat:layer.center.lat+i*.00003,lng:layer.center.lng,accuracy:5,sampledAt:i*3000,recordedAt:i*3000,segment:0,phase:'CHASING'}))}]};
test('standard projection centers map and scales in expected Web Mercator direction',()=>{const c=poster.standardProject(layer.center,layer);assert.equal(c.u,.5);assert.equal(c.v,.5);const east=poster.standardProject({...layer.center,lng:layer.center.lng+.001},layer),north=poster.standardProject({...layer.center,lat:layer.center.lat+.001},layer);assert.ok(east.u>c.u);assert.ok(north.v<c.v);const expected=(256*2**layer.zoom)*.001/360/800;assert.ok(Math.abs((east.u-c.u)-expected)<1e-10);});
test('standard map rejects invalid zoom, dimensions, center and points',()=>{for(const change of [{zoom:19},{zoom:12.5},{width:0},{center:{lat:86,lng:0}},{center:{lat:31,lng:NaN}}])assert.throws(()=>poster.standardProject(layer.center,{...layer,...change}));assert.equal(poster.standardProject({lat:Infinity,lng:1},layer),null);});
test('selected map never changes statistics, including when points are beyond map',()=>{const image=catalog.get('seu-jiulonghu-v1'),standard=poster.prepare(sample,image,layer),outside=poster.prepare(sample,image,{...layer,center:{lat:32,lng:119}});assert.deepEqual(standard.metrics,outside.metrics);assert.ok(standard.metrics.distance);assert.equal(outside.omitted,11);assert.equal(outside.runs.length,0);});
test('native venues are supported in standard mode, and zero points produce no statistics',()=>{const raw={...sample,players:[{role:'cat',points:[]}]},image=catalog.get('native-gcj02-v1');const result=poster.prepare(raw,image,layer);assert.equal(result.runs.length,0);assert.equal(result.flags.length,0);assert.equal(result.metrics.calories,'');assert.equal(result.metrics.distance,'');assert.throws(()=>poster.prepare(raw,image));});
test('a general venue is framed from the player track outside the preset campuses',()=>{
 const points=[{lat:31.2380,lng:121.4902},{lat:31.2381,lng:121.4902}]
   .map((p,i)=>({...sample.players[0].points[i],...p}));
 const raw={...sample,venue:{mapId:'native-gcj02-v1'},players:[{role:'mouse',points}]};
 const view=require('./poster-map').viewport(raw,'amap');
 assert.equal(view.center.lng,121.4902);
 assert.ok(view.center.lat>31.2380&&view.center.lat<31.2381);
 const data=poster.prepare(raw,catalog.get(raw.venue.mapId),{...layer,...view,provider:'amap'});
 assert.equal(data.venueLabel,'通用实时地图');
 assert.equal(data.omitted,0);
 assert.equal(data.runs[0].length,2);
});
test('the legacy full-width map keeps its footer visible',()=>{
 const calls=[],clips=[],frame={width:941,height:1672},map={width:800,height:800};
 const ctx=new Proxy({drawImage:(...args)=>calls.push(args),rect:(...args)=>clips.push(args),measureText:()=>({width:0})},{get:(o,k)=>o[k]||(()=>{})});
 const data=poster.prepare(sample,catalog.get('native-gcj02-v1'),layer);poster.paint(ctx,map,frame,data,{},{});const r=data.mapRect;
 assert.equal(r.width,poster.WIDTH);assert.equal(r.x,0);assert.equal(r.width/r.height,map.width/map.height);
 assert.deepEqual(calls[0],[map,0,r.y,poster.WIDTH,r.height]);assert.equal(calls.filter(c=>c[0]===map).length,1);
 const [header,footer]=calls.filter(c=>c[0]===frame);
 assert.ok(header[6]+header[8]<=r.y);assert.ok(footer[6]>=r.y+r.height);assert.equal(footer[6]+footer[8],poster.HEIGHT);
 assert.ok(data.runs.flat().every(p=>p.y>header[6]+header[8]));
 assert.ok(clips.some(([x,y,w,h])=>x===0&&y===r.y&&w===poster.WIDTH&&y+h<r.y+r.height-45));
 assert.equal(data.runs[0][0].x,poster.WIDTH/2);assert.equal(data.runs[0][0].y,r.y+r.height/2);
});
test('AMap sits under the original portrait frame, with its own bottom-left credit painted last',()=>{
 const view=require('./poster-map').viewport(sample,'amap');
 const data=poster.prepare(sample,{}, {...layer,...view,provider:'amap'});
 const calls=[], map={width:800,height:800}, frame={width:941,height:1672};
 const ctx=new Proxy({drawImage:(...args)=>calls.push(args),measureText:()=>({width:0})},{get:(o,k)=>o[k]||(()=>{})});
 poster.paint(ctx,map,frame,data,{},{});
 assert.deepEqual(calls[0],[map,0,339,941,941]);
 assert.deepEqual(calls[1],[frame,0,0,941,1672]);
 const [src,sx,sy,w,h,x,y,dw,dh]=calls.at(-1);
 assert.equal(src,map);assert.equal(sx,0);assert.equal(sy+h,800);
 assert.ok(x<10 && y+dh>1660 && y+dh<=1672);
 assert.equal(dw/w,dh/h);
});
test('clipped track never labels a visible middle segment as the start or end',()=>{const points=[{...sample.players[0].points[0],lng:layer.center.lng-.02},...sample.players[0].points.slice(1,10),{...sample.players[0].points[10],lng:layer.center.lng+.02}],raw={...sample,players:[{role:'mouse',points}]};const data=poster.prepare(raw,catalog.get('native-gcj02-v1'),layer);assert.equal(data.flags.length,0);});

test('both poster layouts replace both printed names, including the shifted footer', () => {
  for (const provider of ['amap', 'tencent']) {
    const labels = [], patches = [];
    const ctx = new Proxy({
      fillText: (value, x, y) => labels.push({value, x, y}),
      fillRect: (x, y, w, h) => patches.push({x, y, w, h}),
      measureText: () => ({width: 64})
    }, {get: (obj, key) => obj[key] || (() => {})});
    const data = poster.prepare(sample, {}, {...layer, provider});
    const frame = {width:941, height:1672};
    poster.paint(ctx, {width:800, height:800}, frame, data, {}, {});
    const names = labels.filter(label => label.value === '猫鼠行迹');
    const footerOffset = provider === 'amap' ? 0 : poster.HEIGHT - frame.height;
    assert.deepEqual(names.map(({x,y}) => [x,y]), [[302,68.5], [473.5,1614.5+footerOffset]]);
    for (const {x,y} of names) {
      assert.ok(patches.some(p => p.w < 200 && p.x < x && x < p.x+p.w && p.y < y && y < p.y+p.h));
    }
  }
});
