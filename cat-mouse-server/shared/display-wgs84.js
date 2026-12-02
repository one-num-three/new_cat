'use strict';
const {wgs84togcj02}=require('./vendor/coordtransform');

// Invert the project's approximate display transform. Match logic keeps its GCJ-02 positions.
function gcjToWgs(p,crs){
  if(crs!=='gcj02'||!p||!Number.isFinite(p.lat)||!Number.isFinite(p.lng)||Math.abs(p.lat)>=85||Math.abs(p.lng)>180)return null;
  let lng=p.lng,lat=p.lat;
  for(let i=0;i<8;i++){
    const q=wgs84togcj02(lng,lat),dx=q[0]-p.lng,dy=q[1]-p.lat;
    lng-=dx;lat-=dy;
    if(Math.max(Math.abs(dx),Math.abs(dy))<1e-10)return {lng,lat};
  }
  return null;
}
module.exports={gcjToWgs};
