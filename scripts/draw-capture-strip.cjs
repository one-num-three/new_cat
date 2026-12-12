// Original pixel animation. Run with Node to rebuild the indexed strip used by the mini program.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const {crc32} = zlib;
const W = 144, H = 72;
const ink='412635', ivory='fff8db', orange='ff9b2e', rust='d3541a', ear='ff8b85', shoe='e5b388';
const slate='7585a6', silver='a9bbd1', dark='505476', pink='fa8b9c', white='fffef2';
const paper='ffe889', berry='da4951', yellow='ffbf24';
const palette = new Map();
let pixels;
function dot(x,y,color) {
  x=Math.round(x);y=Math.round(y);
  if(x<0||y<0||x>=W||y>=H)return;
  if(!palette.has(color))palette.set(color,palette.size);
  pixels[y*W+x]=palette.get(color);
}
function rect(x,y,w,h,color) {
  for(let j=0;j<h;j++) for(let i=0;i<w;i++)dot(x+i,y+j,color);
}
function oval(x,y,a,b,color) {
  for(let dy=-b;dy<=b;dy++){
    const span=Math.round(a*Math.sqrt(1-dy*dy/(b*b)));
    rect(x-span,y+dy,2*span+1,1,color);
  }
}
function bean(x,y,a,b,color,rim=ink) {
  oval(x,y,a,b,rim);oval(x,y,a-1,b-1,color);
}
function pathLine(points,color,size=1) {
  for(let i=1;i<points.length;i++){
    const [x,y]=points[i-1],dx=points[i][0]-x,dy=points[i][1]-y;
    const n=Math.max(1,Math.abs(dx),Math.abs(dy));
    for(let j=0;j<=n;j++)rect(x+dx*j/n-Math.floor(size/2),y+dy*j/n-Math.floor(size/2),size,size,color);
  }
}
function diamond(x,y,r,color) {
  for(let i=-r;i<=r;i++){
    const span=Math.floor((r-Math.abs(i))**2/r);
    rect(x-span,y+i,span*2+1,1,color);
  }
}
function scenery() {
  rect(0,0,W,H,'76cce2');
  rect(0,13,W,11,'98dfeb');rect(0,24,W,22,'c8eff0');
  oval(113,13,9,9,'fff8c4');oval(113,13,7,7,'ffda72');
  for(const [x,y,s] of [[-2,8,8],[51,17,4],[85,5,3],[135,21,6]]){
    rect(x-12,y,27,3,'bcecf3');
    for(let i=0;i<3;i++)oval(x+i*6-6,y-1,s,[3,s,3][i],'fffde6');
    rect(x-13,y,29,2,'fffde6');rect(x+20,y+1,4,1,'fffde6');
  }
  for(let i=0;i<8;i++){
    oval(i*23-5,45,23,12+(i*7%15),'70bab1');
    oval(i*23,48,22,12+(i*7%15),'5aa99f');
  }
  for(let x=1;x<154;x+=7){
    const h=6+x*7%9;
    rect(x,37-h,2,h+5,'569673');
    for(let i=0;i<h;i++)rect(x-Math.floor(i/3),33-h+i,2*Math.floor(i/3)+1,1,'569673');
  }
  for(let x=-6;x<156;x+=11) {
    oval(x,42,9,6+x*x%5,'3f865e');oval(x,40,8,5+x*x%5,'87bd51');
    oval(x-2,37,5,3,'b3d956');
  }
  for(const x of [0,106]){
    for(const y of [35,41]){rect(x,y,38,4,'835333');rect(x,y,38,2,'f0b566');rect(x,y,38,1,'ffe09e');}
    for(let i=0;i<3;i++){
      const a=x+4+i*14;rect(a,31,5,17,'754632');rect(a+1,31,3,16,'df9143');
      rect(a+1,30,3,1,'825534');rect(a+1,31,3,2,paper);dot(a+2,36,ink);
    }
  }
  for(const [x,y] of [[-5,23],[141,16],[8,13],[150,7],[-9,0]]){
    rect(x-3,y,7,47-y,'664532');rect(x-1,y,3,47-y,'9e6332');
    oval(x,y,15,13,'2e7155');oval(x-1,y-3,14,13,'509448');
    for(let i=-1;i<=1;i++)oval(x+i*9,y-6+Math.abs(i)*3,7,7,'81b840');
    for(let i=-1;i<=1;i++)oval(x+i*9,y-10+Math.abs(i)*3,5,4,'b5d64c');
    for(let i=0;i<14;i++)rect(x-11+i*13%23,y-9+i*7%15,2,2,i%3?'b5d64c':'568536');
  }
  rect(0,46,W,26,'88be41');rect(0,48,W,4,'c6db5e');
  oval(72,56,70,8,'e7aa5c');oval(74,55,69,7,'ffdb88');
  for(let i=0;i<34;i++)rect((i*29)%144,52+i*7%8,2+i%4,1,i%2?'fff0ac':'f6be69');
  for(let x=-3;x<W+8;x+=7){
    const y=63+(x*5%4)-Math.max(0,Math.floor((Math.abs(x-72)-42)/3));
    oval(x,y+9,7,10,'477e38');oval(x,y+9,6,9,'69a532');
    rect(x-2,y,4,2,'c5dc4f');rect(x+3,y+3,2,2,'a4cf3b');
    if(x%3===0||x<28||x>120){
      const c=x%2?white:'ffba45';
      rect(x,y+4,1,7,'346436');rect(x-2,y+3,5,2,c);rect(x-1,y+2,3,4,c);
      rect(x,y+3,2,2,x%2?'ffb72e':'ed7539');
    }
  }
}
function cat(x,y,pose,tail,reach) {
  const crouch=pose==='low', leap=pose==='fly', smile=pose==='happy';
  const headY=y-(crouch?15:leap?18:22);
  const root=y-(leap?12:8), back=x-(leap?15:10);
  const tip=[[back-5,root-2],[back-11,root-5-tail],[back-12,root-11-tail],[back-9,root-13-tail]];
  const tailPath=[[back+1,root],...tip];
  pathLine(tailPath,ink,7);pathLine(tailPath,orange,5);
  rect(back-14,root-7-tail,5,2,rust);rect(back-11,root-15-tail,5,5,ivory);
  const legs=leap?[[back-6,root+4],[back,root+7]]:[[back,y-2],[x+3,y-2]];
  for(const [a,b] of legs)bean(a,b,4,2,ivory);
  bean(x-5,root,leap?16:12,crouch?6:8,orange);
  oval(x-3,root+3,7,3,ivory);
  for(let i=0;i<2;i++)rect(back+i*4-4,root-4,2,4,rust);
  if(!leap)bean(x-3,y-2,4,2,white);
  const pawX=x+8+reach,pawY=root-(reach?3:0);
  pathLine([[x+3,root],[pawX,pawY]],ink,7);pathLine([[x+3,root],[pawX,pawY]],orange,5);
  bean(pawX,pawY,4,3,ivory);
  if(reach){rect(pawX+1,pawY+1,1,2,shoe);rect(pawX+3,pawY,1,2,shoe);}
  rect(x-6,headY+8,14,4,ink);rect(x-5,headY+9,12,2,'239990');bean(x+3,headY+11,2,2,yellow);
  const cx=x+1,cy=headY;
  for(const k of [-1,1]){
    for(let j=0;j<10;j++){
      const half=Math.floor(j*.55),a=cx+k*9;
      rect(a-half,cy-14+j,2*half+1,1,ink);
      if(j>0)rect(a-half+1,cy-14+j,Math.max(1,2*half-1),1,orange);
      if(j>3)rect(a-half+2,cy-14+j,2*half-3,1,ear);
    }
  }
  bean(cx,cy,14,10,orange);
  for(const k of [-1,1]){pathLine([[cx+6*k,cy-8],[cx+10*k,cy-11],[cx+11*k,cy-6]],orange,2);}
  rect(cx-6,cy-9,12,1,'ffc355');
  for(const i of [-4,0,4])rect(cx+i,cy-9,2,i===0?5:3,rust);
  for(const i of [-3,1])rect(cx-13,cy+i,4,2,rust);
  oval(cx+1,cy+5,10,4,ivory);oval(cx+4,cy+2,5,4,ivory);
  for(const i of [-3,9]){
    if(smile||crouch)pathLine([[cx+i-2,cy+2],[cx+i,cy],[cx+i+2,cy+2]],ink,1);
    else{rect(cx+i-1,cy-2,3,5,ink);dot(cx+i,cy-2,white);}
  }
  rect(cx-10,cy+3,4,2,ear);rect(cx+10,cy+3,2,1,ear);
  rect(cx+2,cy+2,3,2,ink);rect(cx+1,cy+5,2,1,ink);rect(cx+4,cy+5,2,1,ink);
  dot(cx+3,cy+4,ink);
  if(smile){rect(cx+2,cy+5,3,3,ink);rect(cx+3,cy+6,2,2,pink);}
  rect(cx-15,cy+2,4,1,ink);rect(cx-14,cy+5,4,1,ink);
}
function mouse(x,y,pose,step) {
  const startled=pose==='hop',settled=pose==='sit';
  const a=x,b=y-15;
  const tail=[[x-4,y-5],[x-10,y-2],[x-16,y-4],[x-16,y-8],[x-13,y-9]];
  pathLine(tail,ink,3);pathLine(tail,pink);
  bean(x-4-step,y-2,3,2,pink);bean(x+4+step,y-2,3,2,pink);
  bean(x,y-6,7,6,slate);oval(x+2,y-5,4,4,'e1dfdc');
  rect(x-6,b+6,12,3,berry);rect(x-10,b+7,5,2,berry);rect(x-11,b+8,3,3,'af3845');
  for (const k of [-1,1]){
    const dx=a+k*8,dy=b-(settled?6:8);
    bean(dx,dy,7,7,slate);oval(dx,dy,5,5,pink);oval(dx+1,dy+1,3,3,'ffb2ab');
    rect(dx-3,dy-5,4,1,silver);
  }
  bean(a,b,11,8,slate);oval(a+1,b-1,9,6,silver);
  oval(a+3,b+4,6,3,'ece3e0');
  for(const k of [-3,6]){
    if(settled)pathLine([[a+k-1,b+1],[a+k,b+2],[a+k+2,b]],ink);
    else {rect(a+k-1,b-1,3,4,ink);dot(a+k,b-1,white);}
  }
  rect(a+2,b+2,3,2,ink);rect(a-8,b+2,4,2,pink);
  if(startled)bean(a+3,b+5,1,1,ink);
  else rect(a+2,b+4,2,2,white);
  bean(x-6,b+9,2,2,pink);
  // The white card is a tiny prop, separate from the live QR.
  if(!settled){
    rect(x+5,b+3,10,11,ink);rect(x+6,b+4,8,9,white);
    for(const [u,v] of [[7,5],[11,5],[7,9],[10,10],[12,8]])rect(x+u,b+v,2,2,ink);
    bean(x+5,b+11,2,2,pink);
  }else bean(x+6,b+9,2,2,pink);
}
function spark(x,y,r) {
  diamond(x,y,r+1,'b85223');diamond(x,y,r,yellow);diamond(x,y,Math.max(1,r-2),white);
}
// Ground line y=56. The paw meets the mouse at frame 9, then the mouse hops.
const poses=[
 [32,56,'rest',0,0,87,55],[32,56,'rest',1,0,87,56],
 [31,56,'low',2,0,88,56],[30,56,'low',3,0,88,56],[30,56,'low',3,0,89,56],
 [36,52,'fly',0,4,90,56],[44,48,'fly',-2,6,91,55],
 [52,47,'fly',-3,7,92,54],[60,49,'fly',-4,9,93,55],
 [68,54,'fly',-3,9,94,56],[71,56,'low',-1,7,98,52],
 [71,56,'low',1,4,101,46],[70,56,'rest',2,1,103,43],
 [69,56,'rest',2,0,104,44],[68,56,'happy',1,0,104,48],
 [67,56,'happy',0,0,103,55],[67,56,'happy',-1,0,103,57],
 [67,56,'happy',-1,0,103,55],[67,56,'happy',0,0,103,56],
 [67,56,'happy',1,0,103,56],[67,56,'happy',2,0,103,56]
];
function frame(i){
  pixels=Buffer.alloc(W*H);
  scenery();
  const [cx,cy,stance,tail,reach,mx,my]=poses[i];
  oval(cx-4,56,cy<52?10:16,2,'cb8147');oval(mx,56,my<53?6:10,2,'cb8147');
  if(i>4&&i<=9){
    rect(cx-36,cy-17,10,1,white);rect(cx-32,cy-11,6,1,paper);
    for(let k=0;k<3;k++)oval(16+k*6,53-k,1+k,1+k,ivory);
  }
  mouse(mx,my,i>=15?'sit':i>=9?'hop':'wait',i>5&&i<10?i%2:0);
  cat(cx,cy,stance,tail,reach);
  if(i<8){
    const off=[1,2,3,4,4,3,2,1][i];
    for(const k of [-1,1])for(const j of [-1,1]){
      const x=mx+10+k*(8+off),y=my-7+j*(8+off);
      pathLine([[x-k*4,y],[x,y],[x,y-j*4]],white,2);
    }
  }
  if(i>=9&&i<14){
    const d=i-9;
    spark(85,38-d*3,[5,11,7,4,2][d]);
    for(const [dx,dy] of [[-3,-4],[1,-6],[4,-3],[5,3],[-2,4]]) {
      const x=85+dx*(d+1),y=38+dy*(d+1);
      rect(x,y,2,3,d%2?white:yellow);
    }
  }
  if(i>=13){
    const y=[16,12,10,11,12,12,12,12][i-13];
    bean(85,y,10,9,'31855e');oval(85,y,8,7,'63b945');
    pathLine([[80,y],[84,y+4],[90,y-3]],white,3);
    for(const [x,h] of [[43,27],[122,28],[115,13],[28,41]])spark(x,h,2+(i+x)%3);
  }
  return pixels;
}
function uint(n){const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;}
function chunk(type,data){
  const raw=Buffer.concat([Buffer.from(type),data]);
  return Buffer.concat([uint(data.length),raw,uint(crc32(raw))]);
}
function png(frames){
  const header=Buffer.concat([uint(W*frames.length),uint(H),Buffer.from([8,3,0,0,0])]);
  const colors=Buffer.from([...palette.keys()].join(''),'hex');
  const rows=[];
  for(let y=0;y<H;y++){
    rows.push(Buffer.from([0]));
    for(const f of frames)rows.push(f.subarray(W*y,W*(y+1)));
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('PLTE',colors),
    chunk('IDAT',zlib.deflateSync(Buffer.concat(rows),{level:9})),chunk('IEND',Buffer.alloc(0))]);
}
const frames=poses.map((_,i)=>frame(i));
const dest=path.join(__dirname,'../assets/sdv-v1/capture-strip.png');
fs.writeFileSync(dest,png(frames));
console.log(poses.length,'frames,',fs.statSync(dest).size,'bytes');
