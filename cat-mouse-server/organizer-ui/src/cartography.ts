import type {Place} from './types';
export type Feature={k:string;n:string;rings:[number,number][][]};
export type Camera={cx:number;cy:number;scale:number};
export type Screen={x:number;y:number};
const latMetres=111320;
const RAD=Math.PI/180;
const wrapLng=(d:number)=>((d+540)%360)-180;
export function projector(origin:Place,cam:Camera,w:number,h:number){
 const lonMetres=latMetres*Math.cos(origin.lat*RAD);
 const world=(p:Place)=>({x:wrapLng(p.lng-origin.lng)*lonMetres,y:(origin.lat-p.lat)*latMetres});
 const unproject=(sx:number,sy:number):Place=>({
   lat:origin.lat-(cam.cy+(sy-h/2)/cam.scale)/latMetres,
   lng:wrapLng(origin.lng+(cam.cx+(sx-w/2)/cam.scale)/lonMetres),
 });
 return {...cameraProjection(world,cam,w,h),unproject};
}
export function cameraProjection(world:(p:Place)=>Screen,cam:Camera,w:number,h:number){
 const project=(p:Place)=>{const a=world(p);return {x:w/2+(a.x-cam.cx)*cam.scale,y:h/2+(a.y-cam.cy)*cam.scale};};
 return {world,project};
}

type TileEntry={img:HTMLImageElement;state:'loading'|'ready'|'error'};
const tileCache=new Map<string,TileEntry>();
const MAX_TILES=256;
const lng2tile=(lng:number,n:number)=>Math.floor(((lng+180)/360)*n);
const lat2tile=(lat:number,n:number)=>{
 const r=Math.max(-85,Math.min(85,lat))*RAD;
 return Math.floor(((1-Math.log(Math.tan(r)+1/Math.cos(r))/Math.PI)/2)*n);
};
const tile2lng=(x:number,n:number)=>(x/n)*360-180;
const tile2lat=(y:number,n:number)=>Math.atan(Math.sinh(Math.PI*(1-(2*y)/n)))/RAD;

function fetchTile(z:number,x:number,y:number,onReady:()=>void):TileEntry{
 const key=`${z}/${x}/${y}`;
 const cached=tileCache.get(key);
 if(cached){
   tileCache.delete(key);tileCache.set(key,cached);
   return cached;
 }
 const img=new Image();
 img.referrerPolicy='no-referrer';
 const entry:TileEntry={img,state:'loading'};
 tileCache.set(key,entry);
 while(tileCache.size>MAX_TILES){
   const first=tileCache.keys().next().value;
   if(first!==undefined)tileCache.delete(first);else break;
 }
 img.onload=()=>{entry.state='ready';onReady();};
 img.onerror=()=>{entry.state='error';};
 const sub=((x+y)&3)+1;
 img.src=`https://webrd0${sub}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${x}&y=${y}&z=${z}`;
 return entry;
}

export function drawTiles(
 ctx:CanvasRenderingContext2D,
 w:number,
 h:number,
 origin:Place,
 cam:Camera,
 project:(p:Place)=>Screen,
 unproject:(sx:number,sy:number)=>Place,
 onTileReady:()=>void
){
 ctx.clearRect(0,0,w,h);
 ctx.fillStyle='#f3ecd8';
 ctx.fillRect(0,0,w,h);
 ctx.strokeStyle='#e4d7ba';
 ctx.lineWidth=1;
 for(let x=0;x<w;x+=48){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,h);ctx.stroke();}
 for(let y=0;y<h;y+=48){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}

 const cosLat=Math.max(.1,Math.cos(origin.lat*RAD));
 const lonMetres=latMetres*cosLat;
 let z=Math.max(3,Math.min(18,Math.round(Math.log2(156543.03392*cosLat*cam.scale))));
 const latAt=(sy:number)=>origin.lat-(cam.cy+(sy-h/2)/cam.scale)/latMetres;
 const rawLngAt=(sx:number)=>origin.lng+(cam.cx+(sx-w/2)/cam.scale)/lonMetres;
 const tlLat=latAt(0),brLat=latAt(h),tlLng=rawLngAt(0),brLng=rawLngAt(w);
 const rangeFor=(zoom:number)=>{
   const n=2**zoom;
   const minX=lng2tile(tlLng,n),maxX=lng2tile(brLng,n);
   const minY=Math.max(0,Math.min(n-1,lat2tile(tlLat,n))),maxY=Math.max(0,Math.min(n-1,lat2tile(brLat,n)));
   return {n,minX,maxX,minY,maxY};
 };
 let r=rangeFor(z);
 while(z>3&&(r.maxX-r.minX+1)*(r.maxY-r.minY+1)>64){z--;r=rangeFor(z);}
 const {n,minX,maxX,minY,maxY}=r;
 if((maxX-minX+1)*(maxY-minY+1)>64)return;
 const tileW=(360/n)*lonMetres*cam.scale;

 for(let ty=minY;ty<=maxY;ty++){
   const latTop=tile2lat(ty,n),latBot=tile2lat(ty+1,n);
   for(let tx=minX;tx<=maxX;tx++){
     const wx=((tx%n)+n)%n;
     const lngLeft=wrapLng(tile2lng(tx,n));
     const entry=fetchTile(z,wx,ty,onTileReady);
     const p0=project({lat:latTop,lng:lngLeft});
     const p1y=project({lat:latBot,lng:lngLeft}).y;
     if(entry.state==='ready'){
       ctx.drawImage(entry.img,p0.x,p0.y,tileW+.6,p1y-p0.y+.6);
     }else if(z>3){
       const parentN=n>>1,pwx=((wx>>1)%parentN+parentN)%parentN;
       const parent=tileCache.get(`${z-1}/${pwx}/${ty>>1}`);
       if(parent?.state==='ready'&&parent.img.naturalWidth>0){
         const halfW=parent.img.naturalWidth/2,halfH=parent.img.naturalHeight/2;
         ctx.drawImage(parent.img,(wx&1)*halfW,(ty&1)*halfH,halfW,halfH,p0.x,p0.y,tileW+.6,p1y-p0.y+.6);
       }
     }
   }
 }
}

