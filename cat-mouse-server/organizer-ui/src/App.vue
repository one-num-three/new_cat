<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue';
import FieldMap from './FieldMap.vue';
import RoomDirectory from './RoomDirectory.vue';
import {useDesk,reason} from './useDesk';
import {api,ApiError,phases,qualityNames,age,memberState,team,time,type Capture,type Member} from './types';
import hudCat from './assets/hud-cat.svg';
import hudMouse from './assets/hud-mouse.svg';

const {rooms,room,current,role,signed,selected,person,detail,focusEvent,feedback,status,demo,directEntry,passwordEntry,entryError,serverClock,loading,pick,choose,login,loginPassword,enterDemo,logout,refresh,pullDetail,directory,discardRoom,roomList}=useDesk();
const map=ref<InstanceType<typeof FieldMap>>();
const tab=ref<'controls'|'people'|'events'>('controls');
const sidebarOpen=ref(true),switcherOpen=ref(false),roomQuery=ref('');
const query=ref(''),filter=ref('all'),code=ref(''),note=ref(''),message=ref(''),busy=ref(false),scoreDelta=ref(0);
const password=ref(''),usePasswordMode=ref(false),loginError=ref('');
const usingPassword=computed(()=>passwordEntry.value&&!directEntry.value&&usePasswordMode.value);
const rows=ref<{seq:number;at:number;kind:string;action?:string;text?:string;minutes?:number;member?:string;cat?:string;mouse?:string;points?:number;reason?:string;delta?:number;note?:string;team?:string;status?:string;outcome?:string;beforeTarget?:number;target?:number;rule?:{target:number;capturePoints:number};before?:{target:number;capturePoints:number};after?:{target:number;capturePoints:number}}[]>([]);
let command='',stamp=0,requestRun=0,submittedNote:string|null=null;

const addingIn=reactive(new Set<string>());
const addCommands=new Map<string,string>();
const lastAdded=ref<{playerId:string;name:string}|null>(null);
const retryAdd=ref(false);
let roomVisit=0;

function pendingCommand(id:string){
  try{return addCommands.get(id)||sessionStorage.getItem('organizer.addPlayer.'+id);}
  catch{return addCommands.get(id);}
}
function saveCommand(id:string,value:string|null){
  if(value)addCommands.set(id,value);else addCommands.delete(id);
  try{
    const key='organizer.addPlayer.'+id;
    if(value)sessionStorage.setItem(key,value);else sessionStorage.removeItem(key);
  }catch{/* The in-memory command still protects retries in this tab. */}
}
watch(current,id=>{roomVisit++;lastAdded.value=null;retryAdd.value=!!pendingCommand(id);},{flush:'sync'});

async function addSinglePlayer(){
  const id=current.value,visit=roomVisit;
  if(!id || room.value?.id!==id || addingIn.has(id))return false;
  const commandId=pendingCommand(id)||crypto.randomUUID();
  saveCommand(id,commandId);addingIn.add(id);
  try{
    const added=await api<{playerId:string;name:string}>('organizer/workspace/rooms/'+id+'/simulated-players','POST',{commandId});
    saveCommand(id,null);
    if(current.value===id){
      retryAdd.value=false;
      if(roomVisit===visit){lastAdded.value=added;feedback.value=added.name+' 已加入本房间';}
      await refresh();
      void directory();
    }
    return current.value===id && roomVisit===visit;
  }catch(e){
    const uncertain=!(e instanceof ApiError)||e.status>=500;
    if(!uncertain)saveCommand(id,null);
    if(current.value===id){
      retryAdd.value=uncertain;
      if(roomVisit===visit)feedback.value=uncertain?'暂未收到添加结果，可点击重试核对本次操作。':reason(e);
    }
    return false;
  }finally{addingIn.delete(id);}
}

async function addPlayers(count=1){
  const visit=roomVisit;
  let addedCount=0;
  for(let i=0;i<count;i++){
    if(roomVisit!==visit)break;
    const ok=await addSinglePlayer();
    if(!ok)break;
    addedCount++;
  }
  if(count>1 && addedCount>0 && roomVisit===visit){
    feedback.value='已连续加入 '+addedCount+' 名模拟玩家';
  }
}

const addedMember=computed(()=>lastAdded.value&&room.value?.members.find(m=>m.id===lastAdded.value?.playerId));
const active=computed(()=>!!room.value?.matchId&&!['FINISHED','CANCELLED'].includes(room.value.board.phase));
const ended=computed(()=>!!room.value&&['FINISHED','CANCELLED'].includes(room.value.board.phase));
const canDelete=computed(()=>(role.value==='host'||role.value==='operator')&&Number.isSafeInteger(room.value?.version));
const deleting=reactive(new Set<string>());
const deleteTarget=ref<{id:string;name:string;code:string;active:boolean;expectedVersion:number;expectedMatchId:string|null}|null>(null);
watch([current,tab,()=>room.value?.id],()=>{deleteTarget.value=null;},{flush:'sync'});

function askDelete(){
  const s=room.value;
  if(!s||!canDelete.value||deleting.has(s.id))return;
  deleteTarget.value={id:s.id,name:s.name||s.venueName,code:s.code,active:active.value,expectedVersion:s.version,expectedMatchId:s.matchId};
}
async function confirmDelete(){
  const target=deleteTarget.value,visit=roomVisit;
  if(!target||current.value!==target.id||room.value?.id!==target.id||!canDelete.value||deleting.has(target.id))return;
  deleting.add(target.id);
  try{
    await api('organizer/workspace/rooms/'+target.id,'DELETE',{expectedMatchId:target.expectedMatchId,expectedVersion:target.expectedVersion});
    if(!signed.value)return;
    const wasViewing=roomVisit===visit;
    await discardRoom(target.id);
    if(wasViewing)feedback.value='已删除「'+target.name+'」';
  }catch(e){
    if(current.value===target.id&&roomVisit===visit){
      deleteTarget.value=null;
      if(e instanceof ApiError&&['MATCH_CHANGED','VERSION_CONFLICT'].includes(e.code)){
        await refresh();
        if(current.value===target.id)feedback.value='房间状态已更新，请重新确认删除。';
      }else{
        await directory();
        if(current.value===target.id)feedback.value=e instanceof ApiError?reason(e):'暂未收到删除结果，请核对房间状态后重试。';
      }
    }
  }finally{deleting.delete(target.id);}
}

