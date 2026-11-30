<script setup lang="ts">
import {computed,nextTick,onMounted,onUnmounted,reactive,ref,watch} from 'vue';
import {drawTerrain,projector,type Feature,type Screen} from './cartography';
import {team,memberState,qualityNames,time,type Room,type Detail,type Place,type Member,type Capture} from './types';
const props=defineProps<{room:Room;selected:string;detail:Detail|null;focusEvent:Capture|null}>();
const emit=defineEmits<{pick:[id:string];clear:[]}>();
const el=ref<HTMLDivElement>(),base=ref<HTMLCanvasElement>(),overlay=ref<HTMLCanvasElement>();
const size=reactive({w:1,h:1}),cam=reactive({cx:0,cy:0,scale:1});
const shapes=ref<Feature[]>([]),known=ref(false),moved=ref(false);
const proj=computed(()=>projector(props.room.venue.center,cam,size.w,size.h));
const pins=computed(()=>props.room.members.filter((m):m is Member&{position:NonNullable<Member['position']>}=>!!m.position).map(m=>({m,...proj.value.project(m.position)})).filter(p=>p.x>=-25&&p.y>=-25&&p.x<=size.w+25&&p.y<=size.h+25));
const scaleBar=computed(()=>{const raw=100/cam.scale,pow=10**Math.floor(Math.log10(raw)),step=[5,2,1].find(v=>v*pow<=raw)||1;return step*pow;});
function fit(){
 const bounds=props.room.venue.boundary.map(proj.value.world);if(!bounds.length)return;
 const xs=bounds.map(p=>p.x),ys=bounds.map(p=>p.y),l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
 cam.cx=(l+r)/2;cam.cy=(t+b)/2;
 cam.scale=Math.min((size.w*(size.w<650?.87:.84))/Math.max(40,r-l),(size.h*(size.w<650?.64:.80))/Math.max(40,b-t));
}
function center(p:Place){
 const q=proj.value.world(p);
 cam.cx=q.x+(size.w>=700&&props.selected?size.w*.10/cam.scale:0);
 cam.cy=q.y+(size.w<700&&props.selected?size.h*.19/cam.scale:0);
}
function zoom(factor:number,x=size.w/2,y=size.h/2){
 const previous=cam.scale,next=Math.max(.03,Math.min(28,previous*factor));
 cam.cx+=(x-size.w/2)*(1/previous-1/next);cam.cy+=(y-size.h/2)*(1/previous-1/next);cam.scale=next;
}
defineExpose({fit,center,zoom});
const pointers=new Map<number,Screen>();
function start(e:PointerEvent){if(e.target instanceof Element&&e.target.closest('button,a'))return;pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});el.value?.setPointerCapture(e.pointerId);if(pointers.size===1)moved.value=false;}
function move(e:PointerEvent){
 const p=pointers.get(e.pointerId);if(!p)return;
 const dx=e.clientX-p.x,dy=e.clientY-p.y;
 if(Math.abs(dx)+Math.abs(dy)>1)moved.value=true;
 const other=[...pointers.entries()].find(a=>a[0]!==e.pointerId)?.[1];
 if(other){const a=Math.hypot(p.x-other.x,p.y-other.y),b=Math.hypot(e.clientX-other.x,e.clientY-other.y);if(a>3)zoom(b/a,(other.x+e.clientX)/2,(other.y+e.clientY)/2);}
 else{cam.cx-=dx/cam.scale;cam.cy-=dy/cam.scale;}
 pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
}
function end(e:PointerEvent){if(!pointers.delete(e.pointerId))return;if(!pointers.size&&!moved.value&&e.type!=='pointercancel')emit('clear');}
function ctxFor(canvas:HTMLCanvasElement|undefined){
 if(!canvas)return;const ratio=Math.min(window.devicePixelRatio||1,2);
 const w=Math.round(size.w*ratio),h=Math.round(size.h*ratio);
 if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
 const ctx=canvas.getContext('2d');if(!ctx)return;ctx.setTransform(ratio,0,0,ratio,0,0);return ctx;
}
function terrain(){const ctx=ctxFor(base.value);if(ctx)drawTerrain(ctx,size.w,size.h,shapes.value,proj.value.project,cam.scale,known.value);}
function draw(){
 const ctx=ctxFor(overlay.value);if(!ctx)return;ctx.clearRect(0,0,size.w,size.h);
 const pixel=proj.value.project,ring=props.room.venue.boundary;
 const line=(rows:Place[])=>{ctx.beginPath();rows.forEach((p,i)=>{const q=pixel(p);if(i===0)ctx.moveTo(q.x,q.y);else ctx.lineTo(q.x,q.y);});};
 if(ring.length){line(ring);ctx.closePath();ctx.setLineDash([5,7]);ctx.strokeStyle='#6d8d74';ctx.lineWidth=1.5;ctx.stroke();ctx.setLineDash([]);}
 const selected=props.room.members.find(p=>p.id===props.selected),d=props.detail;
 if(selected?.position){
   const v=pixel(selected.position),radius=Math.min(180,Math.max(13,selected.position.accuracy*cam.scale));
   ctx.beginPath();ctx.arc(v.x,v.y,radius,0,Math.PI*2);ctx.fillStyle='rgba(222,146,40,.11)';ctx.fill();ctx.strokeStyle='rgba(193,128,40,.45)';ctx.lineWidth=1;ctx.stroke();
 }
 if(!d)return;
 const segments:Place[][]=[];let last:typeof d.points[number]|undefined;
 for(const q of d.points){if(!last||last.segment!==q.segment||q.at-last.at>12000)segments.push([]);segments.at(-1)!.push(q);last=q;}
 const ink=selected?.team==='mouse'?'#227d60':'#dc7d24';
 for(const segment of segments){line(segment);ctx.lineCap='round';ctx.lineJoin='round';ctx.strokeStyle='#fffdf4';ctx.lineWidth=7;ctx.stroke();ctx.strokeStyle=ink;ctx.lineWidth=4;ctx.stroke();}
 const badge=(p:Place,label:string,focus=false)=>{
   const q=pixel(p);ctx.beginPath();ctx.arc(q.x,q.y,focus?7:4,0,Math.PI*2);ctx.fillStyle=ink;ctx.fill();ctx.strokeStyle='white';ctx.lineWidth=2;ctx.stroke();
   if(label){ctx.font='600 12px "Microsoft YaHei",sans-serif';const width=ctx.measureText(label).width+13;ctx.fillStyle='#fffff9';ctx.beginPath();ctx.roundRect(q.x+7,q.y+4,width,21,6);ctx.fill();ctx.fillStyle='#394239';ctx.textAlign='left';ctx.fillText(label,q.x+13,q.y+19);}
 };
 if(d.points.length)badge(d.points[0],'起点');
 for(const e of d.captures)if(e.position)badge(e.position,e.seq===props.focusEvent?.seq?time(e.at)+' '+(e.caught?'被抓':'抓捕'):'',e.seq===props.focusEvent?.seq);
}
let observer:ResizeObserver,run=0;
watch(()=>props.room.venue.id,async id=>{
 const serial=++run;known.value=false;shapes.value=[];
 if(!['xuanwu-v4','seu-jiulonghu-v1','seu-sipailou-v1'].includes(id))return;
 try{const res=await fetch('./venues/'+id+'.json');if(!res.ok)return;const data=await res.json();if(serial===run){shapes.value=data.features;known.value=true;}}catch{/* 离线时仍显示边界和真实坐标。 */}
},{immediate:true});
watch(()=>[cam.cx,cam.cy,cam.scale,size.w,size.h,shapes.value,props.room.venue.center.lat,props.room.venue.center.lng],()=>{terrain();draw();},{flush:'post'});
watch(()=>[props.detail,props.room,props.selected,props.focusEvent],draw,{flush:'post'});
watch(()=>props.room.id+'/'+props.room.venue.revision,()=>nextTick(fit));
watch(()=>props.selected,()=>{const p=props.room.members.find(m=>m.id===props.selected)?.position;if(size.w<700&&p)center(p);});
onMounted(()=>{observer=new ResizeObserver(([entry])=>{size.w=entry.contentRect.width;size.h=entry.contentRect.height;fit();const p=props.focusEvent?.position||props.room.members.find(m=>m.id===props.selected)?.position;if(size.w<700&&p)center(p);});observer.observe(el.value!);});
onUnmounted(()=>{run++;observer?.disconnect();});
</script>
<template>
 <div ref="el" class="field-map" aria-label="本房间实时地图" @pointerdown="start" @pointermove="move" @pointerup="end" @pointercancel="end" @wheel.prevent="zoom(Math.exp(-$event.deltaY*.0015),$event.clientX,$event.clientY)">
   <canvas ref="base" class="map-layer"></canvas><canvas ref="overlay" class="map-layer"></canvas>
   <button v-for="{m,x,y} in pins" :key="m.id" class="map-pin" :class="[m.team||'lobby',{chosen:m.id===selected,distress:!!m.sos,muted:!m.online||m.status==='captured'||m.status==='left',weak:['poor','stale'].includes(m.quality.level)||m.outside}]" :style="{left:x+'px',top:y+'px'}" :aria-label="m.name+(m.simulated?'，测试模拟':'')+'，'+team(m)+'，'+memberState(m)+'，定位'+qualityNames[m.quality.level]" :aria-pressed="m.id===selected" :data-player="m.id" @click.stop="emit('pick',m.id)">
     <span class="pin-body"><span class="animal"><i></i></span></span>
     <span v-if="m.simulated||m.id===selected||m.outside||cam.scale>1.4&&pins.length<=30" class="pin-label"><span v-if="m.id===selected||m.outside||cam.scale>1.4&&pins.length<=30">{{m.name}}</span><span v-if="m.simulated" class="pin-sim">测试模拟</span></span>
   </button>
   <div class="map-credit"><a v-if="known" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap</a><span v-else>GCJ-02 场地坐标图</span></div>
   <div class="map-scale" :style="{width:Math.round(scaleBar*cam.scale)+'px'}">{{scaleBar}} 米</div>
 </div>
</template>
