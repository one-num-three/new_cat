'use strict';
const {acceptsAccuracy}=require('./rules');

// Request only the map centre. The authorized route is painted on the phone.
const WIDTH=800, HEIGHT=800, MAX_BYTES=5*1024*1024;
const RAD=Math.PI/180, DEG=180/Math.PI;
const fail=code=>{throw Error(code);};
const world=p=>({x:(p.lng+180)/360,y:(1-Math.log(Math.tan(Math.PI/4+p.lat*RAD/2))/Math.PI)/2});
const latOf=y=>(2*Math.atan(Math.exp((1-2*y)*Math.PI))-Math.PI/2)*DEG;
function viewport(raw,provider='tencent'){
 if(raw?.schema!=='tracks-v1'||raw.scope!=='self'||raw.coordinateSystem!=='gcj02'||raw.players?.length!==1)fail('POSTER_MAP_EMPTY');
 const source=raw.players[0].points,points=Array.isArray(source)?source.filter(p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lng)&&acceptsAccuracy(p.accuracy)):[];
 if(!points.length)fail('POSTER_MAP_EMPTY');
 // Tencent documents this coverage range for static map centre coordinates.
 if(points.some(p=>p.lat<3.5||p.lat>53||p.lng<73.5||p.lng>135))fail('POSTER_MAP_UNAVAILABLE');
 let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
 for(const p of points){const q=world(p);minX=Math.min(minX,q.x);maxX=Math.max(maxX,q.x);minY=Math.min(minY,q.y);maxY=Math.max(maxY,q.y);}
 // Fit the track between the header and footer of the original portrait
 // frame. The start/finish flags extend upward from their ground positions.
 const amap = provider === 'amap';
 const span = Math.max((maxX-minX)/(amap ? .74 : .8), (maxY-minY)/(amap ? .50 : .8), 1e-12);
 const fit = Math.floor(Math.log2(WIDTH/(256*span)));
 if(fit<4)fail('POSTER_MAP_UNAVAILABLE');
 const zoom = Math.min(18,fit);
 const shift = amap ? Math.max(0,(maxY-minY)/2-.19*HEIGHT/(256*2**zoom)) : 0;
 const center={lat:Number(latOf((minY+maxY)/2-shift).toFixed(6)),lng:Number(((minX+maxX)*180-180).toFixed(6))};
 return {center,zoom,width:WIDTH,height:HEIGHT};
}
const amapErrors = new Map([
  ['10009','POSTER_MAP_AMAP_PLATFORM'],
  ['10005','POSTER_MAP_AMAP_IP'],
  ['10001','POSTER_MAP_AMAP_AUTH'],
  ['10002','POSTER_MAP_AMAP_AUTH'],
  ['10012','POSTER_MAP_AMAP_AUTH'],
  ['10003','POSTER_MAP_DAILY_LIMIT']
]);
async function getMap(raw,key,fetcher=globalThis.fetch,provider='tencent'){
 if(typeof key!=='string'||!key.trim())fail('POSTER_MAP_NOT_CONFIGURED');
 const view = viewport(raw,provider), {lat,lng} = view.center;
 const amap = provider === 'amap';
 const url = new URL(amap?'https://restapi.amap.com/v3/staticmap':'https://apis.map.qq.com/ws/staticmap/v2/');
 const fields = amap?{location:lng+','+lat}:{center:lat+','+lng,maptype:'roadmap',format:'png'};
 // Return the 256px-world zoom used by all existing clients. In AMap's
 // scale=1 static images, levels 14, 16 and 17 measured 512px per tile.
 const requestZoom = amap ? view.zoom - 1 : view.zoom;
 url.search = new URLSearchParams({...fields,zoom:requestZoom,size:'800*800',scale:1,key:key.trim()});
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);
 try{
  // Identify our gateway for Tencent's domain whitelist. Never forward client headers.
  const headers = { Accept: 'image/png' };
  if (!amap) headers.Referer = 'https://seu-link.fit/';
  const res=await fetcher(url.toString(),{signal:controller.signal,redirect:'error',headers});
  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const jsonError = type === 'application/json';
  if (!jsonError && (!res.ok || type !== 'image/png')) fail('POSTER_MAP_UNAVAILABLE');
  const limit = jsonError ? 8192 : MAX_BYTES;
  const declared=Number(res.headers.get('content-length'));if(Number.isFinite(declared)&&declared>limit)fail('POSTER_MAP_UNAVAILABLE');
  if(!res.body?.getReader)fail('POSTER_MAP_UNAVAILABLE');
  const reader=res.body.getReader(),chunks=[];let total=0;
  try{for(;;){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>limit){await reader.cancel();fail('POSTER_MAP_UNAVAILABLE');}chunks.push(Buffer.from(part.value));}}finally{reader.releaseLock();}
  if (jsonError) {
    const {status,infocode} = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (amap) fail(amapErrors.get(String(infocode)) || 'POSTER_MAP_UNAVAILABLE');
    if (Number(status) === 121) fail('POSTER_MAP_DAILY_LIMIT');
    fail('POSTER_MAP_UNAVAILABLE');
  }
  const png=Buffer.concat(chunks);if(png.length<33||!png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||png.toString('ascii',12,16)!=='IHDR'||png.readUInt32BE(16)!==WIDTH||png.readUInt32BE(20)!==HEIGHT)fail('POSTER_MAP_UNAVAILABLE');
  return {pngBase64:png.toString('base64'),provider,...view};
 } catch (error) {
   fail([...amapErrors.values()].includes(error?.message) ? error.message : 'POSTER_MAP_UNAVAILABLE');
 } finally { clearTimeout(timer); }
}
function register({app,route,auth,rateLimit,service,env,fetcher}){
 app.post('/api/v2/matches/:id/poster-map',route(async req=>{
  const actor=await auth(req);rateLimit('poster-map:'+actor,15,60000);
  const raw=await service.exportTracks(req.params.id,actor,'self');
  if (env.AMAP_WEB_SERVICE_KEY?.trim()) return getMap(raw,env.AMAP_WEB_SERVICE_KEY,fetcher,'amap');
  return getMap(raw,env.TENCENT_MAP_KEY,fetcher);
 }));
}
module.exports={register,viewport,getMap,WIDTH,HEIGHT,MAX_BYTES};
