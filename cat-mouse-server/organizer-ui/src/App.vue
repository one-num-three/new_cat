<script setup lang="ts">
import {computed,reactive,ref,watch} from 'vue';
import FieldMap from './FieldMap.vue';
import {useDesk,reason} from './useDesk';
import {api,ApiError,phases,qualityNames,age,memberState,team,time,type Capture,type Member} from './types';
const {rooms,room,current,role,signed,selected,person,detail,focusEvent,feedback,status,demo,directEntry,passwordEntry,entryError,serverClock,loading,pick,choose,login,loginPassword,enterDemo,logout,refresh,pullDetail,directory,discardRoom}=useDesk();
const map=ref<InstanceType<typeof FieldMap>>(),panel=ref(''),query=ref(''),filter=ref('all'),code=ref(''),note=ref(''),message=ref(''),busy=ref(false),scoreDelta=ref(0);
const password=ref(''),usingPair=ref(false),loginError=ref('');
const usingPassword=computed(()=>passwordEntry.value&&!directEntry.value&&!usingPair.value);
const rows=ref<{seq:number;at:number;kind:string;text?:string;minutes?:number;member?:string;cat?:string;mouse?:string;reason?:string;delta?:number}[]>([]);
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
async function addPlayer(){
  const id=current.value,visit=roomVisit;
  if(!id || room.value?.id!==id || addingIn.has(id))return;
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
  }catch(e){
    const uncertain=!(e instanceof ApiError)||e.status>=500;
    if(!uncertain)saveCommand(id,null);
    if(current.value===id){
      retryAdd.value=uncertain;
      if(roomVisit===visit)feedback.value=uncertain?'暂未收到添加结果，可点击重试核对本次操作。':reason(e);
    }
  }finally{addingIn.delete(id);}
}
const addedMember=computed(()=>lastAdded.value&&room.value?.members.find(m=>m.id===lastAdded.value?.playerId));
const active=computed(()=>!!room.value?.matchId&&!['FINISHED','CANCELLED'].includes(room.value.board.phase));
const canDelete=computed(()=>(role.value==='host'||role.value==='operator')&&Number.isSafeInteger(room.value?.version));
const deleting=reactive(new Set<string>());
const deleteTarget=ref<{id:string;name:string;code:string;active:boolean;expectedVersion:number;expectedMatchId:string|null}|null>(null);
watch([current,panel,()=>room.value?.id],()=>{deleteTarget.value=null;},{flush:'sync'});
function askDelete(){
 const s=room.value;
 if(!s||!canDelete.value||deleting.has(s.id))return;
 deleteTarget.value={id:s.id,name:s.name||s.venueName,code:s.code,active:active.value,expectedVersion:s.version,expectedMatchId:s.matchId};
}
async function confirmDelete(){
 const target=deleteTarget.value,visit=roomVisit;
 if(!target||panel.value!=='controls'||current.value!==target.id||room.value?.id!==target.id||!canDelete.value||deleting.has(target.id))return;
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
const canScore=computed(()=>active.value&&status.value!=='重连中'&&!!person.value?.team);
const shown=computed(()=>(room.value?.members||[]).filter(p=>p.name.toLowerCase().includes(query.value.toLowerCase())&&(filter.value==='all'||filter.value==='issue'&&(p.quality.level!=='good'||!p.online||p.outside)||filter.value===p.team)));
const venueShort=computed(()=>room.value?.name||room.value?.venueName.split(' · ').at(-1)||'选择房间');
const clock=computed(()=>{const b=room.value?.board;if(!b)return '';const remaining=Math.max(0,b.remainingMs-(active.value&&b.phase!=='PAUSED'?serverClock.value-room.value!.at:0)),s=Math.ceil(remaining/1000);return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');});
const seconds=computed(()=>Math.max(0,Math.ceil(((detail.value?.item?.expiresAt||0)-serverClock.value)/1000)));
const qualityLevel=computed(()=>{const q=person.value?.quality;return q?.at&&serverClock.value-q.at>5000?'stale':q?.level||'missing';});
const bars=computed(()=>({good:3,fair:2,poor:1,stale:0,missing:0})[qualityLevel.value]);
const pendingSos=computed(()=>room.value?.members.filter(p=>p.sos)||[]);
function dismiss(){panel.value='';pick('');scoreDelta.value=0;}
function selectPlayer(id:string){panel.value='';pick(id);scoreDelta.value=0;note.value='';}
function open(which:string){if(which==='rooms')void directory();panel.value=panel.value===which?'':which;pick('');scoreDelta.value=0;if(which==='events')void events();}
function switchRoom(id:string){dismiss();choose(id);}
function find(p:Member){selectPlayer(p.id);if(p.position)map.value?.center(p.position);}
function eventAt(e:Capture){if(e.position){focusEvent.value=e;map.value?.center(e.position);}}
async function events(){const id=current.value,seq=++requestRun;if(!id)return;
 try{const data=await api<typeof rows.value>('organizer/workspace/rooms/'+id+'/events');if(id===current.value&&seq===requestRun)rows.value=data;}catch(e){if(id===current.value)feedback.value=reason(e);}}
const eventName=(e:typeof rows.value[number])=>({EXTEND:'追逐加时 '+e.minutes+' 分钟',BECOME_REFEREE:e.member+' 退赛担任裁判',BROADCAST:'广播 · '+e.text,SOS:e.member+' 发出求助',SOS_RESOLVED:e.member+' 的求助已处理',CAPTURE:e.cat+' 抓到 '+e.mouse,ROLE_CHANGE:'裁判调整 '+e.member+' 的身份',RULING:(e.member||'阵营')+' 调整 '+(e.delta??0)+' 分',RULE_CHANGE:'主持人更新规则',START:'开始本轮活动',CHASING:'进入追逐阶段',PAUSE:'活动暂停',RESUME:'继续活动',RESULT:'本轮结算'} as Record<string,string>)[e.kind]||e.kind;
watch(()=>room.value?.seq,()=>{if(panel.value==='events')void events();});
watch(current,()=>{requestRun++;rows.value=[];panel.value='';note.value='';message.value='';scoreDelta.value=0;busy.value=false;});
watch(()=>room.value?.matchId,()=>{scoreDelta.value=0;submittedNote=null;message.value='';});
function clearLogin(){password.value='';code.value='';loginError.value='';feedback.value='';}
function switchLogin(){clearLogin();usingPair.value=!usingPair.value;}
watch(signed,()=>{clearLogin();usingPair.value=false;});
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
function scoring(n:number){scoreDelta.value=n;note.value='';submittedNote=null;command=crypto.randomUUID();stamp=room.value!.seq;}
async function commitScore(){
 const s=room.value,p=person.value,n=scoreDelta.value;if(!s||!p||!n||busy.value||!note.value.trim())return;
 const key=s.id+'/'+s.matchId+'/'+p.id;busy.value=true;
 const stillHere=()=>key===current.value+'/'+room.value?.matchId+'/'+selected.value;
 try{
   const text=submittedNote??note.value.trim();submittedNote=text;
   await api('organizer/workspace/rooms/'+s.id+'/ruling','POST',{matchId:s.matchId,expectedSeq:stamp,commandId:command,team:p.team,playerId:p.id,delta:n,reason:text});
   if(stillHere()){scoreDelta.value=0;feedback.value=p.name+' 的积分已更新';await refresh();void pullDetail();}
 }catch(e){if(stillHere()){feedback.value=reason(e);if(e instanceof ApiError&&e.status<500){submittedNote=null;scoreDelta.value=0;await refresh();}}}
 finally{busy.value=false;}
}
async function action(which:string){
 const s=room.value;if(!s||busy.value)return;busy.value=true;const run=s.id;
 try{
   if(which==='broadcast'||which==='resolve'){
     const p=person.value;await api('organizer/workspace/rooms/'+s.id+'/'+which,'POST',{matchId:s.matchId,commandId:crypto.randomUUID(),...(which==='broadcast'?{text:message.value.trim()}:{playerId:p?.id,requestId:p?.sos?.id})});
   }else{
     const result=await fetch('../rehearsal/action',{method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Request':'1'},body:JSON.stringify({room:s.id,action:which,playerId:selected.value||undefined})});
     const out=await result.json();if(!result.ok)throw new ApiError(result.status,out.error);
   }
   if(current.value===run){feedback.value=which==='broadcast'?'本房广播已发出':which==='resolve'?'求助已处理':which==='quality'?'本机正在模拟 9 秒弱定位':'模拟操作已完成';message.value='';await refresh();void pullDetail();}
 }catch(e){if(current.value===run)feedback.value=reason(e);}finally{busy.value=false;}
}
const deskLink=computed(()=>'./desk.html?room='+encodeURIComponent(current.value));
let feedbackTimer:ReturnType<typeof setTimeout>;
watch(feedback,v=>{clearTimeout(feedbackTimer);if(v)feedbackTimer=setTimeout(()=>{feedback.value='';},5500);});
</script>
<template>
 <main v-if="!signed" class="landing"><section class="entry"><div class="wordmark"><span class="brand-dot">猫</span>猫鼠行动</div><h1>{{directEntry?'演练主持地图':usingPassword?'活动运营工作台':'现场主持台'}}</h1>
  <p v-if="loading" role="status">{{directEntry?'正在进入演练地图…':'正在连接工作台…'}}</p>
  <template v-else-if="entryError"><p role="alert">{{entryError}}</p><button class="primary" @click="directory">重试连接</button></template>
  <button v-else-if="directEntry" class="primary" @click="directory">进入演练地图</button>
  <template v-else><p>{{usingPassword?'输入运营密码，可查看和管理全部活动房间。':'输入小程序里的工作台配对码，进入你的房间地图。'}}</p>
   <form @submit.prevent="landing()">
    <template v-if="usingPassword"><label for="password">运营密码</label><input id="password" v-model="password" type="password" autocomplete="current-password" required></template>
    <template v-else><label for="pair">一次性配对码</label><input id="pair" v-model="code" required maxlength="14" autocomplete="off" placeholder="XXXX XXXX XXXX"></template>
    <button class="primary" :disabled="busy">{{busy?'正在登录…':'进入工作台'}}</button>
   </form>
   <button v-if="passwordEntry" class="demo-link" :disabled="busy" @click="switchLogin">{{usingPassword?'使用配对码':'使用运营密码'}}</button>
   <button v-if="demo" class="demo-link" :disabled="busy" @click="landing(true)">进入本机演练地图 ↗</button>
   <p v-if="loginError" role="alert">{{loginError}}</p><p v-else-if="feedback" role="status">{{feedback}}</p>
  </template></section></main>
 <main v-else class="workspace" @keydown.esc="dismiss">
  <FieldMap v-if="room" ref="map" :room="room" :selected="selected" :detail="detail" :focus-event="focusEvent" @pick="selectPlayer" @clear="dismiss"/>
  <div v-else class="map-empty">{{rooms.length?'正在读取场地…':directEntry?'演练房间已全部删除':'暂无可管理的房间'}}</div>
  <header class="topbar"><div class="brand-pill"><span class="brand-symbol"><i></i><i></i></span><b>猫鼠行动</b><span class="divider"></span><button class="room-switch" @click="open('rooms')" :aria-expanded="panel==='rooms'">{{venueShort}} <span>⌄</span></button></div>
   <div v-if="room" class="live-pill" :class="{waiting:status!=='实时'}"><i></i>{{status}}<span>{{phases[room.board.phase]}}{{room.mapScope==='team'?' · 本队视野':''}}</span></div></header>
  <div v-if="room?.board.phase==='LOBBY'&&!panel&&!selected" class="lobby-actions">
   <span>{{room.board.ready}} / {{room.board.capacity}} 人已准备</span>
   <button class="add-player" :disabled="addingIn.has(current)" @click="$event.detail < 2 && addPlayer()">{{addingIn.has(current)?'正在添加…':retryAdd?'重试添加模拟玩家':'添加模拟玩家'}}</button>
  </div>
  <section v-if="panel==='rooms'" class="float room-menu"><div class="panel-title"><h2>切换房间</h2><button class="close" @click="panel=''">×</button></div><button v-for="r in rooms" :key="r.id" class="room-row" :class="{on:r.id===current}" @click="switchRoom(r.id)"><span><b>{{r.name||r.venueName}}</b><small>{{r.venueName}} · {{r.code}} · {{r.joined}} 人 · {{phases[r.phase]}}</small></span><strong>{{r.id===current?'✓':'›'}}</strong></button><button class="link-button" @click="logout">退出工作台</button></section>
  <button v-if="pendingSos.length&&!person" class="sos-alert" @click="find(pendingSos[0])">SOS · {{pendingSos[0].name}} 请求帮助</button>
  <aside v-if="person&&room" class="float inspector" aria-label="玩家详情"><div class="panel-title"><div class="person-title"><span class="small-team" :class="person.team||'lobby'"><span class="animal"><i></i></span></span><div><h2>{{person.name}} <span v-if="person.simulated" class="sim-tag">测试模拟</span></h2><small>{{team(person)}} · {{memberState(person)}}</small></div></div><button class="close" aria-label="关闭玩家详情" @click="dismiss">×</button></div>
   <div class="metrics"><div><small>本场步数</small><strong>{{detail?.steps?detail.steps.count.toLocaleString():'待同步'}}</strong><small v-if="detail?.steps">{{detail.steps.source==='simulation'?'模拟计步':'微信运动'}} · {{time(detail.steps.at)}}</small></div><div><small>积分</small><div class="points-line"><strong data-testid="player-score">{{person.score}}</strong><button aria-label="减一分" :disabled="!canScore" @click="scoring(-1)">−1</button><button aria-label="加一分" :disabled="!canScore" @click="scoring(1)">+1</button></div></div></div>
   <form v-if="scoreDelta" class="adjust" @submit.prevent="commitScore"><label for="why">{{person.name}} {{scoreDelta>0?'加 1 分':'减 1 分'}}的原因</label><input id="why" v-model="note" maxlength="120" required placeholder="填写裁判记录"><button class="primary" :disabled="busy||!note.trim()">确认记分</button></form>
   <div class="quality" :class="qualityLevel"><div><span class="signal-bars" aria-hidden="true"><i v-for="i in 3" :key="i" :class="{lit:i<=bars}"></i></span><b>定位质量 · {{qualityNames[qualityLevel]}}</b><strong>{{person.quality.accuracy!==null?'±'+Math.round(person.quality.accuracy)+' 米':'—'}}</strong></div><small>最近上报 {{age(serverClock,person.quality.at)}}<template v-if="person.quality.accepted===false"> · 此次点位已过滤</template></small><small v-if="person.position&&(person.quality.accepted===false||qualityLevel==='stale')">最后有效位置 {{time(person.position.sampledAt)}}</small></div>
   <div class="item-line" :class="{using:seconds>0}"><span>道具</span><b>{{seconds>0?(detail?.item?.kind==='quiet'?'静步靴':'隐身斗篷'):'未使用'}}</b><small v-if="seconds>0">生效中 · 剩余 {{seconds}} 秒</small></div>
   <section class="capture-list"><h3>抓捕记录 <span>{{detail?.captures.length||0}}</span></h3><button v-for="e in detail?.captures" :key="e.seq" :disabled="!e.position" @click="eventAt(e)"><time>{{time(e.at)}}</time><b>{{e.caught?'被 '+e.otherName+' 抓到':'抓到 '+e.otherName}}</b><span>{{e.position?'⌖':'—'}}</span></button><small v-if="!detail?.captures.length">{{room.matchId?'本场暂无抓捕记录':'开局后记录'}}</small></section>
   <button v-if="demo&&active" class="test-quality" :disabled="busy" @click="action('quality')">演练弱定位</button>
   <button v-if="person.sos" class="sos-action" @click="action('resolve')">确认已处理求助</button>
  </aside>
  <aside v-if="panel==='people'" class="float utility"><div class="panel-title"><h2>找人 <em>{{room?.members.length||0}}</em></h2><button class="close" @click="dismiss">×</button></div><input v-model="query" aria-label="搜索玩家" placeholder="搜索玩家昵称"><div class="filter"><button v-for="[k,n] in [['all','全部'],['cat','猫队'],['mouse','鼠队'],['issue','定位与连接']]" :key="k" :class="{on:filter===k}" @click="filter=k">{{n}}</button></div><div class="scroll-list"><button v-for="m in shown" :key="m.id" class="person-row" @click="find(m)"><i :class="m.team||'lobby'"></i><b>{{m.name}}</b><span v-if="m.simulated" class="sim-tag">测试模拟</span><small>{{memberState(m)}} · {{qualityNames[m.quality.level]}}</small></button><p v-if="!shown.length">没有匹配的玩家</p></div></aside>
  <aside v-if="panel==='events'" class="float utility"><div class="panel-title"><h2>本场事件</h2><button class="close" @click="dismiss">×</button></div><div class="scroll-list"><div v-for="e in rows" :key="e.seq" class="event-row"><time>{{time(e.at)}}</time><b>{{eventName(e)}}</b></div><p v-if="!rows.length">暂无事件</p></div></aside>
  <aside v-if="panel==='broadcast'" class="float utility"><div class="panel-title"><h2>房间广播</h2><button class="close" @click="dismiss">×</button></div><form @submit.prevent="action('broadcast')"><label for="broadcast">发送给当前房间的玩家</label><textarea id="broadcast" v-model="message" maxlength="120" required placeholder="输入集合地点或活动提醒"></textarea><button class="primary" :disabled="!active||busy||!message.trim()">发送广播</button></form></aside>
  <aside v-if="panel==='controls'&&room" class="float utility"><div class="panel-title"><h2>场次控制</h2><button class="close" @click="dismiss">×</button></div><p class="room-code">房间 {{room.code}} · {{room.members.length}} 人</p><div class="scoreboard"><span>猫队 <b>{{room.board.score.cat}}</b></span><span>鼠队 <b>{{room.board.score.mouse}}</b></span></div><p>{{phases[room.board.phase]}} · {{clock}}</p><a v-if="role==='host'" class="primary block" :href="deskLink">主持、投屏与复盘 ↗</a><div class="sim-control">
   <button type="button" class="add-player" :disabled="addingIn.has(current)" @click="$event.detail < 2 && addPlayer()">{{addingIn.has(current)?'正在添加…':retryAdd?'重试添加模拟玩家':'添加模拟玩家'}}</button>
   <button v-if="addedMember" type="button" class="link-button" @click="find(addedMember)">查看 {{addedMember.name}} ›</button>
  </div><div v-if="demo" class="demo-tools"><h3>本机演练</h3><button :disabled="busy||room.board.phase!=='CHASING'" @click="action('capture')">模拟扫码抓捕</button><button :disabled="busy||room.board.phase!=='CHASING'" @click="action('item')">模拟使用道具</button><button v-if="!active" :disabled="busy" @click="action('restart')">开始新一轮演练</button></div>
   <section v-if="canDelete" class="remove-room">
    <template v-if="deleteTarget"><h3>删除「{{deleteTarget.name}}」？</h3>
     <p>房间号 {{deleteTarget.code}}。{{deleteTarget.active?'当前活动将立即结束。':''}}历史报告会保留，删除后无法恢复房间。</p>
     <div class="remove-actions"><button :disabled="deleting.has(current)" @click="deleteTarget=null">取消</button><button class="confirm-remove" :disabled="deleting.has(current)" @click="confirmDelete">{{deleting.has(current)?'正在删除…':'确认删除房间'}}</button></div>
    </template>
    <template v-else><button class="remove-link" :disabled="deleting.has(current)" @click="askDelete">{{deleting.has(current)?'正在删除…':'删除当前房间'}}</button><p>连续 2 小时无真人在线的房间会自动清理。</p></template>
   </section></aside>
  <div v-if="room" class="legend"><span><i class="cat"></i>猫队</span><span><i class="mouse"></i>鼠队</span><span><i class="lobby"></i>离线</span></div>
  <nav v-if="room" class="dock" aria-label="地图工具"><button v-for="[id,icon,title] in [['people','⌕','找人'],['broadcast','◁','广播'],['events','ϟ','事件'],['controls','☷','控场']]" :key="id" :class="{on:panel===id}" @click="open(id)"><i>{{icon}}</i>{{title}}</button></nav>
  <div v-if="room" class="map-nav"><button aria-label="查看整个场地" title="查看整个场地" @click="map?.fit()">⌖</button><button aria-label="放大地图" @click="map?.zoom(1.5)">＋</button><button aria-label="缩小地图" @click="map?.zoom(1/1.5)">−</button></div>
  <div v-if="feedback" class="toast" role="status">{{feedback}}</div>
 </main>
</template>
