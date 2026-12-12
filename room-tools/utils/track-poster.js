const {usableSegments}=require('./track-export');
const highlights=require('./track-highlights');
const bubbleAssets=require('./track-bubble-assets');
const anchors=highlights.anchors;
// AMap uses the original full-size frame. Older Tencent posters keep the
// separate header/footer layout so the complete map footer remains visible.
const WIDTH=941,FRAME_HEIGHT=1672,HEADER_HEIGHT=512,FOOTER_SOURCE_Y=1216;
const TRACK_BOTTOM=.93; // Reserve the final 7% of the basemap for its original attribution.
const RECT={x:0,y:328,width:WIDTH,height:WIDTH}; // coordinate system of the authored highlight sprites
const STANDARD_RECT={x:0,y:HEADER_HEIGHT,width:WIDTH,height:WIDTH};
const FOOTER_OFFSET=HEADER_HEIGHT+WIDTH-FOOTER_SOURCE_Y,HEIGHT=FRAME_HEIGHT+FOOTER_OFFSET;
const labels={'xuanwu-v4':'玄武湖·环洲樱洲','seu-jiulonghu-v1':'东大九龙湖校区','seu-sipailou-v1':'东大四牌楼校区'};
const distance=(a,b)=>{const r=Math.PI/180,x=(b.lng-a.lng)*r*Math.cos((a.lat+b.lat)*r/2),y=(b.lat-a.lat)*r;return Math.hypot(x,y)*6371000;};
// At scale 1 the route and the static image use a 256 px Web Mercator world.
function standardProject(p, layer){
 const {center,zoom,width,height}=layer||{};
 if(!center||![center.lat,center.lng,zoom,width,height].every(Number.isFinite)||center.lat<3.5||center.lat>53||center.lng<73.5||center.lng>135||!Number.isInteger(zoom)||zoom<4||zoom>18||width!==800||height!==800)throw Error('普通地图参数无效');
 if(!p||![p.lat,p.lng].every(Number.isFinite)||Math.abs(p.lat)>=85||Math.abs(p.lng)>180)return null;
 const world=256*Math.pow(2,zoom),project=v=>({x:(v.lng+180)/360*world,y:(1-Math.log(Math.tan(Math.PI/4+v.lat*Math.PI/360))/Math.PI)/2*world});
 const a=project(p),c=project(center);return {u:.5+(a.x-c.x)/width,v:.5+(a.y-c.y)/height};
}
function prepare(raw,image,layer){
 if(raw?.schema!=='tracks-v1'||raw.scope!=='self'||raw.coordinateSystem!=='gcj02'||!Array.isArray(raw.players)||raw.players.length!==1)throw Error('海报仅支持已授权的本人轨迹');
 if(layer?.kind!=='standard')throw Error('海报底图未就绪');
 standardProject(layer.center,layer);
 const rect=layer.provider==='amap'?{...RECT,y:339}:STANDARD_RECT;
 const runs=[];let meters=0,chaseMs=0,movingMs=0,pairs=0,omitted=0;
 // Compute statistics using accepted GPS segments, independently of which map is visible.
 const parts=usableSegments(raw.players[0].points);
 for(const part of parts){let run=[],last=null,anchor=null;
  const split=()=>{if(run.length)runs.push(run);run=[];};
  for(const p of part){
   if(last){const dt=p.sampledAt-last.sampledAt,d=distance(last,p);
    if(d/(dt/1000)>12){split();last=null;anchor=null;continue;}
    pairs++;if(p.phase==='CHASING')chaseMs+=dt;const noise=Math.max(3,anchor?.accuracy||0,p.accuracy||0),net=distance(anchor||last,p);if(net>noise){meters+=net;movingMs+=Math.min(p.sampledAt-(anchor||last).sampledAt,net/.8*1000);anchor=p;}
   }
   const q=standardProject(p,layer);if(!q||![q.u,q.v].every(Number.isFinite)||q.u<0||q.u>1||q.v<0||q.v>TRACK_BOTTOM){split();omitted++;}
   else run.push({...p,x:rect.x+q.u*rect.width,y:rect.y+q.v*rect.height});
   last=p;anchor=anchor||p;
  }split();
 }
 const all=runs.flat(),source=parts.flat(),samePoint=(a,b)=>a&&b&&a.sampledAt===b.sampledAt&&a.recordedAt===b.recordedAt&&a.segment===b.segment,flags=[];
 if(all.length&&samePoint(all[0],source[0]))flags.push({kind:'start',point:all[0]});
 if(all.length&&samePoint(all[all.length-1],source[source.length-1]))flags.push({kind:'finish',point:all[all.length-1]});
 const fast=runs.map(run=>highlights.fastest(run)).filter(Boolean).sort((a,b)=>b.speedMps-a.speedMps)[0],bubbles=[];
 if(fast)bubbles.push({kind:'fastest',point:fast.point,lines:['你在这里','跑得最快'],detail:'约'+fast.speedMps.toFixed(1)+'米/秒 · '+Math.round(fast.windowMs/1000)+'秒窗口'});
 const near=raw.players[0].highlights?.schema==='track-highlights-v1'?raw.players[0].highlights.closestCat:null,nearPoint=near&&raw.players[0].role==='mouse'&&all.find(p=>p.sampledAt===near.sampledAt&&p.recordedAt===near.recordedAt&&p.segment===near.segment&&p.phase==='CHASING');
 if(nearPoint&&Number.isFinite(near.distanceM)&&near.distanceM>=0&&near.alignmentMs<=1500)bubbles.push({kind:'nearest',point:nearPoint,lines:['你在这里','离猫最近'],detail:'约'+Math.round(near.distanceM)+'米 · GPS估计'});
 const kcal=60*4*movingMs/3600000;
 // Layout in the original sprite coordinates and shift once when painting.
 const toSprite=p=>({...p,y:p.y-rect.y+RECT.y});
 const inside=box=>box.x>=0&&box.y>=RECT.y&&box.x+box.w<=WIDTH&&box.y+box.h<=RECT.y+WIDTH*TRACK_BOTTOM;
 const virtualFlags=flags.map(f=>({...f,point:toSprite(f.point)}));
 const safeFlags=highlights.flagPlacements(virtualFlags).filter(f=>inside(f.box)).map(({kind,point})=>({kind,point}));
 const virtualBubbles=bubbles.map(b=>({...b,point:toSprite(b.point)}));
 const callouts=highlights.callouts(virtualBubbles,safeFlags).filter(c=>inside(c.box));
 const omittedFlags=flags.length-safeFlags.length,omittedHighlights=bubbles.length-callouts.length;
 return {provider:layer.provider,runs,flags,callouts,decor:{flags:safeFlags,callouts},omitted,omittedFlags,omittedHighlights,kind:'standard',mapRect:rect,venueLabel:labels[image?.id]||image?.label||'本场场地',metrics:{distance:pairs?(meters>=1000?(meters/1000).toFixed(2)+' km':Math.round(meters)+' 米'):'',duration:chaseMs?Math.floor(chaseMs/60000)+'分'+Math.floor(chaseMs%60000/1000)+'秒':'',calories:movingMs?(kcal<1?'<1':'约'+Math.round(kcal))+' 千卡':'',note:(raw.outcome==='cancelled'?'本局取消 · ':'')+'GPS有效片段 · 断点不补线'+(movingMs?' · 热量按60kg/4MET粗估 · 有效移动约'+Math.floor(movingMs/60000)+'分'+Math.floor(movingMs%60000/1000)+'秒':'')},notice:(omitted?'有'+omitted+'个点位于图面边缘或范围外，已省略；原始坐标仍可导出':pairs?'已使用本局本人记录，断点与暂停处未连线':'缺少有效连续定位，轨迹与未知统计保持空白')+'。旗子为记录起终点；亮点按有效GPS估计，数据不足省略'+(omittedFlags?'；地图边缘的起终点旗标已省略':'')+(omittedHighlights?'；空间不足，已省略'+omittedHighlights+'个亮点':'')};
}
function text(ctx,value,x,y,size,color,maxWidth){if(!value)return;ctx.fillStyle=color;ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='bold '+size+'px CatMouseFusionUI,sans-serif';const width=ctx.measureText(value).width;if(width>maxWidth)ctx.font='bold '+Math.max(12,Math.floor(size*maxWidth/width))+'px CatMouseFusionUI,sans-serif';ctx.fillText(value,x,y);}
function drawFlags(ctx,data,sprites){
 for(const f of highlights.flagPlacements(data.flags||[])){if(!sprites?.[f.kind])continue;const a=anchors[f.kind];ctx.save();ctx.translate(f.point.x,f.point.y);if(f.angle)ctx.rotate(f.angle);ctx.drawImage(sprites[f.kind],-a.u*f.size,-a.v*f.size,f.size,f.size);ctx.restore();}
}
function decorate(ctx,data,sprites){
 for(const h of data.callouts||[]){
  const p=h.point,q=h.placement;if(!sprites?.bubbles?.[q?.file])continue;
  if(q.leader){ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.tip.x,q.tip.y);ctx.strokeStyle='#fffbed';ctx.lineWidth=8;ctx.stroke();ctx.strokeStyle='#24482d';ctx.lineWidth=3;ctx.stroke();}
  ctx.beginPath();ctx.arc(p.x,p.y,8,0,Math.PI*2);ctx.fillStyle=h.kind==='fastest'?'#ad6c12':'#a84532';ctx.fill();ctx.strokeStyle='#fffbed';ctx.lineWidth=4;ctx.stroke();
 }
 for(const h of data.callouts||[]){
  const b=h.box,q=h.placement,img=sprites?.bubbles?.[q?.file],color=h.kind==='fastest'?'#ad6c12':'#a84532';if(!img)continue;
  // Already generated in both directions. Never mirror the text-bearing PNG.
  ctx.drawImage(img,q.x,q.y,q.width,q.height);
  ctx.fillStyle='#fff9df';ctx.fillRect(b.x,b.y,b.w,24);text(ctx,h.detail,b.x+b.w/2,b.y+12,17,color,b.w-12);
 }
 drawFlags(ctx,data,sprites);
}
// Copy the original logo and approval number together, at the same aspect
// ratio, from the 800 px scale=1 image. Paint last, clear of the artwork.
function drawAmapCredit(ctx,map){
 const w=176,h=26,scale=1.25;
 const x=7,y=FRAME_HEIGHT-7-h*scale;
 ctx.fillStyle='#fffbed';
 ctx.fillRect(x-3,y-3,w*scale+6,h*scale+6);
 ctx.drawImage(map,0,map.height-h,w,h,x,y,w*scale,h*scale);
}
function paint(ctx,map,frame,data,image,sprites){
 const rect=data.mapRect || STANDARD_RECT;
 const amap=data.provider==='amap';
 const footerOffset=amap?0:FOOTER_OFFSET;
 ctx.fillStyle='#fcf6d2';ctx.fillRect(0,0,WIDTH,HEIGHT);ctx.imageSmoothingEnabled=true;
 ctx.drawImage(map,rect.x,rect.y,rect.width,rect.height);
 if(amap) {
   ctx.drawImage(frame,0,0,WIDTH,FRAME_HEIGHT);
 } else {
   ctx.drawImage(frame,0,0,WIDTH,HEADER_HEIGHT,0,0,WIDTH,HEADER_HEIGHT);
   const footerHeight=FRAME_HEIGHT-FOOTER_SOURCE_Y;
   ctx.drawImage(frame,0,FOOTER_SOURCE_Y,WIDTH,footerHeight,0,rect.y+rect.height,WIDTH,footerHeight);
 }
 ctx.save();ctx.beginPath();ctx.rect(rect.x,rect.y,rect.width,rect.height*TRACK_BOTTOM);ctx.clip();ctx.lineCap='round';ctx.lineJoin='round';
 for(const run of data.runs){
  if(run.length===1){const p=run[0];ctx.beginPath();ctx.arc(p.x,p.y,5,0,Math.PI*2);ctx.fillStyle='#ff9419';ctx.fill();continue;}
  ctx.beginPath();run.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.strokeStyle='#fffbed';ctx.lineWidth=13;ctx.stroke();ctx.strokeStyle='#ff9419';ctx.lineWidth=7;ctx.stroke();
 }
 ctx.translate(0,rect.y-RECT.y);
 decorate(ctx,data.decor,sprites);
 ctx.restore();
 // The illustrated frame has two printed wordmarks at fixed design coordinates.
 // Redraw them on paper labels before adding statistics and the map attribution.
 for(const [x,y,w,h,size] of [[218,44,168,49,37],[425,1599+footerOffset,97,31,22]]){
   ctx.fillStyle='#fff6d8';
   ctx.fillRect(x,y,w,h);
   text(ctx,'猫鼠行迹',x+w/2,y+h/2,size,'#103c23',w-4);
 }
 text(ctx,data.venueLabel,239,378,24,'#123b24',285);
 text(ctx,'记录起终点',470,1253+footerOffset,23,'#fffbed',155);
 for(const [key,x] of [['distance',193],['duration',480],['calories',766]])text(ctx,data.metrics[key],x,1373+footerOffset,52,'#f47716',240);
 text(ctx,data.metrics.note,470,1469+footerOffset,17,'#638052',800);
 if(amap) drawAmapCredit(ctx,map);
}
const loadImage=(canvas,src)=>new Promise((resolve,reject)=>{const im=canvas.createImage();im.onload=()=>resolve(im);im.onerror=()=>reject(Error('海报图片加载失败，请重试'));im.src=src;});
async function render(canvas,raw,image,layer){
 const data=prepare(raw,image,layer);
 if(!layer.path||typeof layer.path!=='string')throw Error('海报底图未就绪');
 canvas.width=WIDTH;canvas.height=data.provider==='amap'?FRAME_HEIGHT:HEIGHT;
 const load=name=>loadImage(canvas,'/room-tools/assets/'+name);
 const [map,frame,start,finish,bubbles]=await Promise.all([
  loadImage(canvas,layer.path),
  load('track-share-frame.png'),load('start-flag.png'),load('finish-flag.png'),
  Promise.all(data.callouts.map(async h=>{
   const q=h.placement,expected=bubbleAssets.sprites[q.key].files[0],img=await load(q.file);
   if(img.width!==expected.width||img.height!==expected.height)throw Error('气泡素材尺寸不匹配');
   return [q.file,img];
  }))
 ]);
 if(map.width!==layer.width||map.height!==layer.height||frame.width!==WIDTH||frame.height!==FRAME_HEIGHT||[start,finish].some(i=>i.width!==192||i.height!==192))throw Error('海报素材尺寸不匹配');
 paint(canvas.getContext('2d'),map,frame,data,image,{start,finish,bubbles:Object.fromEntries(bubbles)});
 return data;
}
module.exports={prepare,paint,render,decorate,drawFlags,anchors,WIDTH,HEIGHT,RECT,STANDARD_RECT,standardProject};