const catCount=computed(()=>room.value?room.value.members.filter(m=>m.team==='cat').length:0);
const mouseCount=computed(()=>room.value?room.value.members.filter(m=>m.team==='mouse').length:0);
const capturePct=computed(()=>{
  const b=room.value?.board;if(!b||!b.target)return 0;
  return Math.min(100,Math.round((b.captured/b.target)*100));
});
const readyFreshCount=computed(()=>{
  const s=room.value;if(!s)return 0;
  if(Number.isInteger(s.board.readyFresh))return s.board.readyFresh!;
  return s.members.filter(m=>m.ready&&!m.outside&&!!m.position&&m.quality.at!==null&&serverClock.value-m.quality.at<=30000).length;
});
const hostMustReady=computed(()=>!!room.value?.board.hostMustReady);
const canStartMatch=computed(()=>readyFreshCount.value>=2&&!hostMustReady.value);
const startBtnLabel=computed(()=>{
  const b=room.value?.board;if(!b)return '开始活动';
  if(hostMustReady.value)return '请参战房主先在小程序定位准备';
  if(readyFreshCount.value<2)return '至少 2 人定位就绪可开（'+readyFreshCount.value+'/'+b.capacity+'）';
  if(readyFreshCount.value<b.capacity)return '提前开始（已就绪 '+readyFreshCount.value+'/'+b.capacity+'）';
  return '开始活动';
});
const canScore=computed(()=>active.value&&status.value!=='重连中'&&!!person.value?.team);
const shown=computed(()=>(room.value?.members||[]).filter(p=>p.name.toLowerCase().includes(query.value.toLowerCase())&&(filter.value==='all'||filter.value==='issue'&&(p.quality.level!=='good'||!p.online||p.outside)||filter.value===p.team)));
const filteredRooms=computed(()=>{
  const q=roomQuery.value.replace(/\s+/g,'').toLowerCase();
  return q?rooms.value.filter(r=>(r.code+' '+(r.name||'')+' '+r.venueName+' '+(phases[r.phase]||'')).replace(/\s+/g,'').toLowerCase().includes(q)):rooms.value;
});
const venueShort=computed(()=>room.value?.name||room.value?.venueName.split(' · ').at(-1)||'自定场地');
const clock=computed(()=>{
  const b=room.value?.board;
  if(!b)return '';
  const remaining=Math.max(0,b.remainingMs-(active.value&&b.phase!=='PAUSED'?serverClock.value-room.value!.at:0));
  const s=Math.ceil(remaining/1000);
  return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
});
const seconds=computed(()=>Math.max(0,Math.ceil(((detail.value?.item?.expiresAt||0)-serverClock.value)/1000)));
const qualityLevel=computed(()=>{const q=person.value?.quality;return q?.at&&serverClock.value-q.at>5000?'stale':q?.level||'missing';});
const bars=computed(()=>({good:3,fair:2,poor:1,stale:0,missing:0})[qualityLevel.value]);
const pendingSos=computed(()=>room.value?.members.filter(p=>p.sos)||[]);

function dismiss(){switcherOpen.value=false;pick('');scoreDelta.value=0;}
function selectPlayer(id:string){switcherOpen.value=false;sidebarOpen.value=true;pick(id);scoreDelta.value=0;note.value='';}
function selectTab(next:'controls'|'people'|'events'){
  switcherOpen.value=false;
  pick('');
  scoreDelta.value=0;
  tab.value=next;
  sidebarOpen.value=true;
  if(next==='events')void events();
}
function toggleSwitcher(){
  if(!switcherOpen.value)void directory();
  switcherOpen.value=!switcherOpen.value;
}
function switchRoom(id:string){switcherOpen.value=false;roomQuery.value='';choose(id);}
function find(p:Member){selectPlayer(p.id);if(p.position)map.value?.center(p.position);}
function eventAt(e:Capture){if(e.position){focusEvent.value=e;map.value?.center(e.position);}}
async function copyCode(){
  const c=room.value?.code;if(!c)return;
  try{await navigator.clipboard.writeText(c);feedback.value='已复制房间码 '+c;}
  catch{feedback.value='房间码：'+c;}
}
async function events(){
  const id=current.value,seq=++requestRun;if(!id)return;
  try{const data=await api<typeof rows.value>('organizer/workspace/rooms/'+id+'/events');if(id===current.value&&seq===requestRun)rows.value=data;}
  catch(e){if(id===current.value)feedback.value=reason(e);}
}
const eventName=(e:typeof rows.value[number])=>{
  const pauseReasons:Record<string,string>={host:'主持人暂停活动',referee:'裁判暂停活动',emergency:'成员触发紧急暂停',lost_position:'等待成员恢复定位',outside_venue:'成员离开场地',server_restart:'服务重启，已自动暂停',leave:'成员退出导致暂停'};
  const outcomes:Record<string,string>={cat_win:'猫队获胜',mouse_win:'鼠队获胜',cancelled:'本轮已取消'};
  const resultReasons:Record<string,string>={capture_target:'达到捕鼠目标',all_mice_eliminated:'鼠队全员核验',deadline:'追逐时间结束',host_finish:'提前结束结算',host_cancel:'主持人取消',pause_budget:'暂停超时',no_active_mice:'鼠队离场',no_active_cats:'猫队离场'};
  const roleActs:Record<string,string>={to_cat:'调为猫队',to_mouse:'调为鼠队',revive:'复活回鼠队'};
  const deltaText=(e.delta??0)>0?'+'+(e.delta??0):String(e.delta??0);
  const teamText=e.team==='cat'?'猫队':e.team==='mouse'?'鼠队':'阵营';
  return ({
    EXTEND:(e.minutes??0)<0?'追逐减时 '+Math.abs(e.minutes??0)+' 分钟':'追逐加时 '+e.minutes+' 分钟',
    BECOME_REFEREE:(e.member||'房主')+' 退赛担任裁判',
    BROADCAST:'广播 · '+(e.text||''),
    SOS:(e.member||'成员')+' 发出求助',
    SOS_RESOLVED:(e.member||'成员')+' 的求助已处理',
    CAPTURE:(e.cat||'猫队')+' 抓到 '+(e.mouse||'鼠队')+((e.points??1)>1?'（+'+e.points+' 分）':''),
    JOIN:(e.member||'新成员')+' 补入'+teamText+(e.target!=null&&e.beforeTarget!=null&&e.target!==e.beforeTarget?'（目标 '+e.beforeTarget+' → '+e.target+'）':''),
    JOIN_READY:(e.member||'成员')+' 完成入场定位',
    JOIN_EXPIRED:(e.member||'成员')+' 入场超时',
    LEAVE:(e.member||'成员')+(e.reason==='timeout'?' 失联超时自动移出':' 离场'),
    ROLE_CHANGE:(e.action==='remove'?'裁判将 '+(e.member||'成员')+' 移出本场':'裁判将 '+(e.member||'成员')+' '+(roleActs[e.action||'']||'调整身份'))+(e.note?'（'+e.note+'）':''),
    RULING:(e.member||teamText)+' '+deltaText+' 分'+(e.reason?'（'+e.reason+'）':''),
    RULE_CHANGE:'主持人更新规则'+(e.after?'（目标 '+e.after.target+' · '+e.after.capturePoints+'分/次）':''),
    START:'开始本轮活动'+(e.rule?'（目标 '+e.rule.target+' · '+e.rule.capturePoints+'分/次）':''),
    CHASING:'进入追逐阶段',
    PAUSE:pauseReasons[e.reason||'']||'活动暂停',
    RESUME:'恢复活动',
    RESULT:(outcomes[e.outcome||'']||'本轮结算')+(e.reason?' · '+(resultReasons[e.reason]||e.reason):'')
  } as Record<string,string>)[e.kind]||e.kind;
};

