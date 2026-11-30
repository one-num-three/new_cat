'use strict';

// The upstream receives only the public tile coordinate. Never forward request headers or room IDs.
const METADATA='https://tiles.openfreemap.org/planet';
const TEMPLATE=/^https:\/\/tiles\.openfreemap\.org\/planet\/[a-zA-Z0-9_-]{1,100}\/\{z\}\/\{x\}\/\{y\}\.pbf$/;
const MAX_TILE=2*1024*1024, MAX_CACHE=16*1024*1024;
const MVT='application/vnd.mapbox-vector-tile';
const nativeVenue=require('../../shared/native-venue');
function tileKey({z,x,y}){
  if(![z,x,y].every(v=>typeof v==='string'&&/^(0|[1-9]\d{0,4})$/.test(v))||+z>14||+x>=2**+z||+y>=2**+z)throw Error('INVALID_CONFIG');
  return [z,x,y].join('/');
}

function freshFor(headers,now,cap){
  const control=headers.get('cache-control')||'';
  if(headers.get('vary')?.split(',').some(v=>v.trim()==='*'))return 0;
  if(/(?:^|,)\s*(no-store|no-cache|private)(?=\s*[,=]|\s*$)/i.test(control))return 0;
  const lifetime=(control.match(/(?:^|,)\s*s-maxage=(\d+)(?=\s*,|\s*$)/i)||control.match(/(?:^|,)\s*max-age=(\d+)(?=\s*,|\s*$)/i))?.[1];
  const responseDate=Date.parse(headers.get('date'));
  const apparentAge=Math.max(0,now-(Number.isFinite(responseDate)?responseDate:now));
  const age=Math.max(apparentAge,Number(headers.get('age')||0)*1000);
  const ttl=lifetime===undefined?Date.parse(headers.get('expires'))-(Number.isFinite(responseDate)?responseDate:now):Number(lifetime)*1000;
  return Math.min(cap,Math.max(0,ttl-age))||0;
}

async function bounded(response,limit){
  if(Number(response.headers.get('content-length'))>limit){
    await response.body?.cancel();
    throw Error('BASEMAP_UNAVAILABLE');
  }
  const chunks=[];let size=0;
  for await(const chunk of response.body||[]){
    size+=chunk.length;
    if(size>limit)throw Error('BASEMAP_UNAVAILABLE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,size);
}

function createBasemap({fetcher=globalThis.fetch,now=Date.now}={}){
  const cache=new Map(),pending=new Map(),waiting=[];
  let bytes=0,active=0,metadata=null,loading=null;
  async function request(url,accept){
    const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(7000),
      headers:{'User-Agent':'CatMouseOrganizer/1.0 (+https://seu-link.fit/catmouse/organizer/)',Accept:accept}});
    if(!response.ok){await response.body?.cancel();throw Error('BASEMAP_UNAVAILABLE');}
    return response;
  }
  async function readTemplate(){
    const r=await request(METADATA,'application/json');
    if(r.headers.get('content-type')?.split(';')[0]!=='application/json'){await r.body?.cancel();throw Error('BASEMAP_UNAVAILABLE');}
    const data=JSON.parse(await bounded(r,256*1024));
    if((data.scheme&&data.scheme!=='xyz')||!Array.isArray(data.tiles)||data.tiles.length!==1||typeof data.tiles[0]!=='string'||!TEMPLATE.test(data.tiles[0]))throw Error('BASEMAP_UNAVAILABLE');
    const expires=now()+freshFor(r.headers,now(),3600000);
    metadata={template:data.tiles[0],expires};
    return metadata.template;
  }
  async function template(){
    if(metadata&&metadata.expires>now())return metadata.template;
    if(!loading)loading=readTemplate().finally(()=>{loading=null;});
    return loading;
  }
  function remove(key){bytes-=cache.get(key).data.length;cache.delete(key);}
  function remember(key,data,ttl){
    if(!ttl)return;
    while(cache.size>=256||bytes+data.length>MAX_CACHE)remove(cache.keys().next().value);
    cache.set(key,{data,expires:now()+ttl});bytes+=data.length;
  }
  async function loadTile(url){
    if(active>=8)await new Promise(resolve=>waiting.push(resolve));
    else active++;
    try{
      const r=await request(url,MVT);
      const mime=r.headers.get('content-type')?.split(';')[0];
      if(r.status!==204&&![MVT,'application/x-protobuf','application/octet-stream'].includes(mime)){
        await r.body?.cancel();throw Error('BASEMAP_UNAVAILABLE');
      }
      const data=await bounded(r,MAX_TILE);
      if(data.length&&data[0]!==26)throw Error('BASEMAP_UNAVAILABLE');
      remember(url,data,freshFor(r.headers,now(),86400000));
      return data;
    }finally{
      const next=waiting.shift();
      if(next)next();else active--;
    }
  }
  return async params=>{
    const key=tileKey(params);
    const pattern=await template();
    const url=pattern.replace('{z}/{x}/{y}',key),hit=cache.get(url);
    if(hit){
      if(hit.expires>now()){cache.delete(url);cache.set(url,hit);return hit.data;}
      remove(url);
    }
    if(pending.has(url))return pending.get(url);
    if(pending.size>=40)throw Error('RATE_LIMITED');
    const job=loadTile(url).finally(()=>pending.delete(url));
    pending.set(url,job);
    return job;
  };
}

function registerBasemap({app,prefix,identity,permitted,rateLimit,route}){
  const getTile=createBasemap();
  app.get(prefix+'/rooms/:id/basemap/:z/:x/:y.pbf',async(req,res)=>{
    res.set({'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'});
    try{
      const access=await identity(req);
      const room=await permitted(access,req.params.id,false);
      if(room.state.venue.mapId!==nativeVenue.id)throw Error('INVALID_CONFIG');
      if(Object.keys(req.query).length)throw Error('INVALID_CONFIG');
      tileKey(req.params);
      rateLimit('basemap:'+access.actor,360,60000);
      let data;
      try{data=await getTile(req.params);}
      catch(error){
        if(error.message==='RATE_LIMITED')throw error;
        return res.status(502).json({error:'BASEMAP_UNAVAILABLE'});
      }
      res.type(MVT).send(data);
    }catch(error){
      await route(()=>{throw error;})(req,res);
    }
  });
}

module.exports={createBasemap,registerBasemap};
