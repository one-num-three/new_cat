import {computed,onMounted,onUnmounted,ref,shallowRef} from 'vue';
import {api,ApiError,type Room,type Directory,type Detail,type Capture,type RoomChoice} from './types';
const base='organizer/workspace';
const explain:Record<string,string>={
  UNAUTHENTICATED:'工作台登录已失效，请重新配对。',
  INVALID_PAIR:'配对码无效或已过期。',
  ROOM_FULL:'房间人数已达上限。',
  JOIN_BUSY:'房间正在处理其他成员入场，请稍后重试。',
  COMMAND_CONFLICT:'操作编号冲突，请重新添加。',
  VERSION_CONFLICT:'本场记录刚刚更新，请核对后重新提交。',
  MATCH_CHANGED:'场次已经切换。',
  MATCH_FINISHED:'本轮已结算，无法继续操作。',
  NO_ACTIVE_MATCH:'当前没有进行中的对局。',
  ROOM_NOT_FOUND:'房间不存在或已被删除。',
  FORBIDDEN:'当前账号没有这项权限。',
  INVALID_REASON:'请填写 1 至 120 字。',
  LOCATION_REQUIRED:'需要一组定位新鲜且相距 50 米内的猫鼠。',
  NOT_CHASING:'进入追逐阶段后即可操作。',
  NOT_READY:'至少需 2 名成员完成新鲜定位准备（参战房主需先在小程序准备）。',
  NOT_PAUSED:'当前未处于暂停状态。',
  EXTEND_LIMIT_REACHED:'单场追逐最多延长 30 分钟。',
  ALREADY_CAPTURED:'该成员已被核验抓捕，请先撤销复活后再移出。',
  NOT_MEMBER:'该成员不在当前房间或未参与本局。',
  INVALID_RULING:'判罚参数或备注格式无效（最多 60 字）。',
  INVALID_EXTEND:'调时参数无效。',
  INVALID_COMMAND:'操作指令格式无效，请刷新页面后重试。',
  INVALID_TARGET:'捕鼠目标须大于当前抓捕数，且不超过本轮鼠队人数。',
  INVALID_POINTS:'积分调整范围为 -20 至 +20。',
  INVALID_TEAMS:'请检查猫鼠席位，两队均需至少 1 人。',
  BELOW_ROSTER:'席位数不能少于已入场人数。',
  PAUSE_LIMIT_REACHED:'紧急暂停次数已达上限。',
  VISION_POLICY_FIXED:'当前版本视野策略已锁定。',
  INVALID_BROADCAST:'预设广播类型无效。',
  LATE_JOIN_DISABLED:'本局已关闭中途补入。',
  INVALID_CONFIG:'请求参数无效，请核对当前状态。',
  SUPPLY_EMPTY:'模拟玩家还在等待领取补给。',
  IN_PROGRESS:'本轮正在进行。',
  RATE_LIMITED:'操作较频繁，请稍后再试。'
};
const SELECTED_ROOM_KEY='organizer.selectedRoom';
function readStoredRoom(){try{return sessionStorage.getItem(SELECTED_ROOM_KEY)||'';}catch{return '';}}
function writeStoredRoom(id:string|null){try{if(id)sessionStorage.setItem(SELECTED_ROOM_KEY,id);else sessionStorage.removeItem(SELECTED_ROOM_KEY);}catch{}}
export const reason=(e:unknown)=>e instanceof ApiError?(explain[e.code]||e.code):'暂时无法连接服务';
export function useDesk(){
 const rooms=ref<RoomChoice[]>([]),room=shallowRef<Room|null>(null),current=ref(''),role=ref(''),signed=ref(false);
 const selected=ref(''),person=computed(()=>room.value?.members.find(p=>p.id===selected.value));
 const detail=shallowRef<Detail|null>(null),focusEvent=ref<Capture|null>(null),feedback=ref(''),status=ref('连接中'),demo=ref(false);
 const tick=ref(Date.now()),serverClock=computed(()=>tick.value+offset),loading=ref(true);
 const directEntry=ref(false),passwordEntry=ref(false),entryError=ref('');
 let entryKnown=false;
 let directoryRevision=0;
 let epoch=0,selection=0,offset=0,openSince=0,connectingSince=0,lastMessage=0,detailSince=0,detailBusy=false,fetching=false,dirBusy=false;
 let ws:WebSocket|null=null,reconnectAt=0,interval:ReturnType<typeof setInterval>,nextDirectory=0,unmounted=false;
 let initialUrlRoom=(()=>{try{return new URLSearchParams(location.search).get('room')||'';}catch{return '';}})();
 function pick(id:string){selected.value=id;selection++;detailBusy=false;detailSince=0;detail.value=null;focusEvent.value=null;if(id)void pullDetail();}
 function clearSocket(){const old=ws;ws=null;if(old){old.onopen=null;old.onclose=null;old.onmessage=null;old.onerror=null;old.close();}}
 function reset(){epoch++;clearSocket();current.value='';room.value=null;pick('');rooms.value=[];signed.value=false;role.value='';}
 function accept(state:Room,run:number){
   if(run!==epoch||state.id!==current.value||unmounted)return;
   if(room.value&&room.value.at>state.at)return;
   if(room.value?.matchId!==state.matchId||room.value?.mapScope!==state.mapScope)pick('');
   if(selected.value&&!state.members.some(p=>p.id===selected.value))pick('');
   room.value=state;lastMessage=Date.now();offset=state.at-lastMessage;
   status.value=ws?.readyState===WebSocket.OPEN?'实时':'同步中';
   if(selected.value&&Date.now()-detailSince>1000)void pullDetail();
 }
 async function pullDetail(){
   const p=selected.value,s=room.value,serial=selection,run=epoch;
   if(!p||!s?.matchId||detailBusy)return;
   detailBusy=true;detailSince=Date.now();
   try{const after=detail.value?.points.at(-1)?.at||0;
     const value=await api<Detail>(base+'/rooms/'+s.id+'/players/'+p+'?match='+s.matchId+'&after='+after);
     if(run===epoch&&serial===selection&&room.value?.matchId===value.matchId&&p===value.playerId)
       detail.value={...value,points:[...(detail.value?.points||[]),...value.points]};
   }catch(e){if(run===epoch&&serial===selection&&e instanceof ApiError&&[401,403].includes(e.status))void directory();}
   finally{if(serial===selection)detailBusy=false;}
 }
 async function refresh(run=epoch){
   const id=current.value;if(!id||fetching)return;
   fetching=true;
   try{accept(await api<Room>(base+'/rooms/'+id),run);}
   catch(e){if(run!==epoch)return;if(e instanceof ApiError&&[401,403,404].includes(e.status)){
       room.value=null;pick('');clearSocket();void directory();
     }else status.value='重连中';}
   finally{if(run===epoch)fetching=false;}
 }
 function socket(run:number){
   if(run!==epoch||!current.value||unmounted)return;
   const url=new URL('../api/v2/organizer/live',location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';url.searchParams.set('room',current.value);
   const connection=new WebSocket(url);ws=connection;openSince=Date.now();
   connection.onopen=()=>{if(run!==epoch||ws!==connection)return;if(room.value)status.value='实时';};
   connection.onmessage=e=>{if(run!==epoch||ws!==connection)return;try{const data=JSON.parse(e.data);if(data.type==='ROOM')accept(data.room,run);}catch{connection.close();}};
   connection.onerror=()=>connection.close();
   connection.onclose=e=>{if(run!==epoch||ws!==connection)return;ws=null;reconnectAt=Date.now()+1500;status.value='重连中';
     if(e.reason==='room deleted'){void discardRoom(current.value);return;}
     if(e.code===1008){room.value=null;pick('');void directory();}void refresh(run);};
 }
 function choose(id:string){
   if(!rooms.value.some(r=>r.id===id))return;
   initialUrlRoom='';
   writeStoredRoom(id);
   epoch++;clearSocket();current.value=id;room.value=null;pick('');feedback.value='';fetching=false;status.value='连接中';lastMessage=0;connectingSince=Date.now();
   void refresh(epoch);socket(epoch);
 }
 function roomList(){
   initialUrlRoom='';
   writeStoredRoom(null);
   epoch++;clearSocket();current.value='';room.value=null;pick('');fetching=false;feedback.value='';
   void directory();
 }
 async function readEntry(){
   if(entryKnown)return;
   try{
     const info=await api<{rehearsal:boolean;directEntry?:boolean;passwordEntry?:boolean}>('organizer/entry');
     demo.value=info.rehearsal===true;
     directEntry.value=info.directEntry===true;
     passwordEntry.value=info.passwordEntry===true;
   }catch(e){
     if(!(e instanceof ApiError&&e.status===404))throw e;
   }
   entryKnown=true;
 }
 async function directory(){
   if(dirBusy||unmounted)return;
   dirBusy=true;entryError.value='';
   if(!signed.value)loading.value=true;
   const revision=directoryRevision;
   let startEpoch=epoch,redirecting=false;
   try{
     let res:Directory;
     try{res=await api<Directory>(base);}
     catch(e){
       if(unmounted||startEpoch!==epoch)return;
       if(!(e instanceof ApiError&&e.status===401))throw e;
       reset();startEpoch=epoch;loading.value=true;
       await readEntry();
       if(unmounted||startEpoch!==epoch||!directEntry.value)return;
       await api('organizer/rehearsal-session','POST',{});
       if(unmounted||startEpoch!==epoch)return;
       res=await api<Directory>(base);
     }
     if(unmounted||startEpoch!==epoch||revision!==directoryRevision)return;
     if(!entryKnown)void readEntry().catch(()=>{/* The current session can use its workspace during a capability outage. */});
     signed.value=true;rooms.value=res.rooms;role.value=res.role;
     if(current.value&&!res.rooms.some(r=>r.id===current.value))roomList();
     else if(!current.value){
       const wanted=initialUrlRoom||readStoredRoom();
       initialUrlRoom='';
       if(wanted&&res.rooms.some(r=>r.id===wanted))choose(wanted);
       else if(wanted&&readStoredRoom()===wanted)writeStoredRoom(null);
     }
   }catch(e){if(unmounted||startEpoch!==epoch)return;
     if(directEntry.value&&e instanceof ApiError&&e.code==='REHEARSAL_EMPTY'){
       entryError.value='演练房间已全部删除。';return;
     }
     if(e instanceof ApiError&&e.status===403){
       try{const s=await api<{role:string}>('organizer/state');if(s.role==='referee'){redirecting=true;location.replace('./desk.html');return;}}catch{}
       reset();
       try{await readEntry();}catch{/* The retry view can rediscover the entry mode. */}
       if(entryKnown&&!directEntry.value){feedback.value=reason(e);return;}
     }
     if(!signed.value)entryError.value=directEntry.value?'演练地图暂时无法打开，请稍后重试。':'暂时无法连接工作台，请稍后重试。';
     else feedback.value=reason(e);}
   finally{
     dirBusy=false;loading.value=redirecting;nextDirectory=Date.now()+18000;
     if(revision!==directoryRevision)void directory();
   }
 }
 async function discardRoom(id:string){
   if(current.value!==id&&!rooms.value.some(r=>r.id===id))return;
   directoryRevision++;
   rooms.value=rooms.value.filter(r=>r.id!==id);
   if(current.value===id){
     writeStoredRoom(null);
     epoch++;clearSocket();current.value='';room.value=null;pick('');fetching=false;feedback.value='';
   }
   await directory();
 }
 async function login(code:string){const res=await api<{role?:string}>('organizer/login','POST',{code});if(res?.role==='referee'){location.replace('./desk.html');return;}await directory();}
 async function loginPassword(password:string){
   try{await api('organizer/password-session','POST',{password});}
   catch(e){
     if(e instanceof ApiError){
       if(e.status===404){passwordEntry.value=false;throw new Error('当前工作台使用配对码登录。');}
       if(e.status===401||e.code==='INVALID_PASSWORD')throw new Error('运营密码不正确，请重新输入。');
       if(e.status===429)throw new Error('密码尝试过于频繁，请稍后再试。');
     }
     throw new Error('暂时无法登录工作台，请稍后重试。');
   }
   await directory();
 }
 async function enterDemo(){const res=await fetch('../rehearsal/pair',{method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Request':'1'},body:JSON.stringify({role:'host'})});const data=await res.json();if(!res.ok)throw Error();await login(data.code);}
 async function logout(){try{await api('organizer/logout','POST',{});initialUrlRoom='';writeStoredRoom(null);reset();entryError.value='';loading.value=false;}catch(e){feedback.value=reason(e);}}
 function maintain(){
   tick.value=Date.now();
   if(!signed.value)return;
   if(Date.now()>nextDirectory)void directory();
   if(!current.value)return;
   if(ws?.readyState===WebSocket.CONNECTING&&Date.now()-openSince>6500)ws.close();
   if(!ws&&Date.now()>reconnectAt)socket(epoch);
   const silentFor=lastMessage?Date.now()-lastMessage:Date.now()-connectingSince;
   if(silentFor>4000){status.value='重连中';if(!fetching)void refresh();}
 }
 onMounted(()=>{void directory();interval=setInterval(maintain,700);});
 onUnmounted(()=>{unmounted=true;epoch++;clearSocket();clearInterval(interval);});
 return {rooms,room,current,role,signed,selected,person,detail,focusEvent,feedback,status,demo,directEntry,passwordEntry,entryError,tick,serverClock,loading,pick,choose,roomList,login,loginPassword,enterDemo,logout,refresh,pullDetail,directory,discardRoom};
}