const areaPaint:Record<string,string>={land:'#e5e5d5',green:'#c6d6af',island:'#d3dfb9',water:'#acd6df',building:'#d9d4c5',sport:'#b6cead'};
export function drawTerrain(ctx:CanvasRenderingContext2D,w:number,h:number,features:Feature[],project:(p:Place)=>Screen,scale:number,known:boolean){
 ctx.clearRect(0,0,w,h);ctx.fillStyle=known?'#e7ebd9':'#f3ecd8';ctx.fillRect(0,0,w,h);
 if(!known){ctx.strokeStyle='#e4d7ba';ctx.lineWidth=1;for(let x=0;x<w;x+=48){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,h);ctx.stroke();}for(let y=0;y<h;y+=48){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}return;}
 const labels:{text:string;x:number;y:number;rank:number}[]=[];
 for(const f of features){
   let x1=Infinity,y1=Infinity,x2=-Infinity,y2=-Infinity;const shape=new Path2D(),area=!!areaPaint[f.k];
   for(const ring of f.rings){
     for(const [i,p] of ring.entries()){
       const v=project({lng:p[0],lat:p[1]});
       x1=Math.min(x1,v.x);x2=Math.max(x2,v.x);y1=Math.min(y1,v.y);y2=Math.max(y2,v.y);
       if(i===0)shape.moveTo(v.x,v.y);else shape.lineTo(v.x,v.y);
     }
     if(area)shape.closePath();
   }
   if(x2<0||y2<0||x1>w||y1>h)continue;
   ctx.lineCap='round';ctx.lineJoin='round';
   if(area){
     ctx.fillStyle=areaPaint[f.k];ctx.fill(shape,'evenodd');ctx.strokeStyle=f.k==='water'?'#9ac6cf':f.k==='building'?'#c6c0af':'#c6d1b4';ctx.lineWidth=1;ctx.stroke(shape);
     if((f.k==='green'||f.k==='island')&&(x2-x1)*(y2-y1)>9000){
       ctx.save();ctx.clip(shape,'evenodd');const gap=Math.max(25,Math.min(65,scale*12));
       const startX=x1+Math.max(0,Math.floor(-x1/gap))*gap,startY=y1+Math.max(0,Math.floor(-y1/gap))*gap;
       for(let y=startY;y<Math.min(h,y2);y+=gap){for(let x=startX;x<Math.min(w,x2);x+=gap){
         const seed=Math.round((x-x1)/gap)*47+Math.round((y-y1)/gap)*71;
         if(seed%4!==0)continue;
         const px=x+gap*.28*Math.sin(seed),py=y+gap*.24*Math.cos(seed);
         ctx.fillStyle='rgba(116,151,104,.22)';ctx.beginPath();ctx.arc(px,py,gap*.12,0,Math.PI*2);ctx.fill();
         ctx.fillStyle='rgba(150,177,121,.40)';ctx.beginPath();ctx.arc(px-gap*.05,py-gap*.05,gap*.105,0,Math.PI*2);ctx.fill();
       }}ctx.restore();
     }
   }else if(f.k!=='poi'){
     const wide=f.k==='artery'?8:f.k==='road'?4.4:f.k==='path'?2.4:1.5;
     const width=Math.max(1.1,Math.min(25,wide*scale));
     ctx.strokeStyle=f.k==='wall'?'#aeb6a4':f.k==='stream'?'#98cbd8':'#c6cabb';ctx.lineWidth=width+1.5;ctx.stroke(shape);
     ctx.strokeStyle=f.k==='path'?'#f7f0d9':f.k==='stream'?'#a7d3df':f.k==='wall'?'#c4c8ba':'#fffdf1';ctx.lineWidth=width;ctx.stroke(shape);
   }
   if(f.n&&f.n.length<=15){const x=(x1+x2)/2,y=(y1+y2)/2;if(x>25&&x<w-25&&y>25&&y<h-25)labels.push({text:f.n,x,y,rank:f.k==='island'?0:f.k==='water'?1:f.k==='building'?3:5});}
 }
 const used:{x:number;y:number;t:string}[]=[];
 for(const p of labels.sort((a,b)=>a.rank-b.rank)){
   if(used.some(b=>b.t===p.text||Math.abs(b.x-p.x)<85&&Math.abs(b.y-p.y)<40))continue;
   used.push({x:p.x,y:p.y,t:p.text});ctx.textAlign='center';
   ctx.font=(p.rank<2?'600 18px':'12px')+' "Microsoft YaHei", sans-serif';
   ctx.strokeStyle='rgba(250,249,237,.90)';ctx.lineWidth=3;ctx.strokeText(p.text,p.x,p.y);ctx.fillStyle=p.rank===1?'#477b87':'#697563';ctx.fillText(p.text,p.x,p.y);
 }
}
