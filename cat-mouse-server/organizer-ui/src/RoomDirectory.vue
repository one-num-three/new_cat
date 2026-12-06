<script setup lang="ts">
import {computed,onMounted,ref} from 'vue';
import {api,phases,type RoomChoice} from './types';
import {reason} from './useDesk';
const props=defineProps<{rooms:RoomChoice[];feedback:string}>();
const emit=defineEmits<{choose:[id:string];refresh:[];logout:[]}>();
type Round={roomId:string;matchId:string;endedAt:number;outcome:string;name:string|null;code:string|null;venueName:string};
type Report={outcome:string;score:{cat:number;mouse:number};currentCaptured:number;target:number;activeMs:number|null;participants:{playerId:string;name:string;team:string;points:number}[]};
const rounds=ref<Round[]>([]),more=ref(false),busy=ref(false),error=ref(''),query=ref('');
const retryAppend=ref(false);
const selected=ref<Round|null>(null),report=ref<Report|null>(null),reportError=ref('');
const listed=computed(()=>props.rooms.filter(r=>[r.name,r.code,r.venueName].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())));
const outcome=(o:string)=>({cat_win:'猫队胜',mouse_win:'鼠队胜',cancelled:'已取消'})[o]||'已结束';
const when=(t:number)=>new Date(t).toLocaleString('zh-CN',{hour12:false});
async function history(append=false){
 if(busy.value)return;
 busy.value=true;error.value='';retryAppend.value=append;
 try{
  const last=append?rounds.value.at(-1):null;
  const page=await api<{matches:Round[];more:boolean}>('organizer/workspace/archive'+(last?'?before='+last.endedAt+'&match='+last.matchId:''));
  rounds.value=append?[...rounds.value,...page.matches]:page.matches;more.value=page.more;
 }catch(e){error.value=reason(e);}finally{busy.value=false;}
}
let revision=0;
function back(){revision++;selected.value=null;report.value=null;reportError.value='';}
async function open(r:Round){
 const run=++revision;selected.value=r;report.value=null;reportError.value='';
 try{const data=await api<Report>('organizer/workspace/rooms/'+r.roomId+'/reports/'+r.matchId);if(run===revision)report.value=data;}
 catch(e){if(run===revision)reportError.value=reason(e);}
}
function refresh(){emit('refresh');void history();}
onMounted(()=>void history());
</script>
<template>
 <main class="directory">
  <section class="directory-paper sdv-card">
   <header><div><small>猫鼠行动 · 中控台</small><h1>{{selected?'场次复盘':'选择房间'}}</h1></div>
    <div class="dir-head-actions">
     <button v-if="!selected" :disabled="busy" @click="refresh">刷新列表</button>
     <button v-if="selected" @click="back">返回房间列表</button>
     <button v-else @click="emit('logout')">退出登录</button>
    </div>
   </header>
   <p v-if="feedback" role="status">{{feedback}}</p>
   <template v-if="!selected">
    <div class="section-title"><h2>当前房间 · {{rooms.length}}</h2></div>
    <input v-if="rooms.length" v-model="query" aria-label="搜索当前房间" placeholder="搜索活动名、场地或房间码">
    <button v-for="r in listed" :key="r.id" class="directory-row active-room" @click="emit('choose',r.id)">
     <span><b>{{r.name||r.venueName}}</b><small>{{r.code}} · {{r.joined}} 人 · {{phases[r.phase]}}</small></span><strong>进入 →</strong>
    </button>
    <p v-if="!listed.length">{{rooms.length?'没有匹配的房间。':'暂无当前房间。小程序创建房间后，可在这里刷新查看。'}}</p>
    <h2>往期场次</h2>
    <button v-for="r in rounds" :key="r.matchId" class="directory-row archived-round" @click="open(r)">
     <span><b>{{r.name||r.venueName}}</b><small>{{r.code?('房间 '+r.code):'已归档场次'}} · {{when(r.endedAt)}}</small></span><strong>{{outcome(r.outcome)}} ›</strong>
    </button>
    <p v-if="error" role="alert">往期场次加载失败。{{error}} <button @click="history(retryAppend)">重试</button></p>
    <p v-if="busy" role="status">正在读取往期场次…</p>
    <p v-else-if="!rounds.length&&!error">暂无已归档的场次。</p>
    <button v-if="more&&!error" :disabled="busy" @click="history(true)">查看更早场次</button>
   </template>
   <template v-else>
    <h2>{{selected.name||selected.venueName}}</h2><p>{{when(selected.endedAt)}} · {{outcome(selected.outcome)}}</p>
    <p v-if="reportError" role="alert">{{reportError}} <button @click="open(selected)">重试复盘</button></p>
    <p v-else-if="!report">正在读取战报…</p>
    <template v-else><div class="report-score">猫队 {{report.score.cat}} 分 · 鼠队 {{report.score.mouse}} 分</div>
     <p>捕获 {{report.currentCaptured}} / {{report.target}}<span v-if="report.activeMs!==null"> · 有效时长 {{Math.floor(report.activeMs/60000)}} 分 {{Math.floor(report.activeMs/1000)%60}} 秒</span></p>
     <h2>参与成员 · {{report.participants.length}}</h2>
     <div v-for="p in report.participants" :key="p.playerId" class="directory-row"><span>{{p.name}}</span><span>{{p.team==='cat'?'猫队':'鼠队'}} · {{p.points}} 分</span></div>
    </template>
   </template>
  </section>
 </main>
</template>
<style scoped>
.directory{height:100%;overflow:auto;background:#d4e8b3;padding:clamp(10px,3vw,32px);box-sizing:border-box}
.directory-paper{max-width:760px;margin:0 auto;padding:clamp(10px,3vw,25px);color:var(--wood-dark)}
header,.section-title,.directory-row{display:flex;justify-content:space-between;align-items:center;gap:12px}
.dir-head-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
h1{margin:3px 0;font-size:clamp(23px,4vw,32px)}h2{font-size:18px;margin:20px 0 10px}
.directory button,.directory input{padding:8px 12px;border:2px solid #94643a;border-radius:0;background:var(--paper);color:inherit}
.directory input{width:100%;margin-bottom:10px}
.directory-row{width:100%;margin:6px 0;padding:10px 14px;text-align:left;overflow-wrap:anywhere}
.directory-row small{display:block;font-size:12px;line-height:1.5;margin-top:4px}
.directory-row strong{white-space:nowrap;color:var(--green-dark);font-size:13px}
.report-score{padding:12px;background:#e2edbf;font-weight:700}
</style>
