const venueCatalog=require('./venue-catalog');
const {MAX_ACCURACY_M}=require('./location-policy');
// Display-only projection: authority stays in authenticated server snapshots.
let brightBaseline=null,brightReading=false;
const brightHolders=new Set();
function readThemeMode() {
  try {
    if (typeof wx !== 'undefined' && 'getStorageSync' in wx) {
      const raw = wx.getStorageSync('sdvTheme');
      if (raw === 'night' || raw === 'dusk') return raw;
    }
  } catch {}
  return 'day';
}
function readNightMode() {
  return readThemeMode() !== 'day';
}
function boostBrightness(ctx) {
  if (!ctx || ctx.devPreview) return;
  brightHolders.add(ctx);
  if (typeof wx === 'undefined' || !('getScreenBrightness' in wx) || !('setScreenBrightness' in wx)) return;
  if (brightBaseline !== null) {
    try { wx.setScreenBrightness({ value: 0.9 }); } catch {}
    return;
  }
  if (brightReading) return;
  brightReading = true;
  try {
    wx.getScreenBrightness({
      success: r => {
        if (Number.isFinite(r?.value) && brightBaseline === null) brightBaseline = r.value;
        if (brightHolders.size > 0 && brightBaseline !== null) {
          try { wx.setScreenBrightness({ value: 0.9 }); } catch {}
        }
      },
      fail: () => {},
      complete: () => {
        brightReading = false;
        if (brightHolders.size === 0 && brightBaseline !== null) {
          const v = brightBaseline;
          brightBaseline = null;
          try { wx.setScreenBrightness({ value: v }); } catch {}
        }
      }
    });
  } catch {
    brightReading = false;
  }
}
function restoreBrightness(ctx) {
  brightHolders.delete(ctx);
  if (brightHolders.size > 0 || brightReading || brightBaseline === null) return;
  const v = brightBaseline;
  brightBaseline = null;
  if (Number.isFinite(v) && typeof wx !== 'undefined' && 'setScreenBrightness' in wx) {
    try { wx.setScreenBrightness({ value: v }); } catch {}
  }
}
function metrics() {
  let w={}, capsule={}, base={};
  try { w=(wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()) || {}; } catch {}
  try { capsule=(typeof wx !== 'undefined' && 'getMenuButtonBoundingClientRect' in wx && wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null) || {}; } catch {}
  try { base=(typeof wx !== 'undefined' && 'getAppBaseInfo' in wx && wx.getAppBaseInfo ? wx.getAppBaseInfo() : null) || {}; } catch {}
  const statusHeight=w.statusBarHeight || 20;
  const validCapsule=Number.isFinite(capsule.bottom) && Number.isFinite(capsule.top) && capsule.bottom > statusHeight && (capsule.height || (capsule.bottom - capsule.top)) >= 24;
  const navHeight=validCapsule ? Math.max(statusHeight + 40, capsule.bottom + Math.max(4, capsule.top - statusHeight)) : statusHeight + 44;
  const themeMode=readThemeMode();
  return {navHeight,statusHeight,viewportHeight:w.windowHeight||844,viewportWidth:w.windowWidth||390,safeBottom:w.safeArea?Math.max(0,w.screenHeight-w.safeArea.bottom):0,fontScale:Math.min(1.3,Math.max(1,(base.fontSizeSetting||16)/16)),themeMode,nightMode:themeMode!=='day'};
}
function project(s,offline=false) {
  const m=s.match || {}, terminal=['FINISHED','CANCELLED'].includes(m.phase);
  const isReferee=!!s.isReferee;
  const live=!offline && !terminal && !isReferee && m.myStatus==='active' && m.phase==='CHASING';
  const roster=s.roster || [];
  const mice=s.rules?.mice ?? roster.filter(p=>p.role==='mouse').length;
  const state=terminal?(m.outcome==='cat_win'?'catWin':m.outcome==='mouse_win'?'mouseWin':'cancelled'):offline?'offline':isReferee?(m.phase==='PAUSED'?'paused':m.phase==='HIDING'?'hiding':'referee'):m.myStatus==='joining'?'joining':m.myStatus==='left'?'left':m.phase==='PAUSED'?'paused':m.myStatus==='captured'?'captured':m.phase==='HIDING'?'hiding':m.myRole==='cat'?'cat':'mouse';
  const scenes={hiding:'hiding-scene',paused:'paused-scene',offline:'offline-hero',catWin:'catwin-hero',mouseWin:'mousewin-hero',cancelled:'cancelled-hero'};
  const venueMapId=s.venue?.mapId||venueCatalog.DEFAULT_ID,image=venueCatalog.get(venueMapId);
  const art=scenes[state]?'/assets/pixel-v1/'+scenes[state]+'.png':'';
  // The uncalibrated v3 artwork is a public guide, never a geographic overlay.
  return {uiState:state,isReferee,venueMapId,venueName:image?.label||'场地地图',parkArt:image?.src||'',stateArt:art,roleArt:'/assets/pixel-v1/role-'+(m.myRole==='cat'?'cat':'mouse')+'.png',terminal,canScan:live&&m.myRole==='cat',canShowCode:live&&m.myRole==='mouse',canResume:!offline&&m.phase==='PAUSED'&&(!!s.owner||isReferee),canReplay:!offline&&terminal,canEmergencyControl:!offline&&!terminal&&!!s.owner&&!isReferee&&['HIDING','CHASING','PAUSED'].includes(m.phase),initialMice:mice,resultSummary:terminal&&m.phase!=='CANCELLED'?'捕获 '+m.captured+' / '+mice+' 人'+(m.outcome==='mouse_win'?'，未达目标':''):'这局记录保留，下一轮使用新的对局',cats:roster.filter(p=>p.role==='cat'),mice:roster.filter(p=>p.role==='mouse')};
}
function eventTime(at) {
  if(!Number.isFinite(at))return '—';
  const d=new Date(at);return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
}
function resize(e={}) {
  const m=metrics(),s=e.size||{};
  if(Number.isFinite(s.windowWidth)&&s.windowWidth>0)m.viewportWidth=s.windowWidth;
  if(Number.isFinite(s.windowHeight)&&s.windowHeight>0)m.viewportHeight=s.windowHeight;
  return m;
}
// A UI scale derived from the platform's accuracy estimate, not satellite RSSI.
// It never grants preparation/capture rights; the server still validates them.
function locationSignal(sample,options={}){
  const now=options.now??Date.now(),accuracy=sample?.accuracy,valid=Number.isFinite(accuracy)&&accuracy>=0,age=Number.isFinite(sample?.at)?Math.max(0,now-sample.at):Infinity;
  const precision=valid&&accuracy>0?(accuracy>999?'>999m':'±'+Math.ceil(accuracy)+'m'):'',base={level:0,tone:'muted',text:'定位中',detail:'正在等待定位，请保持微信前台。',precision,ageSeconds:Number.isFinite(age)?Math.floor(age/1000):null};
  const state=(text,detail)=>({...base,text,detail});
  if(options.stopped)return state('已停止','本轮定位已停止；出局、退出或结算后不会继续采集。');
  if(options.offline)return state('未同步','位置信息无法更新。恢复连接后会重新同步。');
  const issue=String(sample?.issue||'');
  if(/auth|deny|denied|permission|authorize|privacy/i.test(issue))return state('未授权','请在小程序及系统设置中检查定位权限。');
  if(!valid)return state(issue?'无定位':'定位中',issue?'尚未获取有效定位，请到开阔处检查定位权限和网络。':base.detail);
  if(age>5000||sample.at>now+1000)return state('已过期','最近一次精度估计为'+precision+'，已超过5秒未更新；不能用旧位置判断当前状态。');
  if(issue==='OUTSIDE_VENUE')return state('范围外','定位精度估计为'+precision+'，服务端判定在活动范围外，请核对边界并返回场内。');
  if(issue==='LOCATION_JUMP')return state('待稳定','定位精度估计为'+precision+'，发生位置跳变，请停下等待稳定。');
  if(issue==='STALE_LOCATION')return state('待更新','服务器已有更新的位置，本次旧样本不重复采用，请等待下一次定位。');
  if(issue==='INVALID_LOCATION'&&accuracy<=MAX_ACCURACY_M)return state('待校验','定位精度估计为'+precision+'，但样本未通过服务端校验，请等待下一次定位。');
  if(issue&&issue!=='INVALID_LOCATION')return state('未同步','定位精度估计为'+precision+'，上报未确认，请检查网络并等待同步。');
  if(accuracy===0)return state('精度未明',sample.accepted===true?'本次位置已接收，设备返回的精度为 0 米。':'设备返回的精度为 0 米，等待下一次读数。');
  const level=accuracy<=5?4:accuracy<=10?3:accuracy<=25?2:1,tone=level>=3?'good':level===2?'fair':'weak';
  const text=accuracy>MAX_ACCURACY_M?'未采用 '+precision:tone==='weak'?'弱信号 '+precision:precision;
  return {...base,level,tone,text,detail:level+' / 4格，定位精度估计为'+precision+'，'+base.ageSeconds+'秒前更新。'+(accuracy>MAX_ACCURACY_M?'超过'+MAX_ACCURACY_M+'米，本次位置暂不采用，保留参赛资格。':(sample.accepted===true?'本次位置已接收。':sample.accepted===null?'本次正在同步。':'')+'精度在允许范围内，准备和抓捕仍由服务端校验。')};
}
// Archived permissions supersede today's room owner. Older records carry
// only the viewer role and owner flags. The server authenticates every read.
function trackAccess(item,now=Date.now()){
  const self=typeof item.canExportSelf==='boolean'?item.canExportSelf:['cat','mouse'].includes(item.myRole);
  const all=typeof item.canExportAll==='boolean'?item.canExportAll:item.owner===true||item.myRole==='referee'||item.isReferee===true;
  const recorded=item.trackVersion==='tracks-v1',ended=Number.isFinite(item.endedAt);
  const expired=ended&&now-item.endedAt>7*86400000;
  const trackNotice=!self&&!all?'无轨迹查看权限':item.trackVersion===null||item.trackVersion===''?'本场未记录轨迹':
    !recorded?'轨迹信息暂不可用':expired?'轨迹已过期 · 仅保留 7 天':!ended||now<item.endedAt?'轨迹时间待核实':'';
  return {trackNotice,trackValid:!trackNotice,canTrackSelf:!trackNotice&&self,canTrackAll:!trackNotice&&all};
}
module.exports={trackAccess,metrics,project,eventTime,resize,locationSignal,boostBrightness,restoreBrightness,readThemeMode};