const showTrack=ref(false),confirmFinish=ref(false),confirmCancel=ref(false),confirmFinalTwo=ref(false),confirmPauseHold=ref(false),confirmLogout=ref(false),dismissedSummaryId=ref<string|null>(null);
const pendingJudge=ref<{action:'to_cat'|'to_mouse'|'revive'|'remove';label:string}|null>(null),judgeNote=ref('');
const PRESET_BROADCAST_TEXTS={
  gather:'裁判通知：请全体成员立即返回集合点',
  safety_boundary:'裁判通知：请注意安全与活动边界，切勿越界'
} as const;
watch(selected,()=>{showTrack.value=false;pendingJudge.value=null;judgeNote.value='';});
watch([current,tab,()=>room.value?.matchId],()=>{confirmFinalTwo.value=false;confirmFinish.value=false;confirmCancel.value=false;confirmPauseHold.value=false;confirmLogout.value=false;pendingJudge.value=null;judgeNote.value='';});
const showSummaryModal=computed(()=>!!room.value?.matchId&&room.value.board.phase==='FINISHED'&&dismissedSummaryId.value!==room.value.matchId);
const summaryOutcome=computed(()=>{
  const b=room.value?.board;if(!b)return '';
  if(b.outcome==='cat_win'||b.outcome==='mouse_win')return b.outcome;
  return b.captured>=b.target?'cat_win':'mouse_win';
});
const summaryMembers=computed(()=>[...(room.value?.members||[])].sort((a,b)=>(b.score-a.score)||((a.team==='cat'?0:1)-(b.team==='cat'?0:1))||a.name.localeCompare(b.name)));
function dismissSummary(prepareNext=false){
  dismissedSummaryId.value=room.value?.matchId||null;
  if(prepareNext){pick('');scoreDelta.value=0;tab.value='controls';sidebarOpen.value=true;}
}

watch(()=>room.value?.seq,()=>{if(tab.value==='events')void events();});
watch(current,()=>{requestRun++;busyOp++;rows.value=[];switcherOpen.value=false;note.value='';message.value='';scoreDelta.value=0;busy.value=false;dismissedSummaryId.value=null;});
watch(()=>room.value?.matchId,()=>{scoreDelta.value=0;submittedNote=null;message.value='';});

function clearLogin(){password.value='';code.value='';loginError.value='';feedback.value='';}
function switchLogin(){clearLogin();usePasswordMode.value=!usePasswordMode.value;}
watch(signed,()=>{clearLogin();usePasswordMode.value=false;});

async function landing(demoMode=false){
  if(busy.value)return;
  const withPassword=usingPassword.value&&!demoMode;
  busy.value=true;loginError.value='';feedback.value='';
  try{
    if(demoMode)await enterDemo();
    else if(withPassword){
      const request=loginPassword(password.value);
      password.value='';
      await request;
    }else{await login(code.value.trim().replace(/\s/g,'').toUpperCase());code.value='';}
  }catch(e){loginError.value=withPassword&&e instanceof Error?e.message:reason(e);}
  finally{busy.value=false;}
}

