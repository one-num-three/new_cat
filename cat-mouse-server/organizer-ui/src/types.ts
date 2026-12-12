export type Place={lat:number;lng:number};
export type Fix=Place&{accuracy:number;sampledAt:number};
export type Quality={level:'good'|'fair'|'poor'|'stale'|'missing';accuracy:number|null;at:number|null;accepted:boolean|null};
export type Member={id:string;name:string;simulated:boolean;team:'cat'|'mouse'|null;status:string;online:boolean;ready:boolean;lobbyFresh?:boolean;outside:boolean;score:number;position:Fix|null;quality:Quality;sos:{id:string;at:number}|null};
export type RoomChoice={id:string;code:string;name:string|null;venueName:string;phase:string;joined:number};
export type Board={phase:string;joined?:number;ready:number;readyFresh?:number;hostMustReady?:boolean;capacity:number;remainingMs:number;captured:number;target:number;score:{cat:number;mouse:number};revision:number;outcome?:string|null};
export type SupplyZone={dropId?:string;lat:number;lng:number;radiusM:number;openedAt:number;closesAt:number};
export type Room={id:string;code:string;name:string|null;venueName:string;version:number;mapScope:'team'|'field';matchId:string|null;resumePhase?:string|null;seq:number;at:number;board:Board;venue:{id:string;center:Place;boundary:Place[];revision:number};members:Member[];supplyZone?:SupplyZone|null};
export type Capture={seq:number;at:number;caught:boolean;otherName:string;position:Place|null};
export type TrackPoint=Fix&{at:number;segment:number};
export type Detail={roomId:string;matchId:string;playerId:string;at:number;itemVisible:boolean;points:TrackPoint[];steps:{count:number;source:string;from:number;at:number}|null;item:{kind:string;expiresAt:number}|null;captures:Capture[]};
export type Directory={paired:string|null;role:'operator'|'host';rooms:RoomChoice[]};
export const phases:Record<string,string>={LOBBY:'准备入场',HIDING:'躲藏中',CHASING:'追逐中',PAUSED:'已暂停',FINISHED:'已结束',CANCELLED:'已取消'};
export const qualityNames:Record<Quality['level'],string>={good:'良好',fair:'一般',poor:'信号弱',stale:'已过期',missing:'未定位'};
export const team=(m:Member)=>m.team==='cat'?'猫队':m.team==='mouse'?'鼠队':'待分组';
export const memberState=(m:Member)=>m.status==='captured'?'已被抓':m.status==='left'?'已离场':m.outside?'已出界':!m.online?'离线':m.status==='joining'?'入场中':m.status==='lobby'?(m.ready?'已准备':'签到中'):'在场';
export const time=(n:number)=>new Date(n).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
export const age=(now:number,at:number|null)=>at==null?'尚无上报':(now-at<60000?Math.max(0,Math.floor((now-at)/1000))+' 秒':Math.floor((now-at)/60000)+' 分钟')+'前';
export class ApiError extends Error{constructor(readonly status:number,readonly code:string){super(code);}}
export async function api<T>(path:string,method='GET',body?:unknown,headers?:Record<string,string>):Promise<T>{
 const response=await fetch(new URL('../api/v2/'+path,location.href),{method,cache:'no-store',credentials:'same-origin',headers:{...(method==='GET'?{}:{'Content-Type':'application/json','X-Organizer-Request':'1'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(8000)});
 if(!response.ok){
   const error=await response.json().catch(()=>null);
   throw new ApiError(response.status,error?.error||response.statusText);
 }
 return await response.json() as T;
}
