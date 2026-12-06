<script setup lang="ts">
import {computed,nextTick,onMounted,onUnmounted,reactive,ref,shallowReactive,watch} from 'vue';
import {cameraProjection,drawTerrain,drawTiles,projector,type Feature,type Screen} from './cartography';
import {nativePlane,viewportTiles,localCoverage} from './native-tiles';
import type {MapTile} from './native-tiles';
import type {Geography} from './vector-geography';
import {team,memberState,qualityNames,time,type Room,type Detail,type Place,type Member,type Capture} from './types';
import catMarker from './assets/cat-marker.png';
import mouseMarker from './assets/mouse-marker.png';
import lobbyMarker from './assets/lobby-marker.png';
const props=defineProps<{room:Room;selected:string;detail:Detail|null;focusEvent:Capture|null;showTrack?:boolean}>();
const emit=defineEmits<{pick:[id:string];clear:[]}>();
const el=ref<HTMLDivElement>(),base=ref<HTMLCanvasElement>(),geography=ref<HTMLCanvasElement>(),overlay=ref<HTMLCanvasElement>();
const size=reactive({w:1,h:1}),cam=reactive({cx:0,cy:0,scale:1});
const shapes=ref<Feature[]>([]),known=ref(false),moved=ref(false);
const native=computed(()=>props.room.venue.id==='native-gcj02-v1');
const provider=ref<'vector'|'gaode'>('vector');
const vectorMode=computed(()=>native.value&&provider.value==='vector');
const dragging=ref(false),zooming=ref(false);
let zoomTimer:number|undefined,tileRedrawTimer:number|undefined,disposed=false;
const linear=computed(()=>projector(props.room.venue.center,cam,size.w,size.h));
const space=computed(()=>vectorMode.value?nativePlane(props.room.venue.center):null);
const proj=computed(()=>space.value?cameraProjection(space.value.world,cam,size.w,size.h):linear.value);
const viewKey=computed(()=>[props.room.id,props.room.venue.id,props.room.venue.revision,props.room.venue.center.lng,props.room.venue.center.lat].join('/'));
const fitted=ref(''),attempt=ref(0);
const tiles=computed(()=>space.value&&fitted.value===viewKey.value?viewportTiles(space.value,cam,size.w,size.h):[]);
const coverage=computed(()=>space.value?localCoverage(space.value,cam,size.w,size.h):null);
const data=shallowReactive(new Map<string,Geography>()),failed=reactive(new Set<string>()),pending=new Map<string,AbortController>();
const ready=computed(()=>tiles.value.filter(t=>data.has(t.id)).length);
const failure=computed(()=>native.value&&(!space.value||tiles.value.some(t=>failed.has(t.id))));
const loading=computed(()=>native.value&&!failure.value&&!ready.value);
const tileNotice=computed(()=>{
 if(!failure.value)return '正在加载地理底图…';
 const missed=ready.value?'部分底图加载失败':'底图加载失败';
 return known.value&&coverage.value?missed+'，已显示本地场地资料':missed;
});
function retry(){attempt.value++;failed.clear();}
let renderer:typeof import('./vector-geography')|undefined;
function cancelTiles(){for(const request of pending.values())request.abort();pending.clear();}
async function loadTile(tile:MapTile,roomId:string){
 const request=new AbortController();pending.set(tile.id,request);
 try{
   const url='../api/v2/organizer/workspace/rooms/'+encodeURIComponent(roomId)+'/basemap/'+tile.z+'/'+tile.col+'/'+tile.row+'.pbf';
   const [res,codec]=await Promise.all([fetch(url,{signal:request.signal}),import('./vector-geography')]);
   if(!res.ok)throw Error('tile');
   const bytes=await res.arrayBuffer();
   if(request.signal.aborted)return;
   const decoded=codec.decodeGeography(bytes);renderer=codec;
   data.set(tile.id,decoded);
   // Keep a small set of already viewed tiles for quick backtracking; never prefetch off-screen data.
   if(data.size>24){const visible=new Set(tiles.value.map(t=>t.id));for(const key of data.keys())if(!visible.has(key)){data.delete(key);break;}}
 }catch{if(!request.signal.aborted)failed.add(tile.id);}
 finally{if(pending.get(tile.id)===request)pending.delete(tile.id);}
}
watch(()=>[viewKey.value,attempt.value,tiles.value.map(t=>t.id).join(',')].join('|'),()=>{
 const visible=new Set(tiles.value.map(t=>t.id));
 for(const [key,request] of pending)if(!visible.has(key)){request.abort();pending.delete(key);}
 for(const key of failed)if(!visible.has(key))failed.delete(key);
 for(const t of tiles.value)if(!data.has(t.id)&&!failed.has(t.id)&&!pending.has(t.id))void loadTile(t,props.room.id);
});
function constrain(){if(space.value)cam.cy=Math.min((1-space.value.origin.y)*space.value.span,Math.max(-space.value.origin.y*space.value.span,cam.cy));}
const pins=computed(()=>props.room.members.filter((m):m is Member&{position:NonNullable<Member['position']>}=>!!m.position).map(m=>({m,...proj.value.project(m.position)})).filter(p=>p.x>=-25&&p.y>=-25&&p.x<=size.w+25&&p.y<=size.h+25));
const scaleBar=computed(()=>{const raw=100/cam.scale,pow=10**Math.floor(Math.log10(raw)),step=[5,2,1].find(v=>v*pow<=raw)||1;return step*pow;});
function snapPins(){
 zooming.value=true;
 if(zoomTimer!==undefined)window.clearTimeout(zoomTimer);
 zoomTimer=window.setTimeout(()=>{zoomTimer=undefined;zooming.value=false;},120);
}
function fit(){
 if(size.w<=1||size.h<=1)return;
 snapPins();
 const bounds=props.room.venue.boundary.map(proj.value.world).filter(p=>Number.isFinite(p.x)&&Number.isFinite(p.y));
 if(!bounds.length){const c=proj.value.world(props.room.venue.center);cam.cx=c.x;cam.cy=c.y;cam.scale=1;fitted.value=viewKey.value;return;}
 const xs=bounds.map(p=>p.x),ys=bounds.map(p=>p.y),l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
 cam.cx=(l+r)/2;cam.cy=(t+b)/2;
 cam.scale=Math.min((size.w*(size.w<650?.87:.84))/Math.max(40,r-l),(size.h*(size.w<650?.64:.80))/Math.max(40,b-t));
 fitted.value=viewKey.value;
}
function center(p:Place){
 snapPins();
 const q=proj.value.world(p);
 cam.cx=q.x+(size.w>=700&&props.selected?size.w*.10/cam.scale:0);
 cam.cy=q.y+(size.w<700&&props.selected?size.h*.19/cam.scale:0);
}
function zoom(factor:number,x=size.w/2,y=size.h/2){
 zooming.value=true;
 if(zoomTimer!==undefined)window.clearTimeout(zoomTimer);
 zoomTimer=window.setTimeout(()=>{zoomTimer=undefined;zooming.value=false;},120);
 const previous=cam.scale,next=Math.max(.03,Math.min(28,previous*factor));
 cam.cx+=(x-size.w/2)*(1/previous-1/next);cam.cy+=(y-size.h/2)*(1/previous-1/next);cam.scale=next;constrain();
}
defineExpose({fit,center,zoom});
function wheel(e:WheelEvent){const b=el.value?.getBoundingClientRect();if(b)zoom(Math.exp(-e.deltaY*.0015),e.clientX-b.left,e.clientY-b.top);}
const pointers=new Map<number,Screen>();
let startX=0,startY=0,downPinId:string|null=null;
function start(e:PointerEvent){
 if(e.target instanceof Element&&e.target.closest('a,button:not(.map-pin)'))return;
 const pinEl=e.target instanceof Element?e.target.closest('.map-pin'):null;
 if(pointers.size===0){
  downPinId=pinEl?.getAttribute('data-player')||null;
  startX=e.clientX;startY=e.clientY;moved.value=false;
 }else{
  downPinId=null;
 }
 pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
 el.value?.setPointerCapture(e.pointerId);
}
function move(e:PointerEvent){
 const p=pointers.get(e.pointerId);if(!p)return;
 const dx=e.clientX-p.x,dy=e.clientY-p.y;
 const other=[...pointers.entries()].find(a=>a[0]!==e.pointerId)?.[1];
 if(other){
  moved.value=true;dragging.value=true;
  const a=Math.hypot(p.x-other.x,p.y-other.y),b=Math.hypot(e.clientX-other.x,e.clientY-other.y);
  const box=el.value?.getBoundingClientRect();
  if(a>3&&box)zoom(b/a,(other.x+e.clientX)/2-box.left,(other.y+e.clientY)/2-box.top);
 }else{
  if(!moved.value){
   if(Math.hypot(e.clientX-startX,e.clientY-startY)>4){moved.value=true;dragging.value=true;}
   else return;
  }
  cam.cx-=dx/cam.scale;cam.cy-=dy/cam.scale;constrain();
 }
 pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
}
function end(e:PointerEvent){
 if(!pointers.delete(e.pointerId))return;
 if(!pointers.size){
  dragging.value=false;
  const wasMoved=moved.value,pickedId=downPinId;
  downPinId=null;
  if(!wasMoved&&e.type!=='pointercancel'){
   if(pickedId)emit('pick',pickedId);
   else emit('clear');
  }
 }
}
function ctxFor(canvas:HTMLCanvasElement|undefined){
 if(!canvas)return;const ratio=Math.min(window.devicePixelRatio||1,2);
 const w=Math.round(size.w*ratio),h=Math.round(size.h*ratio);
 if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
 const ctx=canvas.getContext('2d');if(!ctx)return;ctx.setTransform(ratio,0,0,ratio,0,0);return ctx;
}
function scheduleTerrain(){
 if(disposed||tileRedrawTimer!==undefined)return;
 tileRedrawTimer=requestAnimationFrame(()=>{tileRedrawTimer=undefined;terrain();});
}
const vectorPoints=new Map<string,Screen>();
function terrain(){
 const ctx=ctxFor(base.value);if(!ctx)return;
 if(native.value&&!vectorMode.value){drawTiles(ctx,size.w,size.h,props.room.venue.center,cam,linear.value.project,linear.value.unproject,scheduleTerrain);return;}
 if(!native.value){drawTerrain(ctx,size.w,size.h,shapes.value,proj.value.project,cam.scale,known.value);return;}
 ctx.clearRect(0,0,size.w,size.h);
 const region=coverage.value;
 if(!region||!known.value||!space.value)return;
 ctx.save();ctx.beginPath();ctx.rect(region.left,region.top,region.right-region.left,region.bottom-region.top);ctx.clip();
 const projectVector=(p:Place)=>{
   const key=p.lng+'/'+p.lat;
   let pos=vectorPoints.get(key);
   if(!pos){pos=space.value!.world(p);vectorPoints.set(key,pos);}
   return {x:size.w/2+(pos.x-cam.cx)*cam.scale,y:size.h/2+(pos.y-cam.cy)*cam.scale};
 };
 drawTerrain(ctx,size.w,size.h,shapes.value,projectVector,cam.scale,true);
 ctx.restore();
}
function streetMap(){
 const ctx=ctxFor(geography.value);if(!ctx)return;
 ctx.clearRect(0,0,size.w,size.h);
 renderer?.drawGeography(ctx,size.w,size.h,tiles.value,data,cam.scale);
}
function draw(){
 const ctx=ctxFor(overlay.value);if(!ctx)return;ctx.clearRect(0,0,size.w,size.h);
 const pixel=proj.value.project,ring=props.room.venue.boundary;
 const line=(rows:Place[])=>{ctx.beginPath();rows.forEach((p,i)=>{const q=pixel(p);if(i===0)ctx.moveTo(q.x,q.y);else ctx.lineTo(q.x,q.y);});};
 if(ring.length){
  line(ring);ctx.closePath();
  ctx.fillStyle='rgba(45,106,79,.10)';ctx.fill();
  ctx.setLineDash([8,6]);ctx.strokeStyle='#357a38';ctx.lineWidth=2.5;ctx.stroke();ctx.setLineDash([]);
  for(const pt of ring){const v=pixel(pt);ctx.beginPath();ctx.arc(v.x,v.y,3.5,0,Math.PI*2);ctx.fillStyle='#fffdf4';ctx.fill();ctx.strokeStyle='#357a38';ctx.lineWidth=1.8;ctx.stroke();}
 }
 const sz=props.room.supplyZone;
 if(sz){
  const c=pixel({lat:sz.lat,lng:sz.lng}),rad=Math.max(18,sz.radiusM*cam.scale);
  ctx.beginPath();ctx.arc(c.x,c.y,rad,0,Math.PI*2);
  ctx.fillStyle='rgba(40, 116, 100, 0.16)';ctx.fill();
  ctx.setLineDash([6,5]);ctx.strokeStyle='#287464';ctx.lineWidth=2.5;ctx.stroke();ctx.setLineDash([]);
  ctx.beginPath();ctx.arc(c.x,c.y,4.5,0,Math.PI*2);ctx.fillStyle='#287464';ctx.fill();ctx.strokeStyle='#fffdf4';ctx.lineWidth=2;ctx.stroke();
  const rem=sz.closesAt>props.room.at?' '+Math.max(0,Math.ceil((sz.closesAt-props.room.at)/1000))+'s':'';
  const label='补给圈'+rem;
  ctx.font='600 12px "Microsoft YaHei",sans-serif';
  const tw=ctx.measureText(label).width+14,bx=Math.round(c.x-tw/2),by=Math.round(c.y-rad-26<8?c.y+10:c.y-rad-26);
  ctx.fillStyle='#fbe3b0';ctx.fillRect(bx,by,tw,22);
  ctx.strokeStyle='#287464';ctx.lineWidth=2;ctx.strokeRect(bx,by,tw,22);
  ctx.fillStyle='#174e39';ctx.textAlign='center';ctx.fillText(label,bx+tw/2,by+15);
  ctx.textAlign='left';
 }
 const selected=props.room.members.find(p=>p.id===props.selected),d=props.detail;
 if(selected?.position){
   const v=pixel(selected.position),radius=Math.min(180,Math.max(13,selected.position.accuracy*cam.scale));
   ctx.beginPath();ctx.arc(v.x,v.y,radius,0,Math.PI*2);ctx.fillStyle='rgba(222,146,40,.11)';ctx.fill();ctx.strokeStyle='rgba(193,128,40,.45)';ctx.lineWidth=1;ctx.stroke();
 }
 if(!d||!props.showTrack)return;
 const segments:Place[][]=[];let last:typeof d.points[number]|undefined;
 for(const q of d.points){if(!last||last.segment!==q.segment||q.at-last.at>12000)segments.push([]);segments.at(-1)!.push(q);last=q;}
 const ink=selected?.team==='mouse'?'#227d60':'#dc7d24';
 for(const segment of segments){line(segment);ctx.lineCap='round';ctx.lineJoin='round';ctx.strokeStyle='#fffdf4';ctx.lineWidth=7;ctx.stroke();ctx.strokeStyle=ink;ctx.lineWidth=4;ctx.stroke();}
 const badge=(p:Place,label:string,focus=false)=>{
   const q=pixel(p);ctx.beginPath();ctx.arc(q.x,q.y,focus?7:4,0,Math.PI*2);ctx.fillStyle=ink;ctx.fill();ctx.strokeStyle='#fffdf4';ctx.lineWidth=2;ctx.stroke();
   if(label){ctx.font='700 11px "Microsoft YaHei",sans-serif';const width=ctx.measureText(label).width+12,bx=Math.round(q.x+8),by=Math.round(q.y+4);ctx.fillStyle='#fbe3b0';ctx.fillRect(bx,by,width,20);ctx.strokeStyle='#3b1c0a';ctx.lineWidth=2;ctx.strokeRect(bx,by,width,20);ctx.fillStyle='#3b1d0b';ctx.textAlign='left';ctx.fillText(label,bx+6,by+14);}
 };
 if(d.points.length)badge(d.points[0],'起点');
 for(const e of d.captures)if(e.position)badge(e.position,e.seq===props.focusEvent?.seq?time(e.at)+' '+(e.caught?'被抓':'抓捕'):'',e.seq===props.focusEvent?.seq);
}
let observer:ResizeObserver,run=0;
const vectorId=computed(()=>native.value?coverage.value?.id:props.room.venue.id);
watch(vectorId,async id=>{
 const serial=++run;known.value=false;shapes.value=[];vectorPoints.clear();
 if(!id||!['xuanwu-v4','seu-jiulonghu-v1','seu-sipailou-v1'].includes(id))return;
 try{const res=await fetch('./venues/'+id+'.json');if(!res.ok)return;const data=await res.json();if(serial===run){shapes.value=data.features;known.value=true;}}catch{/* 离线时仍显示边界和真实坐标。 */}
},{immediate:true});
watch([()=>cam.cx,()=>cam.cy,()=>cam.scale,()=>size.w,()=>size.h,shapes,ready,viewKey],()=>{terrain();streetMap();draw();},{flush:'post'});
watch(()=>[props.detail,props.room,props.selected,props.focusEvent,props.showTrack],draw,{flush:'post'});
watch([viewKey,provider],()=>{
 fitted.value='';cancelTiles();data.clear();failed.clear();vectorPoints.clear();
 void nextTick(fit);
},{flush:'sync'});
watch(()=>props.selected,()=>{const p=props.room.members.find(m=>m.id===props.selected)?.position;if(size.w<700&&p)center(p);});
onMounted(()=>{observer=new ResizeObserver(([entry])=>{snapPins();size.w=entry.contentRect.width;size.h=entry.contentRect.height;if(fitted.value!==viewKey.value)fit();const p=props.focusEvent?.position||props.room.members.find(m=>m.id===props.selected)?.position;if(size.w<700&&p)center(p);});observer.observe(el.value!);});
onUnmounted(()=>{disposed=true;run++;observer?.disconnect();cancelTiles();if(tileRedrawTimer!==undefined)cancelAnimationFrame(tileRedrawTimer);if(zoomTimer!==undefined)window.clearTimeout(zoomTimer);});
</script>
<template>
 <div ref="el" class="field-map" :class="{moving:dragging||zooming}" aria-label="本房间实时地图" @pointerdown="start" @pointermove="move" @pointerup="end" @pointercancel="end" @wheel.prevent="wheel" @dragstart.prevent>
   <canvas ref="base" class="map-layer"></canvas>
   <canvas v-if="vectorMode" ref="geography" class="native-tiles map-layer" aria-label="自定义场地地理底图" :data-visible="tiles.length" :data-ready="ready"></canvas>
   <canvas ref="overlay" class="map-layer"></canvas>
   <button v-for="{m,x,y} in pins" :key="m.id" class="map-pin" :class="[m.team||'lobby',{chosen:m.id===selected,distress:!!m.sos,muted:!m.online||m.status==='captured'||m.status==='left',weak:['poor','stale'].includes(m.quality.level)||m.outside}]" :style="{left:x+'px',top:y+'px'}" :aria-label="m.name+(m.simulated?'，测试模拟':'')+'，'+team(m)+'，'+memberState(m)+'，定位'+qualityNames[m.quality.level]" :aria-pressed="m.id===selected" :data-player="m.id" @dragstart.prevent @click.stop="$event.detail===0&&emit('pick',m.id)">
     <span class="pin-body"><img class="pin-sprite" :src="m.team==='cat'?catMarker:m.team==='mouse'?mouseMarker:lobbyMarker" alt="" draggable="false" /></span>
     <span v-if="m.simulated||m.id===selected||m.outside||cam.scale>1.4&&pins.length<=30" class="pin-label"><span v-if="m.id===selected||m.outside||cam.scale>1.4&&pins.length<=30">{{m.name}}</span><span v-if="m.simulated" class="pin-sim" :class="{solo:!(m.id===selected||m.outside||cam.scale>1.4&&pins.length<=30)}">模拟</span></span>
   </button>
   <button v-if="native" type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm basemap-toggle" @click.stop="provider=vectorMode?'gaode':'vector'">{{vectorMode?'切换高德底图':'切换矢量底图'}}</button>
   <div class="map-credit">
     <span v-if="vectorMode&&(loading||failure)" class="tile-notice" role="status">{{tileNotice}}
       <button v-if="failure" type="button" @click.stop="retry">重试</button>
     </span>
     <template v-if="vectorMode"><a href="https://openfreemap.org/" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> · <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">© OpenMapTiles</a> · </template>
     <span v-if="native&&!vectorMode">高德地图 · GCJ-02</span><a v-else-if="known||vectorMode" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a><span v-else>GCJ-02 场地坐标图</span>
   </div>
   <div class="map-scale" :style="{width:Math.round(scaleBar*cam.scale)+'px'}">{{scaleBar}} 米</div>
 </div>
</template>
<style scoped>
.basemap-toggle{position:absolute;top:12px;right:12px;z-index:6;white-space:nowrap}
.map-credit{background:rgba(255,255,250,.92);padding:2px 4px;color:#384a40}
.tile-notice{display:block;line-height:1.6;font-size:12px}
.tile-notice button{border:0;background:none;color:#185b42;text-decoration:underline;padding:0 3px}
@media print{.basemap-toggle{display:none!important}.map-credit{display:block!important;color:#000;background:#fff}}
</style>