let busyOp=0;
function scoring(n:number){scoreDelta.value=n;note.value='';submittedNote=null;command=crypto.randomUUID();stamp=room.value!.seq;}
async function commitScore(){
  const s=room.value,p=person.value,n=scoreDelta.value;if(!s||!p||!n||busy.value||!note.value.trim())return;
  const key=s.id+'/'+s.matchId+'/'+p.id,op=++busyOp;busy.value=true;
  const stillHere=()=>key===current.value+'/'+room.value?.matchId+'/'+selected.value;
  try{
    const text=submittedNote??note.value.trim();submittedNote=text;
    await api('organizer/workspace/rooms/'+s.id+'/ruling','POST',{matchId:s.matchId,expectedSeq:stamp,commandId:command,team:p.team,playerId:p.id,delta:n,reason:text});
    if(stillHere()){scoreDelta.value=0;feedback.value=p.name+' 的积分已更新';await refresh();void pullDetail();}
  }catch(e){if(stillHere()){feedback.value=reason(e);if(e instanceof ApiError&&e.status<500){submittedNote=null;scoreDelta.value=0;await refresh();}}}
  finally{if(op===busyOp)busy.value=false;}
}
async function action(which:string){
  const s=room.value;if(!s||busy.value)return;const op=++busyOp;busy.value=true;const run=s.id;
  try{
    if(which==='broadcast'||which==='resolve'){
      const p=person.value;await api('organizer/workspace/rooms/'+s.id+'/'+which,'POST',{matchId:s.matchId,commandId:crypto.randomUUID(),...(which==='broadcast'?{text:message.value.trim()}:{playerId:p?.id,requestId:p?.sos?.id})});
    }else{
      const result=await fetch('../rehearsal/action',{method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Request':'1'},body:JSON.stringify({room:s.id,action:which,playerId:selected.value||undefined})});
      const out=await result.json();if(!result.ok)throw new ApiError(result.status,out.error);
    }
    if(current.value===run){feedback.value=which==='broadcast'?'本房广播已发出':which==='resolve'?'求助已处理':which==='quality'?'本机正在模拟 9 秒弱定位':'模拟操作已完成';message.value='';await refresh();void pullDetail();}
  }catch(e){if(current.value===run)feedback.value=reason(e);}finally{if(op===busyOp)busy.value=false;}
}
async function controlAction(endpoint:string,body:Record<string,unknown>,okText:string){
  const s=room.value;if(!s||busy.value)return;
  const op=++busyOp;busy.value=true;const run=s.id;
  try{
    const stamp=['start','pause','resume','cancel'].includes(endpoint)
      ? {matchId:s.matchId,phase:s.board.phase,expectedSeq:s.seq,commandId:crypto.randomUUID()} : {};
    await api('organizer/workspace/rooms/'+s.id+'/'+endpoint,'POST',{...body,...stamp});
    if(current.value===run){feedback.value=okText;await refresh();void pullDetail();}
  }catch(e){if(current.value===run)feedback.value=reason(e);}
  finally{if(op===busyOp)busy.value=false;}
}
function extendTime(minutes:number){
  const s=room.value;if(!s?.matchId)return;
  const label=minutes>0?'追逐已加时 '+minutes+' 分钟':'追逐已缩短 '+Math.abs(minutes)+' 分钟';
  void controlAction('extend',{matchId:s.matchId,minutes,commandId:crypto.randomUUID()},label);
}
function finishNow(){
  const s=room.value;if(!s?.matchId||busy.value)return;
  confirmFinish.value=false;
  void controlAction('finish',{matchId:s.matchId,commandId:crypto.randomUUID()},'本局已提前结束并结算');
}
function fillPresetBroadcast(preset:keyof typeof PRESET_BROADCAST_TEXTS){
  message.value=PRESET_BROADCAST_TEXTS[preset];
  document.getElementById('broadcast')?.focus();
}
function relocateSupply(){
  const s=room.value,dropId=s?.supplyZone?.dropId;
  if(role.value!=='host'||!s?.matchId||!dropId||busy.value)return;
  if(!window.confirm('将此点标为本局无法到达并重新投放？没有其他合格点时，本场停止投放，已领道具保留。'))return;
  void controlAction('supply/relocate',{matchId:s.matchId,dropId,commandId:crypto.randomUUID()},'旧点已撤下，已同步全员地图');
}
function sendFinalTwo(){
  const s=room.value;if(!s?.matchId||busy.value)return;
  confirmFinalTwo.value=false;
  void controlAction('preset-broadcast',{matchId:s.matchId,preset:'last_2min',commandId:crypto.randomUUID()},'已同步剩余时间和全员公告');
}
function sendPauseHoldBroadcast(){
  const s=room.value;if(!s?.matchId||busy.value||s.board.phase==='PAUSED')return;
  confirmPauseHold.value=false;
  void controlAction('preset-broadcast',{matchId:s.matchId,preset:'pause_hold',commandId:crypto.randomUUID()},'活动已暂停并广播原地等待');
}
function askJudge(act:'to_cat'|'to_mouse'|'revive'|'remove',label:string){
  pendingJudge.value={action:act,label};
  judgeNote.value='';
}
function confirmJudge(){
  const s=room.value,p=person.value,pending=pendingJudge.value;if(!s?.matchId||!p||!pending)return;
  const noteText=judgeNote.value.trim();
  pendingJudge.value=null;
  judgeNote.value='';
  const okText=noteText?`已将 ${p.name} 设为${pending.label}（${noteText}）`:`已将 ${p.name} 设为${pending.label}`;
  void controlAction('judge',{matchId:s.matchId,playerId:p.id,action:pending.action,commandId:crypto.randomUUID(),...(noteText?{note:noteText}:{})},okText);
}
async function swapLobbyRole(playerId:string,targetRole:'cat'|'mouse'){
  const s=room.value;if(!s||busy.value||active.value)return;
  const op=++busyOp;busy.value=true;const run=s.id;
  try{
    await api('organizer/workspace/rooms/'+s.id+'/lobby-swap','POST',{playerId,targetRole,expectedVersion:s.version});
    if(current.value===run){feedback.value='已调整为'+(targetRole==='cat'?'猫队':'鼠队');await refresh();}
  }catch(e){if(current.value===run)feedback.value=reason(e);}
  finally{if(op===busyOp)busy.value=false;}
}
const deskLink=computed(()=>'./desk.html?room='+encodeURIComponent(current.value));
let feedbackTimer:ReturnType<typeof setTimeout>;
watch(feedback,v=>{clearTimeout(feedbackTimer);if(v)feedbackTimer=setTimeout(()=>{feedback.value='';},5500);});
</script>
<template>
 <main v-if="!signed" class="landing">
  <section class="entry sdv-card">
   <div class="wordmark"><span class="brand-symbol"><i/><i/></span><span>猫鼠行动 · 中控台</span></div>
   <h1>{{directEntry?'演练主持地图':usingPassword?'运营工作台':'输入房间配对码'}}</h1>
   <p v-if="loading" role="status">{{directEntry?'正在进入演练地图…':'正在连接中控台…'}}</p>
   <template v-else-if="entryError"><p role="alert">{{entryError}}</p><button class="primary" @click="directory">重试连接</button></template>
   <button v-else-if="directEntry" class="primary" @click="directory">进入演练地图</button>
   <template v-else>
    <p>{{usingPassword?'输入运营密码进入多房间管理。':'在小程序准备页点击「工作台配对码」，粘贴到下方即可接入该房间的全场地图。'}}</p>
    <form @submit.prevent="landing()">
     <template v-if="usingPassword"><label for="password">运营密码</label><input id="password" v-model="password" type="password" autocomplete="current-password" required></template>
     <template v-else><label for="pair">12 位配对码</label><input id="pair" v-model="code" required maxlength="14" autocomplete="off" placeholder="XXXX XXXX XXXX"></template>
     <button class="primary" :disabled="busy">{{busy?'正在连接…':'进入房间中控台'}}</button>
    </form>
    <button v-if="passwordEntry" class="demo-link muted-link" :disabled="busy" @click="switchLogin">{{usingPassword?'改用房间配对码':'使用运营密码登录'}}</button>
    <button v-if="demo" class="demo-link" :disabled="busy" @click="landing(true)">进入本机演练地图</button>
    <p v-if="loginError" role="alert" class="err-msg">{{loginError}}</p><p v-else-if="feedback" role="status">{{feedback}}</p>
   </template>
  </section>
 </main>

 <RoomDirectory v-else-if="!current" :rooms="rooms" :feedback="feedback" @choose="choose" @refresh="directory" @logout="logout"/>
 <main v-else class="workspace" @keydown.esc="dismiss">
  <header class="console-header">
   <div class="header-left">
    <div class="brand-compact"><span class="brand-symbol"><i/><i/></span><b>猫鼠行动</b></div>
    <button v-if="room" class="code-pill" title="点击复制房间码" @click="copyCode">
     <span><span class="hide-narrow">房 </span>{{room.code}}</span>
     <svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="9" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3 11V3.5A1.5 1.5 0 0 1 4.5 2H11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
    </button>
    <span v-if="room" class="venue-label">{{venueShort}}</span>
    <button v-if="rooms.length>1" class="switch-btn" :aria-expanded="switcherOpen" @click="toggleSwitcher">
     <span>切换 ({{rooms.length}})</span>
     <svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>
    <button v-if="!demo" type="button" class="header-btn repair-btn" title="退出当前会话，使用新配对码登录" @click="confirmLogout=true">重新配对</button>
   </div>

   <div v-if="room" class="header-board">
    <span class="phase-tag" :class="{ended:ended,active:active}">{{phases[room.board.phase]}}</span>
    <strong class="header-clock">{{clock}}</strong>
    <div class="capture-meter" :title="'已抓 '+room.board.captured+' / 目标 '+room.board.target">
     <span class="meter-text">已抓 <b>{{room.board.captured}}</b>/{{room.board.target}}</span>
     <div class="meter-track"><i :style="{width:capturePct+'%'}"/></div>
    </div>
    <span class="team-pill cat-pill"><img class="pill-ico" :src="hudCat" alt="猫队"/>{{catCount}}</span>
    <span class="team-pill mouse-pill"><img class="pill-ico" :src="hudMouse" alt="鼠队"/>{{mouseCount}}</span>
   </div>

   <div class="header-right">
    <div v-if="room" class="live-chip" :class="{waiting:status!=='实时'}"><i/>{{status}}</div>
    <button v-if="room" class="header-btn" @click="sidebarOpen=!sidebarOpen">
     <svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 2.5v11" stroke="currentColor" stroke-width="1.5"/></svg>
     <span>{{sidebarOpen?'收起':'中控'}}</span>
    </button>
    <button class="header-btn list-btn" @click="roomList">
     <svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2.5H3.5A1.5 1.5 0 0 0 2 4v8a1.5 1.5 0 0 0 1.5 1.5H6M10.5 11.5L14 8l-3.5-3.5M14 8H6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
     <span><span class="hide-narrow">房间</span>列表</span>
    </button>
   </div>
  </header>

  <section class="console-body">
   <div class="map-pane">
    <FieldMap v-if="room" ref="map" :room="room" :selected="selected" :detail="detail" :focus-event="focusEvent" :show-track="showTrack" @pick="selectPlayer" @clear="dismiss"/>
    <div v-else class="map-empty">
     <div class="empty-card sdv-card">
      <p>{{status==='重连中'?'房间暂时无法连接':'正在加载房间地图…'}}</p>
      <button class="primary" @click="roomList">返回房间列表</button>
     </div>
    </div>

    <div v-if="demo&&room?.board.phase==='LOBBY'&&!selected&&!sidebarOpen" class="lobby-actions sdv-card">
     <span>{{room.board.ready}} / {{room.board.capacity}} 人已准备</span>
     <button type="button" class="add-player" :disabled="addingIn.has(current)" @click="$event.detail < 2 && addPlayers(1)">{{addingIn.has(current)?'添加中…':retryAdd?'重试添加模拟玩家':'添加模拟玩家'}}</button>
    </div>
    <div v-if="ended && room" class="ended-banner" role="status">
     <span>{{room.board.phase==='CANCELLED'?'本场活动已取消':'本场活动已结束'}} · 房间 {{room.code}}</span>
     <button class="primary" @click="roomList">返回房间列表</button>
    </div>

    <button v-if="pendingSos.length&&!person" class="sos-alert" @click="find(pendingSos[0])">SOS · {{pendingSos[0].name}} 请求帮助</button>
    <div v-if="room" class="legend"><strong>全场视野</strong><span><i class="cat"/>猫队</span><span><i class="mouse"/>鼠队</span><span><i class="lobby"/>离线</span></div>
    <div v-if="room" class="map-nav">
     <button aria-label="查看整个场地" title="查看整个场地" @click="map?.fit()">
      <svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="4.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
     </button>
     <button aria-label="放大地图" title="放大" @click="map?.zoom(1.5)">
      <svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
     </button>
     <button aria-label="缩小地图" title="缩小" @click="map?.zoom(1/1.5)">
      <svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
     </button>
    </div>

    <section v-if="rooms.length>1 && switcherOpen" class="float room-menu sdv-card">
     <div class="panel-title">
      <h2>切换房间 <em>{{rooms.length}}</em></h2>
      <button class="sdv-btn sdv-btn-plain sdv-btn-sm close" aria-label="关闭" @click="switcherOpen=false">
       <svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
      </button>
     </div>
     <input v-model="roomQuery" class="room-search" aria-label="搜索房间码或场地" placeholder="输入房间码或场地名搜索" @keydown.enter.prevent="filteredRooms.length && switchRoom(filteredRooms[0].id)">
     <div class="scroll-list room-list">
      <button v-for="r in filteredRooms" :key="r.id" class="room-row" :class="{on:r.id===current}" @click="switchRoom(r.id)"><span><b>{{r.name||r.venueName}}</b><small>{{r.venueName}} · {{r.code}} · {{r.joined}} 人 · {{phases[r.phase]}}</small></span><strong>{{r.id===current?'当前':''}}</strong></button>
      <p v-if="!filteredRooms.length" class="room-empty">没有匹配的房间</p>
     </div>
     <div class="room-menu-foot"><button class="link-button" @click="directory">刷新列表</button></div>
    </section>
   </div>

   <aside v-if="room && sidebarOpen" class="side-console" aria-label="房间中控台">
    <div v-if="person" class="inspector-pane">
     <div class="inspector-top">
      <button class="sdv-btn sdv-btn-plain sdv-btn-sm back-btn" @click="dismiss">← 返回中控</button>
      <button class="sdv-btn sdv-btn-plain sdv-btn-sm close" aria-label="关闭玩家详情" @click="dismiss">
       <svg class="ico" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
      </button>
     </div>
     <div class="person-title">
      <span class="small-team" :class="person.team||'lobby'"><img v-if="person.team==='cat'||person.team==='mouse'" class="inspector-avatar" :src="person.team==='cat'?hudCat:hudMouse" alt="" /><i v-else class="lobby-dot"/></span>
      <div class="person-title-copy"><h2>{{person.name}} <span v-if="person.simulated" class="sim-tag">测试模拟</span></h2><small>{{team(person)}} · {{memberState(person)}}</small></div>
      <button v-if="room.matchId" type="button" class="sdv-btn sdv-btn-sm track-toggle-btn" :class="showTrack?'sdv-btn-green':'sdv-btn-plain'" @click="showTrack=!showTrack">{{showTrack?'隐藏轨迹':'显示轨迹'}}</button>
     </div>
     <div class="metrics">
      <div><small>本场步数</small><strong>{{detail?.steps?detail.steps.count.toLocaleString():'待同步'}}</strong><small v-if="detail?.steps">{{detail.steps.source==='simulation'?'模拟计步':'微信运动'}} · {{time(detail.steps.at)}}</small></div>
      <div><small>积分</small><div class="points-line"><strong data-testid="player-score">{{person.score}}</strong><button class="sdv-btn sdv-btn-plain sdv-btn-sm" aria-label="减一分" :disabled="!canScore" @click="scoring(-1)">−1</button><button class="sdv-btn sdv-btn-plain sdv-btn-sm" aria-label="加一分" :disabled="!canScore" @click="scoring(1)">+1</button></div></div>
     </div>
     <form v-if="scoreDelta" class="adjust" @submit.prevent="commitScore">
      <label for="why">{{person.name}} {{scoreDelta>0?'加 1 分':'减 1 分'}}的原因</label>
      <input id="why" v-model="note" maxlength="120" required placeholder="填写裁判记录">
      <div class="judge-confirm-actions">
       <button type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm" :disabled="busy" @click="scoreDelta=0;note=''">取消</button>
       <button class="primary" :disabled="busy||!note.trim()">确认记分</button>
      </div>
     </form>
     <div class="quality" :class="qualityLevel">
      <div><span class="signal-bars" aria-hidden="true"><i v-for="i in 3" :key="i" :class="{lit:i<=bars}"/></span><b>定位 · {{qualityNames[qualityLevel]}}</b><strong>{{person.quality.accuracy!==null?'±'+Math.round(person.quality.accuracy)+' 米':'—'}}</strong></div>
      <small>最近上报 {{age(serverClock,person.quality.at)}}<template v-if="person.quality.accepted===false"> · 已过滤</template></small>
      <small v-if="person.position&&(person.quality.accepted===false||qualityLevel==='stale')">最后有效 {{time(person.position.sampledAt)}}</small>
     </div>
     <div v-if="detail?.itemVisible" class="item-line" :class="{using:seconds>0}"><span>道具</span><b>{{seconds>0?(detail?.item?.kind==='quiet'?'静步靴':'隐身斗篷'):'未使用'}}</b><small v-if="seconds>0">剩余 {{seconds}}s</small></div>
     <section class="capture-list">
      <h3>抓捕记录 <span>{{detail?.captures.length||0}}</span></h3>
      <button v-for="e in detail?.captures" :key="e.seq" :disabled="!e.position" @click="eventAt(e)"><time>{{time(e.at)}}</time><b>{{e.caught?'被 '+e.otherName+' 抓到':'抓到 '+e.otherName}}</b><span>{{e.position?'定位':''}}</span></button>
      <small v-if="!detail?.captures.length">{{room.matchId?'本场暂无抓捕记录':'开局后记录'}}</small>
     </section>
     <section v-if="active" class="ctrl-section judge-box">
      <div class="section-head"><h3>手动判定</h3><span>实时变更身份或复活</span></div>
      <div class="judge-row">
       <button type="button" class="sdv-btn sdv-btn-amber" :disabled="busy||(person.team==='cat'&&person.status==='active')" @click="askJudge('to_cat','猫队')">变成猫</button>
       <button type="button" class="sdv-btn sdv-btn-green" :disabled="busy||(person.team==='mouse'&&person.status==='active')" @click="askJudge('to_mouse','鼠队')">变成鼠</button>
       <button type="button" class="sdv-btn sdv-btn-plain" :disabled="busy||person.status!=='captured'" @click="askJudge('revive','复活')">撤销 / 复活</button>
       <button type="button" class="sdv-btn sdv-btn-red" :disabled="busy||person.status==='left'||person.status==='captured'" @click="askJudge('remove','移出本场')">移出本场</button>
      </div>
      <div v-if="pendingJudge" class="judge-confirm-box">
       <b>确认将 {{person.name}} 设为「{{pendingJudge.label}}」？</b>
       <input v-model="judgeNote" maxlength="60" placeholder="可选：填写判定备注">
       <div class="judge-confirm-actions">
        <button type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm" :disabled="busy" @click="pendingJudge=null">取消</button>
        <button type="button" class="sdv-btn sdv-btn-green sdv-btn-sm" :disabled="busy" @click="confirmJudge">确认执行</button>
       </div>
      </div>
     </section>
     <section v-else-if="role==='host'" class="ctrl-section judge-box">
      <div class="section-head"><h3>开局阵营设置</h3><span>调整为猫队或鼠队</span></div>
      <div class="pregame-swap-row">
       <button type="button" class="sdv-btn sdv-btn-amber" :disabled="busy||person.team==='cat'" @click="swapLobbyRole(person.id,'cat')">设为猫队</button>
       <button type="button" class="sdv-btn sdv-btn-green" :disabled="busy||person.team==='mouse'" @click="swapLobbyRole(person.id,'mouse')">设为鼠队</button>
      </div>
     </section>
     <button v-if="demo&&active" class="test-quality" :disabled="busy" @click="action('quality')">演练弱定位</button>
     <button v-if="person.sos" class="sos-action" @click="action('resolve')">确认已处理求助</button>
    </div>

    <template v-else>
     <nav class="side-tabs" aria-label="中控功能切换">
      <button :class="{on:tab==='controls'}" @click="selectTab('controls')">控场</button>
      <button :class="{on:tab==='people'}" @click="selectTab('people')">成员 ({{room.members.length}})</button>
      <button :class="{on:tab==='events'}" @click="selectTab('events')">动态</button>
     </nav>

     <div v-if="tab==='controls'" class="side-scroll">
      <section class="ctrl-section">
       <div class="section-head"><h3>赛程与时间控制</h3><span>{{phases[room.board.phase]}}</span></div>
       <div v-if="['LOBBY','FINISHED','CANCELLED'].includes(room.board.phase)" class="flow-btn-row">
        <button type="button" class="sdv-btn sdv-btn-green full-btn" :disabled="busy||!canStartMatch" @click="controlAction('start',{},'已开始本轮活动')">{{startBtnLabel}}</button>
       </div>
       <template v-else-if="['HIDING','CHASING'].includes(room.board.phase)">
        <div v-if="room.board.phase==='CHASING'" class="extend-grid">
         <button type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm" :disabled="busy" @click="extendTime(-5)">-5分钟</button>
         <button type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm" :disabled="busy" @click="extendTime(-2)">-2分钟</button>
         <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="busy" @click="extendTime(2)">+2分钟</button>
         <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="busy" @click="extendTime(5)">+5分钟</button>
         <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="busy" @click="extendTime(10)">+10分钟</button>
        </div>
        <div class="sim-btn-row">
         <button type="button" class="sdv-btn sdv-btn-amber" :disabled="busy" @click="controlAction('pause',{reason:'referee'},'活动已暂停')">暂停活动</button>
         <button type="button" class="sdv-btn sdv-btn-red" :disabled="busy" @click="confirmFinish=!confirmFinish">{{confirmFinish?'取消结算':'立即结束结算'}}</button>
        </div>
        <div v-if="confirmFinish" class="finish-confirm-box">
         <span>按当前抓捕数 ({{room.board.captured}}/{{room.board.target}}) 立即结算？</span>
         <button type="button" class="sdv-btn sdv-btn-red sdv-btn-sm" :disabled="busy" @click="finishNow">确认结束并结算</button>
        </div>
       </template>
       <div v-else-if="room.board.phase==='PAUSED'" class="paused-ctrl-box">
        <div v-if="room.resumePhase==='CHASING'" class="extend-grid">
         <button type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm" :disabled="busy" @click="extendTime(-5)">-5分钟</button>
         <button type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm" :disabled="busy" @click="extendTime(-2)">-2分钟</button>
         <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="busy" @click="extendTime(2)">+2分钟</button>
         <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="busy" @click="extendTime(5)">+5分钟</button>
         <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="busy" @click="extendTime(10)">+10分钟</button>
        </div>
        <div class="sim-btn-row">
         <button type="button" class="sdv-btn sdv-btn-green" :disabled="busy" @click="controlAction('resume',{},'活动已恢复')">恢复活动</button>
         <button type="button" class="sdv-btn sdv-btn-red" :disabled="busy" @click="confirmCancel=!confirmCancel;confirmFinish=false">{{confirmCancel?'先不取消':'取消本场'}}</button>
        </div>
        <div v-if="confirmCancel" class="finish-confirm-box">
         <span>确认取消本场活动？取消后将不计入胜负。</span>
         <button type="button" class="sdv-btn sdv-btn-red sdv-btn-sm" :disabled="busy" @click="confirmCancel=false;controlAction('cancel',{},'已取消本场活动')">确认取消</button>
        </div>
        <button v-if="room.resumePhase==='CHASING'" type="button" class="sdv-btn sdv-btn-amber full-btn" :disabled="busy" @click="confirmFinish=!confirmFinish;confirmCancel=false">{{confirmFinish?'取消提前结算':'立即结束并结算'}}</button>
        <div v-if="confirmFinish" class="finish-confirm-box">
         <span>按当前抓捕数 ({{room.board.captured}}/{{room.board.target}}) 立即结算？</span>
         <button type="button" class="sdv-btn sdv-btn-red sdv-btn-sm" :disabled="busy" @click="finishNow">确认结束并结算</button>
        </div>
       </div>
      </section>

      <section v-if="demo && room.board.phase==='LOBBY'" class="ctrl-section">
       <div class="section-head"><h3>测试模拟玩家</h3><span>自动就绪并在场内走动</span></div>
       <div class="sim-btn-row">
        <button type="button" class="add-player" :disabled="addingIn.has(current)" @click="$event.detail < 2 && addPlayers(1)">{{addingIn.has(current)?'添加中…':retryAdd?'重试添加':'+1 模拟玩家'}}</button>
        <button type="button" class="add-player" :disabled="addingIn.has(current)" @click="$event.detail < 2 && addPlayers(3)">+3 模拟玩家</button>
       </div>
       <button v-if="addedMember" type="button" class="link-button compact-link" @click="find(addedMember)">定位刚加入的 {{addedMember.name}} →</button>
      </section>

      <section class="ctrl-section">
       <div class="section-head"><h3>全房广播</h3><span>预设暂停直发，其余填入确认</span></div>
       <div class="preset-chips">
        <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="!active||busy" @click="fillPresetBroadcast('gather')">回集合点</button>
        <button type="button" class="sdv-btn sdv-btn-red sdv-btn-sm" :disabled="!active||busy||room.board.phase==='PAUSED'" @click="confirmPauseHold=!confirmPauseHold">暂停等待</button>
        <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="busy || !(room.board.phase==='CHASING' || (room.board.phase==='PAUSED' && room.resumePhase==='CHASING'))" @click="confirmFinalTwo=!confirmFinalTwo">进入最后2分钟</button>
        <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="!active||busy" @click="fillPresetBroadcast('safety_boundary')">安全边界</button>
       </div>
       <button v-if="role==='host' && room.supplyZone?.dropId" type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="busy" @click="relocateSupply">补给点无法到达 · 重新投放</button>
       <div v-if="confirmFinalTwo" class="finish-confirm-box">
         <p>全员倒计时将缩短到 2 分钟。剩余不足 2 分钟时，沿用当前剩余时间。</p>
         <button type="button" class="sdv-btn sdv-btn-amber sdv-btn-sm" :disabled="busy" @click="sendFinalTwo">确认并广播</button>
         <button type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm" @click="confirmFinalTwo=false">取消</button>
       </div>
       <div v-if="confirmPauseHold" class="finish-confirm-box">
        <span>确认立即暂停活动并广播「暂停原地等待」？</span>
        <div class="confirm-pair">
         <button type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm" :disabled="busy" @click="confirmPauseHold=false">取消</button>
         <button type="button" class="sdv-btn sdv-btn-red sdv-btn-sm" :disabled="busy" @click="sendPauseHoldBroadcast">确认暂停</button>
        </div>
       </div>
       <form class="broadcast-form" @submit.prevent="action('broadcast')">
        <textarea id="broadcast" v-model="message" maxlength="120" required placeholder="输入集合地点或全员提醒"/>
        <button class="primary" :disabled="!active||busy||!message.trim()">{{active?'发送全员广播':'开局后可发送广播'}}</button>
       </form>
      </section>

      <section v-if="demo" class="ctrl-section demo-tools">
       <div class="section-head"><h3>本机演练</h3></div>
       <div class="demo-btn-row">
        <button :disabled="busy||room.board.phase!=='CHASING'" @click="action('capture')">模拟扫码抓捕</button>
        <button :disabled="busy||room.board.phase!=='CHASING'" @click="action('item')">模拟使用道具</button>
        <button v-if="!active" :disabled="busy" @click="action('restart')">开始新一轮</button>
       </div>
      </section>

      <section class="ctrl-section room-ops">
       <a v-if="role==='host'" class="primary block" :href="deskLink">主持投屏与战报复盘</a>
       <button class="secondary-block" @click="roomList">返回房间列表</button>
       <button v-if="!demo" type="button" class="link-button compact-link mobile-repair-link" @click="confirmLogout=true">退出并重新配对</button>
       <div v-if="canDelete" class="remove-room">
        <template v-if="deleteTarget">
         <h4>删除「{{deleteTarget.name}}」？</h4>
         <p>房间号 {{deleteTarget.code}}。{{deleteTarget.active?'当前活动将立即结束。':''}}删除后无法恢复，历史报告会保留。</p>
         <div class="remove-actions"><button :disabled="deleting.has(current)" @click="deleteTarget=null">取消</button><button class="confirm-remove" :disabled="deleting.has(current)" @click="confirmDelete">{{deleting.has(current)?'删除中…':'确认删除'}}</button></div>
        </template>
        <template v-else><button class="remove-link" :disabled="deleting.has(current)" @click="askDelete">{{deleting.has(current)?'正在删除…':'删除当前房间'}}</button></template>
       </div>
      </section>
     </div>

     <div v-else-if="tab==='people'" class="side-scroll people-pane">
      <input v-model="query" class="search-input" aria-label="搜索玩家" placeholder="搜索玩家昵称">
      <div class="filter">
       <button v-for="[k,n] in [['all','全部'],['cat','猫队'],['mouse','鼠队'],['issue','异常']]" :key="k" :class="{on:filter===k}" @click="filter=k">{{n}}</button>
      </div>
      <div class="people-list">
       <div v-for="m in shown" :key="m.id" class="person-row" role="button" tabindex="0" @click="find(m)" @keydown.enter="find(m)">
        <i :class="m.team||'lobby'"/>
        <b>{{m.name}}</b>
        <span v-if="m.simulated" class="sim-tag">测试模拟</span>
        <small>{{team(m)}} · {{memberState(m)}} · {{qualityNames[m.quality.level]}}</small>
        <button v-if="!active && role==='host'" type="button" class="sdv-btn sdv-btn-sm row-swap-btn" :class="m.team==='cat'?'sdv-btn-green':'sdv-btn-amber'" :disabled="busy" @click.stop="swapLobbyRole(m.id, m.team==='cat'?'mouse':'cat')">{{m.team==='cat'?'改鼠':'改猫'}}</button>
       </div>
       <p v-if="!shown.length" class="room-empty">没有匹配的玩家</p>
      </div>
     </div>

     <div v-else class="side-scroll">
      <div class="events-list">
       <div v-for="e in rows" :key="e.seq" class="event-row"><time>{{time(e.at)}}</time><b>{{eventName(e)}}</b></div>
       <p v-if="!rows.length" class="room-empty">暂无事件记录</p>
      </div>
     </div>
    </template>
   </aside>
  </section>

  <div v-if="showSummaryModal && room" class="summary-modal-mask" role="dialog" aria-modal="true" aria-label="本局战报总结">
   <div class="summary-modal sdv-card">
    <div class="summary-modal-head">
     <div>
      <small>房间 {{room.code}} · 本局已结束</small>
      <h2>{{summaryOutcome==='cat_win'?'猫队达成目标获胜！':'鼠队坚持到最后获胜！'}}</h2>
     </div>
     <button type="button" class="sdv-btn sdv-btn-plain sdv-btn-sm close" aria-label="关闭" @click="dismissSummary(false)">×</button>
    </div>
    <div class="summary-kpis">
     <div><small>抓捕进度</small><strong>{{room.board.captured}} / {{room.board.target}}</strong></div>
     <div><small>猫队总分</small><strong>{{room.board.score.cat}}</strong></div>
     <div><small>鼠队总分</small><strong>{{room.board.score.mouse}}</strong></div>
    </div>
    <div class="summary-roster">
     <div v-for="m in summaryMembers" :key="m.id" class="summary-member-row">
      <span class="summary-team-badge" :class="m.team||'lobby'">{{team(m)}}</span>
      <b>{{m.name}}</b>
      <small>{{m.status==='left'?'已离场':m.status==='captured'?'已被抓':m.team==='cat'?(summaryOutcome==='cat_win'?'猫队获胜':'猫队完赛'):(summaryOutcome==='cat_win'?'未被抓（猫队达标）':'成功脱险')}}</small>
      <strong>{{m.score}} 分</strong>
     </div>
    </div>
    <div class="summary-modal-actions">
     <a v-if="role==='host'" class="sdv-btn sdv-btn-plain" :href="deskLink">查看详细复盘</a>
     <button type="button" class="sdv-btn sdv-btn-green" @click="dismissSummary(true)">准备下一轮</button>
    </div>
   </div>
  </div>

  <div v-if="confirmLogout" class="summary-modal-mask" role="dialog" aria-modal="true" aria-label="确认重新配对">
   <div class="confirm-modal sdv-card">
    <h2>退出当前会话并重新配对？</h2>
    <p>退出后将清除本机登录状态，需重新输入配对码或运营密码才能返回中控台。</p>
    <div class="summary-modal-actions">
     <button type="button" class="sdv-btn sdv-btn-plain" @click="confirmLogout=false">取消</button>
     <button type="button" class="sdv-btn sdv-btn-red" @click="confirmLogout=false;logout()">确认退出</button>
    </div>
   </div>
  </div>

  <div v-if="feedback" class="toast" role="status">{{feedback}}</div>
 </main>
</template>
