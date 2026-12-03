// Irregular v4 artwork is kept byte-for-byte; venue labels and real data are
// composed at export time so three identical 1.5MB frames need not be shipped.
const osm=require('../../utils/osm-art-registration'),geo=require('../../utils/geo-registration');
const localMap=require('./poster-local-map');
const highlights=require('./track-highlights');
const bubbleAssets=require('./track-bubble-assets');
const anchors=highlights.anchors;
const WIDTH=941,HEIGHT=1672,RECT={x:0,y:328,width:941,height:941};
// Keep the complete Tencent image inside the transparent frame, including its attribution.
const STANDARD_RECT={x:120,y:510,width:700,height:700};
const labels={'xuanwu-v4':'玄武湖·环洲樱洲','seu-jiulonghu-v1':'东大九龙湖校区','seu-sipailou-v1':'东大四牌楼校区'};
const distance=(a,b)=>{const r=Math.PI/180,x=(b.lng-a.lng)*r*Math.cos((a.lat+b.lat)*r/2),y=(b.lat-a.lat)*r;return Math.hypot(x,y)*6371000;};
// Tencent static image coordinates are inferred from a standard 256 px Web Mercator
// world at the requested zoom. This must be verified against Tencent imagery.
function standardProject(p, layer){
 const {center,zoom,width,height}=layer||{};
 if(!center||![center.lat,center.lng,zoom,width,height].every(Number.isFinite)||center.lat<3.5||center.lat>53||center.lng<73.5||center.lng>135||!Number.isInteger(zoom)||zoom<4||zoom>18||width!==800||height!==800)throw Error('普通地图参数无效');
 if(!p||![p.lat,p.lng].every(Number.isFinite)||Math.abs(p.lat)>=85||Math.abs(p.lng)>180)return null;
 const world=256*Math.pow(2,zoom),project=v=>({x:(v.lng+180)/360*world,y:(1-Math.log(Math.tan(Math.PI/4+v.lat*Math.PI/360))/Math.PI)/2*world});
 const a=project(p),c=project(center);return {u:.5+(a.x-c.x)/width,v:.5+(a.y-c.y)/height};
}
function prepare(raw,image,layer){
 const standard=layer?.kind==='standard',local=layer?.kind==='streets'||layer?.kind==='trace',ordinary=standard||local;
 if(raw?.schema!=='tracks-v1'||raw.scope!=='self'||raw.coordinateSystem!=='gcj02'||!Array.isArray(raw.players)||raw.players.length!==1||!image||(!ordinary&&!labels[image.id]))throw Error('海报仅支持已授权的本人轨迹');
 if(standard)standardProject(layer.center,layer);
 const rect=ordinary?STANDARD_RECT:RECT;
 const project=p=>local?localMap.project(p,layer):standard?standardProject(p,layer):(raw.mapCalibration?geo.project(p,raw.mapCalibration,image.id):osm.project(p,'gcj02',image.id));
 const runs=[];let meters=0,chaseMs=0,movingMs=0,pairs=0,omitted=0;
 // Compute statistics using accepted GPS segments, independently of which map is visible.
 const parts=localMap.usableSegments(raw.players[0].points);
 for(const part of parts){let run=[],last=null,anchor=null;
  const split=()=>{if(run.length)runs.push(run);run=[];};
  for(const p of part){
   if(last){const dt=p.sampledAt-last.sampledAt,d=distance(last,p);
    if(d/(dt/1000)>12||Math.max(last.accuracy||0,p.accuracy||0)>50){split();last=null;anchor=null;continue;}
    pairs++;if(p.phase==='CHASING')chaseMs+=dt;const noise=Math.max(3,Math.min(25,Math.max(anchor?.accuracy||0,p.accuracy||0))),net=distance(anchor||last,p);if(net>noise){meters+=net;movingMs+=Math.min(p.sampledAt-(anchor||last).sampledAt,net/.8*1000);anchor=p;}
   }
   const q=project(p);if(!q||![q.u,q.v].every(Number.isFinite)||q.u<0||q.u>1||q.v<0||q.v>1){split();omitted++;}
   else if(standard&&(q.u<.09||q.u>.91||q.v<.09||q.v>.91)){split();omitted++;}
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
 let callouts,decor=null,omittedHighlights,omittedFlags=0;
 if(ordinary){
  // Build decorations in the pixel-art layout's coordinate system, then scale
  // as one group. Reserve the map border so source attribution is never covered.
  const factor=RECT.width/rect.width,toVirtual=p=>({...p,x:RECT.x+(p.x-rect.x)*factor,y:RECT.y+(p.y-rect.y)*factor});
  const inside=box=>box.x>=RECT.x+85&&box.y>=RECT.y+85&&box.x+box.w<=RECT.x+RECT.width-85&&box.y+box.h<=RECT.y+RECT.height-85;
  const virtualFlags=flags.map(f=>({...f,point:toVirtual(f.point)}));
  const safeFlags=highlights.flagPlacements(virtualFlags).filter(f=>inside(f.box)).map(({kind,point})=>({kind,point}));
  const virtualBubbles=bubbles.map(b=>({...b,point:toVirtual(b.point)}));
  const safeCallouts=highlights.callouts(virtualBubbles,safeFlags).filter(c=>inside(c.box));
  decor={flags:safeFlags,callouts:safeCallouts};callouts=safeCallouts;omittedFlags=flags.length-safeFlags.length;omittedHighlights=bubbles.length-safeCallouts.length;
 }else{callouts=highlights.callouts(bubbles,flags);omittedHighlights=bubbles.length-callouts.length;}
 return {runs,flags,callouts,decor,omitted,omittedFlags,omittedHighlights,kind:ordinary?layer.kind:'pixel',localLayer:local?layer:null,mapRect:rect,venueLabel:labels[image.id]||labels[layer?.field]||image.label||'本场场地',metrics:{distance:pairs?(meters>=1000?(meters/1000).toFixed(2)+' km':Math.round(meters)+' 米'):'',duration:chaseMs?Math.floor(chaseMs/60000)+'分'+Math.floor(chaseMs%60000/1000)+'秒':'',calories:movingMs?(kcal<1?'<1':'约'+Math.round(kcal))+' 千卡':'',note:(raw.outcome==='cancelled'?'本局取消 · ':'')+'GPS有效片段 · 断点不补线'+(movingMs?' · 热量按60kg/4MET粗估 · 有效移动约'+Math.floor(movingMs/60000)+'分'+Math.floor(movingMs%60000/1000)+'秒':'')},notice:(omitted?'有'+omitted+'个点'+(standard?'位于图面边缘或范围外':'不在本局图面配准范围')+'，已省略；原始坐标仍可导出':pairs?'已使用本局本人记录，断点与暂停处未连线':'缺少有效连续定位，轨迹与未知统计保持空白')+'。旗子为记录起终点；亮点按有效GPS估计，数据不足省略'+(omittedFlags?'；地图边缘的起终点旗标已省略':'')+(omittedHighlights?'；空间不足，已省略'+omittedHighlights+'个亮点':'')};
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
function paint(ctx,map,frame,data,image,sprites){
 const standard=data.kind==='standard',local=!!data.localLayer,ordinary=standard||local,rect=data.mapRect||RECT;
 ctx.fillStyle='#fcf6d2';ctx.fillRect(0,0,WIDTH,HEIGHT);ctx.imageSmoothingEnabled=ordinary;
 if(ordinary){
  ctx.drawImage(frame,0,0,WIDTH,HEIGHT);ctx.fillStyle='#fffdf0';ctx.fillRect(rect.x-5,rect.y-5,rect.width+10,rect.height+10);
  if(local)localMap.paint(ctx,map,rect,data.localLayer);else ctx.drawImage(map,rect.x,rect.y,rect.width,rect.height);
 }else ctx.drawImage(map,rect.x,rect.y,rect.width,rect.height);
 ctx.save();ctx.beginPath();ctx.rect(rect.x,rect.y,rect.width,rect.height);ctx.clip();ctx.lineCap='round';ctx.lineJoin='round';
 for(const run of data.runs){
  if(run.length===1){const p=run[0];ctx.beginPath();ctx.arc(p.x,p.y,5,0,Math.PI*2);ctx.fillStyle='#ff9419';ctx.fill();continue;}
  ctx.beginPath();run.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.strokeStyle='#fffbed';ctx.lineWidth=13;ctx.stroke();ctx.strokeStyle='#ff9419';ctx.lineWidth=7;ctx.stroke();
 }
 ctx.restore();if(!ordinary)ctx.drawImage(frame,0,0,WIDTH,HEIGHT);
 ctx.save();ctx.beginPath();ctx.rect(rect.x+(ordinary?60:0),rect.y+(ordinary?60:0),rect.width-(ordinary?120:0),rect.height-(ordinary?120:0));ctx.clip();ctx.lineCap='round';ctx.lineJoin='round';if(ordinary){ctx.translate(rect.x,rect.y);ctx.scale(rect.width/RECT.width,rect.height/RECT.height);ctx.translate(-RECT.x,-RECT.y);decorate(ctx,data.decor,sprites);}else decorate(ctx,data,sprites);ctx.restore();
 if(local){
  const label=data.kind==='streets'?'离线街道图 · © OpenStreetMap contributors':'本人 GPS 轨迹示意 · 无街道底图';
  ctx.fillStyle='#fffbea';ctx.fillRect(rect.x,rect.y+rect.height-42,rect.width,42);
  text(ctx,label,rect.x+rect.width/2,rect.y+rect.height-21,23,'#314c40',rect.width-24);
 }
 // Do not let paths or flags obscure the source map's bottom attribution.
 if(standard){const edge=70,dx=edge*rect.width/map.width,dy=edge*rect.height/map.height;ctx.drawImage(map,0,0,map.width,edge,rect.x,rect.y,rect.width,dy);ctx.drawImage(map,0,map.height-edge,map.width,edge,rect.x,rect.y+rect.height-dy,rect.width,dy);ctx.drawImage(map,0,edge,edge,map.height-2*edge,rect.x,rect.y+dy,dx,rect.height-2*dy);ctx.drawImage(map,map.width-edge,edge,edge,map.height-2*edge,rect.x+rect.width-dx,rect.y+dy,dx,rect.height-2*dy);}
 text(ctx,data.venueLabel||labels[image.id],239,378,24,'#123b24',285);text(ctx,'记录起终点',470,1253,23,'#fffbed',155);for(const [key,x]of [['distance',193],['duration',480],['calories',766]])text(ctx,data.metrics[key],x,1373,52,'#f47716',240);
 text(ctx,data.metrics.note,470,1469,17,'#638052',800);if(!ordinary)text(ctx,'地图数据 © OpenStreetMap contributors',470,1489,13,'#506d40',720);
}
const loadImage=(canvas,src)=>new Promise((resolve,reject)=>{const im=canvas.createImage();im.onload=()=>resolve(im);im.onerror=()=>reject(Error('海报图片加载失败，请重试'));im.src=src;});
async function render(canvas,raw,image,layer){
 const data=prepare(raw,image,layer),standard=data.kind==='standard',local=!!data.localLayer;
 if(standard&&(!layer.path||typeof layer.path!=='string'))throw Error('普通地图图片未就绪');
 canvas.width=WIDTH;canvas.height=HEIGHT;
 const load=name=>loadImage(canvas,'/room-tools/assets/'+name);
 const [map,frame,start,finish,bubbles]=await Promise.all([
  data.kind==='trace'?null:loadImage(canvas,standard||local?layer.path:image.src).catch(e=>{
   if(data.kind==='streets')return null;
   throw e;
  }),
  load('track-share-frame.png'),load('start-flag.png'),load('finish-flag.png'),
  Promise.all(data.callouts.map(async h=>{
   const q=h.placement,expected=bubbleAssets.sprites[q.key].files[0],img=await load(q.file);
   if(img.width!==expected.width||img.height!==expected.height)throw Error('气泡素材尺寸不匹配');
   return [q.file,img];
  }))
 ]);
 if(data.kind==='streets'&&!map){
  data.kind='trace';data.localLayer={...layer,kind:'trace'};data.venueLabel=image.label||'本场场地';
 }
 if((!local&&(map.width!==(standard?layer.width:image.width)||map.height!==(standard?layer.height:image.height)||map.width!==map.height))||
    frame.width!==WIDTH||frame.height!==HEIGHT||[start,finish].some(i=>i.width!==192||i.height!==192))throw Error('海报素材尺寸不匹配');
 paint(canvas.getContext('2d'),map,frame,data,image,{start,finish,bubbles:Object.fromEntries(bubbles)});
 return data;
}
module.exports={prepare,paint,render,decorate,drawFlags,anchors,WIDTH,HEIGHT,RECT,STANDARD_RECT,standardProject};
