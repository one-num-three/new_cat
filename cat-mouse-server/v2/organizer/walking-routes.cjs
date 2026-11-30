'use strict';
const path=require('node:path');
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
function at(route,d){
 const n=route.length,t=Math.max(0,Math.min(n,d));
 for(let i=1;i<route.points.length;i++){
   if(t>route.cumulative[i])continue;
   const a=route.points[i-1],b=route.points[i],f=(t-route.cumulative[i-1])/(route.cumulative[i]-route.cumulative[i-1]);
   return {x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f};
 }
 return route.points.at(-1);
}
function route(points){
 const cumulative=[0];for(let i=1;i<points.length;i++)cumulative.push(cumulative[i-1]+distance(points[i-1],points[i]));
 return {points,cumulative,length:cumulative.at(-1)};
}
function routesFor(venue,n){
 const geo=require(path.join(__dirname,'web','venues',venue.mapId+'.json')),segments=[];
 const metres=111320*Math.cos(venue.lat*Math.PI/180);
 // 按原步道相邻节点插值，并在活动边界处分段，避免穿过湖面或建筑。
 for(const f of geo.features.filter(f=>f.k==='path'||f.k==='road'))for(const line of f.rings){
   let segment=[];
   const finish=()=>{if(segment.length>=2){const r=route(segment);if(r.length>=20)segments.push(r);}segment=[];};
   for(let j=1;j<line.length;j++){
     const a=line[j-1],b=line[j],length=Math.hypot((b[0]-a[0])*metres,(b[1]-a[1])*111320),parts=Math.max(1,Math.ceil(length/5));
     for(let k=j===1?0:1;k<=parts;k++){
       const x=(a[0]+(b[0]-a[0])*k/parts-venue.lng)*metres,y=(a[1]+(b[1]-a[1])*k/parts-venue.lat)*111320;
       if(Math.hypot(x,y)>venue.radiusM*.9){finish();continue;}
       const p={x,y};if(!segment.length||distance(segment.at(-1),p)>.1)segment.push(p);
     }
   }finish();
 }
 const samples=segments.flatMap(r=>Array.from({length:Math.max(2,Math.ceil(r.length/18))},(_,i)=>{
   const d=Math.min(r.length,i*18);return {route:r,offset:d,p:at(r,d)};
 }));
 samples.sort((a,b)=>Math.hypot(a.p.x,a.p.y)-Math.hypot(b.p.x,b.p.y));
 if(!samples.length)throw Error('NO_SIMULATION_PATH');
 const shared=samples[0],picked=[];
 for(let i=0;i<n;i++){
   let start=shared;
   if(i>1){
     let best=-1;
     for(const candidate of samples){
       const nearest=Math.min(...picked.map(p=>distance(candidate.p,p)));
       if(nearest>best){start=candidate;best=nearest;}
     }
   }
   const lo=i<2?Math.max(0,Math.min(start.route.length-26,start.offset-12)):0;
   const hi=i<2?Math.min(start.route.length,lo+26):start.route.length,span=hi-lo;
   const phase=i===1?Math.min(hi,lo+19):Math.max(lo,Math.min(hi,start.offset));
   const speed=1.05+(i%6)*.18;
   const walk=secs=>{const t=(phase-lo+secs*speed)%(2*span);return at(start.route,lo+(t<span?t:2*span-t));};
   picked.push(walk(0));picked[picked.length-1].walk=walk;
 }
 return picked.map(p=>p.walk);
}
module.exports={routesFor};
