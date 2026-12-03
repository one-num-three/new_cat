'use strict';

function world(p,zoom) {
  const n=256*2**zoom, sin=Math.sin(Math.max(-85,Math.min(85,p.lat))*Math.PI/180);
  return {x:(p.lng+180)*n/360,y:(.5-Math.log((1+sin)/(1-sin))/(4*Math.PI))*n};
}
function fit(points,width,height,maxScale,minScale=0){
  if(!points.length)return null;
  const xs=points.map(p=>p.x),ys=points.map(p=>p.y);
  const left=Math.min(...xs),right=Math.max(...xs),top=Math.min(...ys),bottom=Math.max(...ys);
  return {x:(left+right)/2,y:(top+bottom)/2,scale:Math.max(minScale,Math.min(maxScale,width/Math.max(1e-9,right-left),height/Math.max(1e-9,bottom-top)))};
}
function initialNative(points,width,height){
  const isOutline=points.length>=3;
  const coordinates=points.map(p=>world(p,0));
  // A local field or pair can straddle the date line. Fit one continuous world copy.
  const anchor=coordinates[0]?.x;
  for(const p of coordinates)p.x+=256*Math.round((anchor-p.x)/256);
  const b=fit(coordinates,Math.max(80,width*(isOutline?.84:.72)),Math.max(100,height*(isOutline?.62:.52)),2**19,2**3);
  if(!b)return {};
  const rawScale=Math.floor(Math.log2(b.scale));
  const mapScale=isOutline?Math.min(18,Math.max(14,rawScale)):rawScale;
  let longitude=b.x/256*360-180;
  if(longitude>180)longitude-=360;
  else if(longitude< -180)longitude+=360;
  return {mapScale,latitude:Math.atan(Math.sinh(Math.PI*(1-2*b.y/256)))*180/Math.PI,longitude};
}
// Keep an established view briefly, then accelerate and settle without overshoot.
const ENTRY_MS=760;
function entranceProgress(elapsed){
  const t=Math.max(0,Math.min(1,(elapsed-65)/(ENTRY_MS-65)));
  return t*t*(3-2*t);
}
function playEntrance(draw,{now=Date.now,later=setTimeout,clear=clearTimeout}={}){
  const start=now();let timer=null,stopped=false;
  const frame=()=>{
    if(stopped)return;
    const progress=entranceProgress(now()-start);
    draw(progress);
    if(!stopped&&progress<1)timer=later(frame,32);
  };
  frame();
  return ()=>{stopped=true;if(timer!=null)clear(timer);};
}
module.exports={fit,initialNative,entranceProgress,playEntrance,ENTRY_MS};
