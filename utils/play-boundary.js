'use strict';

const stroke='#357a38';
const shade='#29264B33';
function artMask(lines,width,height){
  if(!lines.length)return '';
  const ring=lines.map(p=>Math.round(p.x*10)/10+' '+Math.round(p.y*10)/10).join(' L');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+width+' '+height+'"><path fill="#29264b" fill-opacity=".20" fill-rule="evenodd" d="M0 0H'+width+'V'+height+'H0Z M'+ring+' Z"/></svg>';
  return 'data:image/svg+xml,'+encodeURIComponent(svg);
}
// Native map polygons do not support holes. Fill the exterior between pairs of
// boundary intersections in latitude bands, including indentations in concave areas.
function nativeShade(ring,frames){
  if(!ring||ring.length<3||!frames?.length)return [];
  const polys=[];
  const reference=ring[0].longitude;
  // Unwrap the whole venue together; a date-line venue must remain small even
  // when the viewport is on the opposite side of the world.
  const vertices=ring.map(p=>({lat:p.latitude,lng:reference+((p.longitude-reference+540)%360)-180}));
  const center=(Math.min(...vertices.map(p=>p.lng))+Math.max(...vertices.map(p=>p.lng)))/2;
  for(const [west,south,east,north] of frames){
    const shift=360*Math.round(((west+east)/2-center)/360);
    const ys=[...new Set([south,north,...vertices.map(p=>p.lat).filter(y=>y>south&&y<north)])].sort((a,b)=>a-b);
    const strip=(left,right,lo,hi)=>{
      // Add a row wherever a sloping side enters/exits the viewport, then
      // clamping both endpoints gives the exact visible trapezoid in each row.
      const rows=[0,1];
      for(const [a,b] of [left,right])if(a!==b){
        for(const x of [west,east]){const t=(x-a)/(b-a);if(t>0&&t<1)rows.push(t);}
      }
      rows.sort((a,b)=>a-b);
      const x=(edge,t)=>Math.max(west,Math.min(east,edge[0]+t*(edge[1]-edge[0])));
      for(let i=1;i<rows.length;i++){
        const t=rows[i-1],u=rows[i];
        const l=x(left,t),r=x(right,t),l2=x(left,u),r2=x(right,u);
        if(u<=t||Math.max(r-l,r2-l2)<1e-9)continue;
        const a=lo+t*(hi-lo),b=lo+u*(hi-lo);
        polys.push({points:[[l,a],[r,a],[r2,b],[l2,b]].map(([longitude,latitude])=>({latitude,longitude})),strokeWidth:0,strokeColor:'#00000000',fillColor:shade,zIndex:0});
      }
    };
    for(let i=1;i<ys.length;i++){
      const lo=ys[i-1],hi=ys[i],mid=(lo+hi)/2,edges=[];
      for(let j=0;j<vertices.length;j++){
        const a=vertices[j],b=vertices[(j+1)%vertices.length];
        if((a.lat>mid)===(b.lat>mid))continue;
        const x=y=>a.lng+shift+(b.lng-a.lng)*(y-a.lat)/(b.lat-a.lat);
        edges.push([x(lo),x(hi),x(mid)]);
      }
      edges.sort((a,b)=>a[2]-b[2]);
      let last=[west,west];
      for(let j=0;j+1<edges.length;j+=2){strip(last,edges[j],lo,hi);last=edges[j+1];}
      strip(last,[east,east],lo,hi);
    }
  }
  return polys;
}
module.exports={stroke,artMask,nativeShade};
