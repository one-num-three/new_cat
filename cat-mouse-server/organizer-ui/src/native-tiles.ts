import {gcjToWgs} from '../../../utils/display-wgs84.js';
import type {Camera,Screen} from './cartography';
import type {Place} from './types';

const circumference=2*Math.PI*6378137;
const rad=Math.PI/180;
export function mercator(p:Place){
  return {x:(p.lng+180)/360,y:(1-Math.asinh(Math.tan(p.lat*rad))/Math.PI)/2};
}
export function nativePlane(center:Place){
  const wgs=gcjToWgs(center,'gcj02');
  if(!wgs)return null;
  const origin=mercator(wgs),span=circumference*Math.cos(wgs.lat*rad);
  function world(p:Place):Screen{
    const coord=gcjToWgs(p,'gcj02');
    if(!coord)return {x:NaN,y:NaN};
    const uv=mercator(coord),dx=uv.x-origin.x;
    return {x:(dx-Math.round(dx))*span,y:(uv.y-origin.y)*span};
  }
  return {origin,span,world};
}
type Plane=NonNullable<ReturnType<typeof nativePlane>>;
export type MapTile={id:string;z:number;col:number;row:number;x:number;y:number;size:number};
export function viewportTiles(plane:Plane,cam:Camera,width:number,height:number){
  const worldPixels=plane.span*cam.scale;
  const z=Math.max(0,Math.min(14,Math.round(Math.log2(worldPixels/256))));
  const n=2**z,size=worldPixels/n;
  const left=plane.origin.x*worldPixels+cam.cx*cam.scale-width/2;
  const top=plane.origin.y*worldPixels+cam.cy*cam.scale-height/2;
  const tiles:MapTile[]=[];
  for(let y=Math.max(0,Math.floor(top/size));y<Math.min(n,Math.ceil((top+height)/size));y++){
    for(let col=Math.floor(left/size);col<Math.ceil((left+width)/size);col++){
      const x=((col%n)+n)%n;
      tiles.push({id:z+'/'+col+'/'+y,z,col:x,row:y,x:col*size-left,y:y*size-top,size});
    }
  }
  return tiles;
}

// The source selection areas in GCJ-02: Xuanwu source-v1 selection bbox and both OSM campus query bounds.
// They deliberately exclude stray outer points on roads extending beyond the mapped sites.
const regions:Record<string,[number,number,number,number]>={
  'xuanwu-v4':[118.785209,32.060946,118.800188,32.073924],
  'seu-jiulonghu-v1':[118.808156,31.877955,118.833107,31.895906],
  'seu-sipailou-v1':[118.785208,32.049948,118.802184,32.059924]
};
export function localCoverage(plane:Plane,cam:Camera,w:number,h:number){
  let best:{id:string;left:number;top:number;right:number;bottom:number}|null=null,area=0;
  for(const [id,[west,south,east,north]] of Object.entries(regions)){
    const a=plane.world({lng:west,lat:north}),b=plane.world({lng:east,lat:south});
    const left=(a.x-cam.cx)*cam.scale+w/2,top=(a.y-cam.cy)*cam.scale+h/2;
    const right=(b.x-cam.cx)*cam.scale+w/2,bottom=(b.y-cam.cy)*cam.scale+h/2;
    const visible=Math.max(0,Math.min(w,right)-Math.max(0,left))*Math.max(0,Math.min(h,bottom)-Math.max(0,top));
    if(visible>area){best={id,left,top,right,bottom};area=visible;}
  }
  return best;
}
