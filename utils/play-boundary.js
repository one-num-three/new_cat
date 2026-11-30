'use strict';

const stroke='#565698';
const shade='#29264B33';
function artMask(lines,width,height){
  if(!lines.length)return '';
  const ring=lines.map(p=>Math.round(p.x*10)/10+' '+Math.round(p.y*10)/10).join(' L');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+width+' '+height+'"><path fill="#29264b" fill-opacity=".20" fill-rule="evenodd" d="M0 0H'+width+'V'+height+'H0Z M'+ring+' Z"/></svg>';
  return 'data:image/svg+xml,'+encodeURIComponent(svg);
}
// Native map polygons do not support holes. Fill the exterior between pairs of
// boundary intersections in latitude bands, including indentations in concave areas.
function nativeShade(ring,window){
  if(!window||!ring||ring.length<3)return [];
  const {count,left,right,top,bottom}=window;
  const lat=y=>Math.atan(Math.sinh(Math.PI*(1-2*y/count)))*180/Math.PI;
  const west=Math.max(-180,Math.min(left/count*360-180,...ring.map(p=>p.longitude)));
  const east=Math.min(180,Math.max(right/count*360-180,...ring.map(p=>p.longitude)));
  const ys=[...new Set([lat(top),lat(bottom),...ring.map(p=>p.latitude)])].sort((a,b)=>a-b);
  const polys=[];
  const strip=(a,b,c,d,lo,hi)=>{
    if(Math.max(b-a,c-d)<1e-9)return;
    polys.push({points:[[a,lo],[b,lo],[c,hi],[d,hi]].map(([longitude,latitude])=>({latitude,longitude})),strokeWidth:0,strokeColor:'#00000000',fillColor:shade,zIndex:0});
  };
  for(let i=1;i<ys.length;i++){
    const lo=ys[i-1],hi=ys[i],mid=(lo+hi)/2;
    if(hi<=lat(bottom)||lo>=lat(top))continue;
    const edges=[];
    for(let j=0;j<ring.length;j++){
      const a=ring[j],b=ring[(j+1)%ring.length];
      if((a.latitude>mid)===(b.latitude>mid))continue;
      const x=y=>a.longitude+(b.longitude-a.longitude)*(y-a.latitude)/(b.latitude-a.latitude);
      edges.push([x(lo),x(hi),x(mid)]);
    }
    edges.sort((a,b)=>a[2]-b[2]);
    let last=[west,west];
    for(let j=0;j+1<edges.length;j+=2){const next=edges[j];strip(last[0],next[0],next[1],last[1],lo,hi);last=edges[j+1];}
    strip(last[0],east,east,last[1],lo,hi);
  }
  return polys;
}
module.exports={stroke,artMask,nativeShade};
