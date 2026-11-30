import type {Place} from './types';
export type Feature={k:string;n:string;rings:[number,number][][]};
export type Camera={cx:number;cy:number;scale:number};
export type Screen={x:number;y:number};
const latMetres=111320;
export function projector(origin:Place,cam:Camera,w:number,h:number){
 const lonMetres=latMetres*Math.cos(origin.lat*Math.PI/180);
 const world=(p:Place)=>({x:(p.lng-origin.lng)*lonMetres,y:(origin.lat-p.lat)*latMetres});
 return cameraProjection(world,cam,w,h);
}
export function cameraProjection(world:(p:Place)=>Screen,cam:Camera,w:number,h:number){
 const project=(p:Place)=>{const a=world(p);return {x:w/2+(a.x-cam.cx)*cam.scale,y:h/2+(a.y-cam.cy)*cam.scale};};
 return {world,project};
}
const areaPaint:Record<string,string>={land:'#e5e5d5',green:'#c6d6af',island:'#d3dfb9',water:'#acd6df',building:'#d9d4c5',sport:'#b6cead'};
export function drawTerrain(ctx:CanvasRenderingContext2D,w:number,h:number,features:Feature[],project:(p:Place)=>Screen,scale:number,known:boolean){
 ctx.clearRect(0,0,w,h);ctx.fillStyle=known?'#e7ebd9':'#e8eeea';ctx.fillRect(0,0,w,h);
 if(!known){ctx.strokeStyle='#d3dfd8';ctx.lineWidth=1;for(let x=0;x<w;x+=40){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,h);ctx.stroke();}for(let y=0;y<h;y+=40){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}return;}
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
