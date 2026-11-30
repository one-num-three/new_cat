import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import type {MapTile} from './native-tiles';
import type {Screen} from './cartography';

const extent=4096;
const paint={
  land:'#e8e6dc',park:'#c9dbb8',water:'#add7e2',building:'#d7d1c3',
  stream:'#88c5d8',rail:'#a6a79d',path:'#fff7de',road:'#fffdf5',main:'#f9d6a1'
};
type Kind=keyof typeof paint;
type Label={name:string;points:Screen[];rank:number};
export type Geography={paths:Map<Kind,Path2D>;labels:Label[]};
function kind(layer:string,group:string,type:number):Kind|undefined{
  if(layer==='landcover'||layer==='park')return type===3?'park':undefined;
  if(layer==='landuse')return type===3?(['grass','cemetery','village_green','recreation_ground','park','forest'].includes(group)?'park':'land'):undefined;
  if(layer==='water')return 'water';
  if(layer==='waterway')return 'stream';
  if(layer==='building')return 'building';
  if(layer==='transportation'&&type===2){
    if(['rail','narrow_gauge','transit'].includes(group))return 'rail';
    if(['path','track','service'].includes(group))return 'path';
    return ['motorway','trunk','primary','secondary'].includes(group)?'main':'road';
  }
}
const layers=['landcover','landuse','park','water','waterway','building','transportation','water_name','transportation_name','place','poi'];
export function decodeGeography(bytes:ArrayBuffer):Geography{
  const tile=new VectorTile(new Pbf(bytes)),paths=new Map<Kind,Path2D>(),labels:Label[]=[];
  for(const name of layers){
    const layer=tile.layers[name];if(!layer)continue;
    for(let i=0;i<layer.length;i++){
      const f=layer.feature(i),style=kind(name,String(f.properties.class||''),f.type);
      const label=f.properties['name:zh-Hans']||f.properties['name:zh']||f.properties.name;
      const labelled=typeof label==='string'&&label.length>0&&label.length<=38&&
        ['transportation_name','water_name','place','poi','park'].includes(name);
      if(!style&&!labelled)continue;
      const factor=extent/f.extent;
      const rings=f.loadGeometry(),points:Screen[]=[];
      let path=style&&paths.get(style);
      if(style&&!path){path=new Path2D();paths.set(style,path);}
      for(const [index,ring] of rings.entries()){
        for(const [j,p] of ring.entries()){
          const x=p.x*factor,y=p.y*factor;
          if(path){if(j===0)path.moveTo(x,y);else path.lineTo(x,y);}
          if(labelled&&index===0)points.push({x,y});
        }
        if(path&&f.type===3)path.closePath();
      }
      if(labelled&&points.length)labels.push({name:label,points,rank:name==='place'?0:name==='water_name'?1:name==='transportation_name'?2:3});
    }
  }
  return {paths,labels};
}
export function drawGeography(ctx:CanvasRenderingContext2D,w:number,h:number,tiles:MapTile[],cache:Map<string,Geography>,scale:number){
  const candidates:{text:string;x:number;y:number;rank:number}[]=[];
  for(const tile of tiles){
    const data=cache.get(tile.id);if(!data)continue;
    const unit=tile.size/extent;
    ctx.save();ctx.beginPath();ctx.rect(tile.x,tile.y,tile.size+.5,tile.size+.5);ctx.clip();
    ctx.fillStyle='#edf0df';ctx.fillRect(tile.x,tile.y,tile.size+1,tile.size+1);
    ctx.translate(tile.x,tile.y);ctx.scale(unit,unit);
    for(const name of Object.keys(paint) as Kind[]){
      const path=data.paths.get(name);if(!path)continue;
      if(['land','park','water','building'].includes(name)){
        ctx.fillStyle=paint[name];ctx.fill(path);
        if(name==='building'){ctx.strokeStyle='#beb9af';ctx.lineWidth=.7/unit;ctx.stroke(path);}
      }else{
        const metres=name==='main'?8:name==='road'?4:name==='stream'?2.5:1.6;
        const px=Math.min(18,Math.max(name==='main'?2:1,scale*metres));
        ctx.lineCap='round';ctx.lineJoin='round';
        if(['path','road','main'].includes(name)){
          ctx.lineWidth=(px+1.3)/unit;ctx.strokeStyle='#c9c6b7';ctx.stroke(path);
        }
        ctx.lineWidth=px/unit;ctx.strokeStyle=paint[name];ctx.stroke(path);
      }
    }
    ctx.restore();
    for(const label of data.labels){
      let best:Screen|undefined,dist=Infinity;
      for(let i=0;i<label.points.length;i++){
        const p=label.points[i],q=label.points[i+1]||p,dx=(q.x-p.x)*unit,dy=(q.y-p.y)*unit;
        const ox=tile.x+p.x*unit,oy=tile.y+p.y*unit;
        const t=dx||dy?Math.max(0,Math.min(1,((w/2-ox)*dx+(h/2-oy)*dy)/(dx*dx+dy*dy))):0;
        const x=ox+t*dx,y=oy+t*dy;
        if(x<18||y<12||x>w-18||y>h-12||x<tile.x||y<tile.y||x>tile.x+tile.size||y>tile.y+tile.size)continue;
        const d=(x-w/2)**2+(y-h/2)**2;
        if(d<dist){dist=d;best={x,y};}
      }
      if(best)candidates.push({text:label.name,...best,rank:label.rank});
    }
  }
  const used:{left:number;right:number;y:number}[]=[],names=new Set<string>();
  ctx.save();ctx.textAlign='center';ctx.textBaseline='middle';ctx.lineJoin='round';ctx.font='500 12px "Microsoft YaHei",sans-serif';
  for(const c of candidates.sort((a,b)=>a.rank-b.rank)){
    if(names.has(c.text))continue;
    const half=ctx.measureText(c.text).width/2+8,left=c.x-half,right=c.x+half;
    if(left<1||right>w-1||used.some(p=>Math.abs(c.y-p.y)<21&&left<p.right&&right>p.left))continue;
    used.push({left,right,y:c.y});names.add(c.text);
    ctx.lineWidth=3.2;ctx.strokeStyle='#fffff3';ctx.strokeText(c.text,c.x,c.y);
    ctx.fillStyle=c.rank===1?'#3b7081':'#536052';ctx.fillText(c.text,c.x,c.y);
  }
  ctx.restore();
}
