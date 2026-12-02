'use strict';

// Tencent Static Map v2: the server requests only a map centre, never the route.
const WIDTH=800, HEIGHT=800, MAX_BYTES=5*1024*1024;
const RAD=Math.PI/180, DEG=180/Math.PI;
const fail=code=>{throw Error(code);};
const world=p=>({x:(p.lng+180)/360,y:(1-Math.log(Math.tan(Math.PI/4+p.lat*RAD/2))/Math.PI)/2});
const latOf=y=>(2*Math.atan(Math.exp((1-2*y)*Math.PI))-Math.PI/2)*DEG;
function viewport(raw){
 if(raw?.schema!=='tracks-v1'||raw.scope!=='self'||raw.coordinateSystem!=='gcj02'||raw.players?.length!==1)fail('POSTER_MAP_EMPTY');
 const source=raw.players[0].points,points=Array.isArray(source)?source.filter(p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lng)&&Number.isFinite(p.accuracy)&&p.accuracy>=0&&p.accuracy<=50):[];
 if(!points.length)fail('POSTER_MAP_EMPTY');
 // Tencent documents this coverage range for static map centre coordinates.
 if(points.some(p=>p.lat<3.5||p.lat>53||p.lng<73.5||p.lng>135))fail('POSTER_MAP_UNAVAILABLE');
 let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
 for(const p of points){const q=world(p);minX=Math.min(minX,q.x);maxX=Math.max(maxX,q.x);minY=Math.min(minY,q.y);maxY=Math.max(maxY,q.y);}
 const center={lat:Number(latOf((minY+maxY)/2).toFixed(6)),lng:Number(((minX+maxX)*180-180).toFixed(6))};
 // 20% margin allows for the start/end flags and label decorations.
 const span=Math.max(maxX-minX,maxY-minY,1e-12),fit=Math.floor(Math.log2((WIDTH*.8)/(256*span)));
 if(fit<4)fail('POSTER_MAP_UNAVAILABLE');
 return {center,zoom:Math.min(18,fit),width:WIDTH,height:HEIGHT};
}
async function getMap(raw,key,fetcher=globalThis.fetch){
 if(typeof key!=='string'||!key.trim())fail('POSTER_MAP_NOT_CONFIGURED');
 const view=viewport(raw),url=new URL('https://apis.map.qq.com/ws/staticmap/v2/');
 for(const [k,v] of Object.entries({center:view.center.lat+','+view.center.lng,zoom:view.zoom,size:'800*800',maptype:'roadmap',scale:1,format:'png',key:key.trim()}))url.searchParams.set(k,String(v));
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
 try{
  const res=await fetcher(url.toString(),{signal:controller.signal,redirect:'error',headers:{Accept:'image/png'}});
  if(!res.ok||!/^image\/png(?:\s*;|$)/i.test(res.headers.get('content-type')||''))fail('POSTER_MAP_UNAVAILABLE');
  const declared=Number(res.headers.get('content-length'));if(Number.isFinite(declared)&&declared>MAX_BYTES)fail('POSTER_MAP_UNAVAILABLE');
  if(!res.body?.getReader)fail('POSTER_MAP_UNAVAILABLE');
  const reader=res.body.getReader(),chunks=[];let total=0;
  try{for(;;){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>MAX_BYTES){await reader.cancel();fail('POSTER_MAP_UNAVAILABLE');}chunks.push(Buffer.from(part.value));}}finally{reader.releaseLock();}
  const png=Buffer.concat(chunks);if(png.length<33||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||png.toString('ascii',12,16)!=='IHDR'||png.readUInt32BE(16)!==WIDTH||png.readUInt32BE(20)!==HEIGHT)fail('POSTER_MAP_UNAVAILABLE');
  return {pngBase64:png.toString('base64'),...view};
 }catch(_e){fail('POSTER_MAP_UNAVAILABLE');}finally{clearTimeout(timer);}
}
function register({app,route,auth,rateLimit,service,env,fetcher}){
 app.post('/api/v2/matches/:id/poster-map',route(async req=>{
  const actor=await auth(req);rateLimit('poster-map:'+actor,15,60000);
  const raw=await service.exportTracks(req.params.id,actor,'self');
  return getMap(raw,env.TENCENT_MAP_KEY,fetcher);
 }));
}
module.exports={register,viewport,getMap,WIDTH,HEIGHT,MAX_BYTES};
