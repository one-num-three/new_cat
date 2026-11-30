const presentation=require('../../utils/presentation');
const liveRoom=require('../../utils/room-live').create(require('../../utils/v2'),wx,{setInterval:(f,t)=>setInterval(f,t),clearInterval:id=>clearInterval(id),setTimeout:(f,t)=>setTimeout(f,t),clearTimeout:id=>clearTimeout(id)});
const fog=require('../../utils/vision-fog');
const mapCamera=require('../../utils/native-map-camera');
const mapMarkers=require('../../utils/map-markers');
const venueCatalog=require('../../utils/venue-catalog');
const venueResources=require('../../utils/venue-resources');
const venueGeometry=require('../../utils/venue-boundary');
const modelResources=require('../../utils/model-resources');
const api = require('../../utils/v2'); const loc = require('../../utils/location-v2'); const {shouldApply,shouldApplyRoom}=require('../../utils/snapshot-v2'); const preview=require('../../utils/dev-preview');
const proof=require('../../utils/capture-proof').create(api,wx);
const captureFlow=require('../../utils/capture-flow').create(api,loc,wx);
const done = m => m && (m.phase==='FINISHED' || m.phase==='CANCELLED');
function pointStyle(p,myId){
  if(p.id===myId)return {tone:'self',label:'本人'};
  if(p.relation!=='enemy')return {tone:'ally',label:'队友'};
  const mouse=p.role==='mouse',mode=p.visibility==='team'?'共享':'视野';
  return {tone:mouse?'enemyMouse':'enemy',label:(mouse?'鼠':'猫')+' · '+mode};
}
const refPointStyle=p=>{
  const nick=String(p.nickname||'成员').slice(0,6);
  const maskTag=p.masked?(p.maskKind==='quiet'?'(静步)':'(隐身)'):'';
  if(p.status==='captured')return {tone:'refCaptured',label:'已捕·'+nick};
  if(p.stale||p.presence==='offline'||p.status==='left')return {tone:'refStale',label:(p.status==='left'?'已退·':'失联·')+nick};
  if(p.role==='cat')return {tone:'refCat',label:'猫·'+nick+maskTag};
  return {tone:'refMouse',label:'鼠·'+nick+maskTag};
};
const fogTints={dusk:'#584d7640',night:'#1b2b467a'};
function buildFogClouds(lat,lng,radiusM){
  const sprite=mapMarkers.sprite('fogCloud');
  if(!sprite||!Number.isFinite(lat)||!Number.isFinite(lng)||!Number.isFinite(radiusM)||radiusM<=0)return [];
  const cos=Math.max(0.2,Math.cos(lat*Math.PI/180));
  const layout=[
    [20,1.18],[110,1.18],[200,1.18],[290,1.18],
    [65,1.52],[155,1.52],[245,1.52],[335,1.52]
  ];
  return layout.map(([deg,scale],i)=>{
    const rad=deg*Math.PI/180,r=radiusM*scale;
    return {
      id:9001+i,
      latitude:lat+Math.sin(rad)*(r/111195),
      longitude:lng+Math.cos(rad)*(r/(111195*cos)),
      alpha:0.84,
      zIndex:1,
      ...sprite
    };
  });
}
const tapHaptic=(type='light')=>{try{if(typeof wx!=='undefined'&&'vibrateShort' in wx)wx.vibrateShort({type});}catch{}};
function boostBrightness(ctx){presentation.boostBrightness?.(ctx);}
function restoreBrightness(ctx){presentation.restoreBrightness?.(ctx);}
function syncKeepAwake(ctx,on){const v=!!on;if(ctx._keepAwake===v)return;ctx._keepAwake=v;if(typeof wx!=='undefined'&&'setKeepScreenOn' in wx){try{wx.setKeepScreenOn({keepScreenOn:v});}catch{}}}
function meetingGuide(a,b){if(!a||!b||!Number.isFinite(a.lat)||!Number.isFinite(a.lng)||!Number.isFinite(b.lat)||!Number.isFinite(b.lng))return '';const toRad=d=>d*Math.PI/180,dLat=toRad(b.lat-a.lat),dLng=toRad(b.lng-a.lng),la1=toRad(a.lat),la2=toRad(b.lat);const h=Math.sin(dLat/2)**2+Math.cos(la1)*Math.cos(la2)*Math.sin(dLng/2)**2;const dist=6371000*2*Math.atan2(Math.sqrt(h),Math.sqrt(Math.max(0,1-h)));const distText=dist<1000?Math.round(dist)+'m':(dist/1000).toFixed(1)+'km';if(dist<10)return '集合点 '+distText;const y=Math.sin(dLng)*Math.cos(la2),x=Math.cos(la1)*Math.sin(la2)-Math.sin(la1)*Math.cos(la2)*Math.cos(dLng);const deg=(Math.atan2(y,x)*180/Math.PI+360)%360;const dirs=['↑','↗','→','↘','↓','↙','←','↖'];return '集合点 '+distText+' '+dirs[Math.round(deg/45)%8];}
function eventLabel(e){
  const p=e.payload||{};
  if(e.kind==='CAPTURE')return '现场核验 · 猫队 +'+(p.points||1)+' 分';
  if(e.kind==='RULE_CHANGE' && p.after)return '规则第 '+p.after.revision+' 版 · 目标 '+p.after.target+'，每次抓捕 '+p.after.capturePoints+' 分';
  if(e.kind==='RULING' && p.action)return '裁判调整成员身份';
  if(e.kind==='RULING')return '裁判记录 · '+(p.team==='cat'?'猫队':'鼠队')+' '+(p.delta>0?'+':'')+p.delta+' 分';
  return {EXTEND:'延长追逐时间',BROADCAST:'裁判广播',BECOME_REFEREE:'房主转为场外裁判',JOIN:'新成员补入',JOIN_READY:'补入定位完成',JOIN_EXPIRED:'入场定位超时',LEAVE:'成员退出',RESULT:'场次汇总',PAUSE:'活动暂停',RESUME:'活动恢复',CHASING:'开始行动',START:'开始准备'}[e.kind]||'活动动态';
}
Page({
  dataSupply(s,m){
    if(!s||m.myStatus!=='active'||!['HIDING','CHASING'].includes(m.phase))return null;
    const name=s.kind==='quiet'?'静步靴':'隐身斗篷';
    const available=m.phase==='CHASING'&&s.held&&s.cooldownMs<=0;
    const status=s.effectMs>0?'生效中，剩余 '+Math.ceil(s.effectMs/1000)+' 秒':s.held?'已领取，持有 1 件':s.points<2?'本局点数已用完':m.phase==='HIDING'?'追逐开始后开放':s.claimedThisWindow?'本轮已领，等待下一处补给':!s.zone?'沿活动路线行进，进入补给圈时会提示':s.inZone?'正在领取 · '+Math.floor(s.confirmedMs/1000)+' / 10 秒':'到青色圈内停稳 10 秒';
    return {...s,name,status,confirmedSeconds:Math.floor(s.confirmedMs/1000),cooldownSeconds:Math.ceil(s.cooldownMs/1000),waveSeconds:Math.ceil((s.zone?.remainingMs||0)/1000),
      levels:s.seconds.map((seconds,i)=>({level:i+1,seconds,cost:i+2,enabled:available&&s.points>=i+2}))};
  },
  async useItem(e){
    const {supply,match,roomId,offline,isReferee}=this.data,level=Number(e.currentTarget.dataset.level);
    if(!this.active||offline||isReferee||!supply?.levels.some(row=>row.level===level&&row.enabled)||this.supplyRequest)return;
    const epoch=this.lifecycle,viewer=wx.getStorageSync('v2UserId'),key=[viewer,roomId,match.id,supply.chargeWindow,level].join('/');
    if(this.supplyRetry?.key!==key)this.supplyRetry={key,body:{matchId:match.id,commandId:uuid(),level,chargeWindow:supply.chargeWindow}};
    const request=this.supplyRetry;this.supplyRequest=request;this.setData({supplyBusy:true,supplyError:''});
    const current=()=>this.active&&this.lifecycle===epoch&&this.data.match?.id===match.id&&wx.getStorageSync('v2UserId')===viewer;
    try{
      await api.useSupply(roomId,request.body);
      if(current()){this.supplyRetry=null;await this.poll();}
    }catch(e){
      if(current()){
        if(e.code)this.supplyRetry=null;
        this.setData({supplyError:e.message||'网络中断，可重试同一级道具'});await this.poll();
      }
    }finally{if(this.supplyRequest===request){this.supplyRequest=null;if(!this.unloaded)this.setData({supplyBusy:false});}}
  },
  focusSupply(){const z=this.data.supply?.zone;if(!z||this.data.offline)return;this.closeDrawer();mapCamera.manual(this);this.hasCenter=true;const target={mapScale:17,latitude:z.lat,longitude:z.lng};this.setData({artMode:false,modelMode:false,...target,...this.nativeFogPatch(this.data.geoData?.vision,this.data.venuePolygons,target)});},
  remeasureVenue() { if(this.active)this.selectComponent('.venueArt')?.remeasure(); },
  onArtProjection(e){const n=e.detail.omittedRegions||0,s=e.detail.source,b=!!e.detail.omittedBoundary;if(this.active&&(n!==this.data.omittedArtRegions||s!==this.data.artReferenceState||b!==this.data.omittedArtBoundary))this.setData({omittedArtRegions:n,omittedArtBoundary:b,artReferenceState:s});},
  onArtCamera(e){if(this.active)this.setData({artCanZoomIn:e.detail.canZoomIn,artCanZoomOut:e.detail.canZoomOut});},
  zoomMapIn(){this.zoomMap(1);},zoomMapOut(){this.zoomMap(-1);},
  zoomMap(direction){mapCamera.manual(this);if(this.data.artMode||this.data.modelMode){const c=this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt');if(direction>0)c?.zoomIn();else c?.zoomOut();}else{this.setData({mapScale:Math.max(3,Math.min(20,(this.data.mapScale||17)+direction))});this.refreshNativePixels();}},
  onMapReady(){const key=this.data.match?.id+'/'+this.data.venueMapId;if(!this.active||this.cameraTouched||!this.data.hasSelf||this.initialMapFocus===key)return;const c=this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt');if((this.data.artMode||this.data.modelMode)&&c?.focusSelf(true))this.initialMapFocus=key;},
  markManualCamera(){mapCamera.manual(this);},
  clearNativeFog(){
    this.nativeFogKey=null;
    return this.data.nativePolygons?.length?{nativePolygons:[]}:{};
  },
  refreshNativePixels(){
    if(!this.active||this.data.artMode||this.data.modelMode||!this.data.geoData?.vision)return;
    const patch=this.nativeFogPatch(this.data.geoData.vision,this.data.venuePolygons);
    if(patch.nativePolygons)this.setData(patch);
  },
  nativeFogPatch(vision,boundary=[],camera){
    const window=vision?fog.nativeWindow({...this.data,...camera}):null;
    const tint=fogTints[this.data.themeMode];
    const key=JSON.stringify([vision||null,boundary,window,tint]);
    if(key===this.nativeFogKey)return {};
    this.nativeFogKey=key;
    if(!vision&&!boundary.length&&!this.data.nativePolygons?.length)return {};
    return {nativePolygons:[...fog.nativeFog(vision,tint),...fog.nativePixels(vision,window),...boundary]};
  },
  tiltModel(){this.selectComponent('.campusModel')?.tilt();},
  useArtMap(){this.selectMapLayer('art');},
  onResize(e) { this.setData(presentation.resize(e));this.refreshNativePixels(); },
  data:{ navHeight:64, statusHeight:20, viewportWidth:390, viewportHeight:844, safeBottom:0, locationSignal:null, trackingText:'',trackingNotice:'',backgroundReady:false,fgTipDismissed:false,captureRetry:false,mapCompatible:true,fontScale:1, themeMode:'day', nightMode:false, roomId:'', match:null, roster:[], events:[], unreadEvents:0, vibeOn:true, meetingGuideText:'', supply:null, supplyBusy:false, supplyError:'', sharedEnemyCount:0, markers:[], circles:[],nativePolygons:[],venuePolygons:[],omittedArtBoundary:false, nearbyCat:false, offline:false, latitude:32.0584,longitude:118.7968, clock:'--:--', clockAlert:'', roleText:'', phaseText:'', pauseReasonText:'', connection:'正在连接', error:'', drawer:false, owner:false, isReferee:false, godView:false, onlineCount:0, totalParticipants:0, canEmergencyControl:false, activeNotice:null, rulingModal:{visible:false,playerId:'',nickname:'',role:'',status:''}, extendSheetOpen:false, extendSheetItems:[{value:2,label:'延长 +2 分钟',hint:'追逐时间加 2 分钟并全员广播'},{value:5,label:'延长 +5 分钟',hint:'追逐时间加 5 分钟并全员广播'}], canManage:false, activeMiceCount:0, capturedMiceCount:0, loading:false, devPreview:false, artMode:true,modelMode:false,layerLoading:false,trayExpanded:true,trayDragging:false,trayDragY:0, drawerTab:'team', drawerClosing:false, codeOpen:false, image:'',seconds:0,codeError:'',hasSelf:false,locationText:'等待定位',mapScale:17, layerSheetOpen:false, layerOptions:[], confirmModal:{visible:false,action:'',title:'',content:'',confirmText:'确认',cancelText:'先不',confirmTone:'amber'} },
  onLoad(o={}) { this.devPreview=preview.accepts(o.devPreview);if(o.devPreview && !this.devPreview){this.previewDenied=true;wx.reLaunch({url:'/pages/index/index'});return;}this.previewCase=o.devPreview;this.previewMapId=this.devPreview&&venueCatalog.get(o.mapId)?o.mapId:venueCatalog.DEFAULT_ID;let vibeOn=true;try{if(typeof wx!=='undefined'&&'getStorageSync' in wx&&wx.getStorageSync('vibeOn')===false)vibeOn=false;}catch{}this.setData({...presentation.metrics(),roomId:this.devPreview?'dev-preview-room':o.roomId || wx.getStorageSync('v2RoomId'),devPreview:this.devPreview,artMode:true,vibeOn}); },
  toggleVibe(){const next=!this.data.vibeOn;this.setData({vibeOn:next});if(!this.devPreview){try{if(typeof wx!=='undefined'&&'setStorageSync' in wx)wx.setStorageSync('vibeOn',next);}catch{}try{if(typeof wx!=='undefined'&&typeof wx.showToast==='function')wx.showToast({title:next?'已开启震动提醒':'已关闭震动提醒',icon:'none',duration:1400});}catch{}}if(next)tapHaptic('medium');},
  toggleNightMode(){tapHaptic();const cur=this.data.themeMode||(this.data.nightMode?'night':'day');const next=cur==='day'?'dusk':cur==='dusk'?'night':'day';const patch={themeMode:next,nightMode:next!=='day'};this.setData(patch,()=>this.refreshNativePixels());try{if(typeof wx!=='undefined'&&'setStorageSync' in wx)wx.setStorageSync('sdvTheme',next);}catch{}},
  clearError(){this.errorExpiresAt=0;if(this.data.error)this.setData({error:''});},
  setTransientError(msg){this.errorExpiresAt=Date.now()+4500;this.setData({error:msg});},
  onShow() { if(this.previewDenied)return;if(this._resourceHide){this._resourceHide=false;return;}this.active=true;this.backgroundTracking=false;this.fetching=false;this.lifecycle=(this.lifecycle||0)+1;if(this.data.loading||this.data.supplyBusy)this.setData({loading:false,supplyBusy:false});try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}if(!this._onNetChange&&!this.devPreview&&typeof wx!=='undefined'&&typeof wx.onNetworkStatusChange==='function'){this._onNetChange=res=>{if(res?.isConnected&&this.active&&!this.devPreview){this.reconnectAttempt=0;this.poll();if(!this.socketOpen)this.startSocket();}};wx.onNetworkStatusChange(this._onNetChange);}if(this.devPreview){this.lastSnapshot=null;this.apply(preview.mapSnapshot(this.previewCase,'dev-preview-me',this.previewMapId));if(this.previewCase==='offline')this.setOffline('', '重连中');else this.setData({connection:'界面预览'});return;}if(loc.status){const state=loc.status();this.locationRunning=state.running&&state.roomId===this.data.roomId&&state.matchId===this.data.match?.id;this.onTrackingStatus(this.locationRunning?state:{running:false,mode:'off',backgroundReady:false,notice:state.notice||''});}this.reconnectAttempt=0;if(this.socketOpen&&typeof this.socket?.send==='function'){try{this.socket.send({data:'PING',fail:()=>this.socketDropped(this.socket)});}catch{this.socketDropped(this.socket);}} this.poll(); if(!this.socketOpen)this.startPolling(); this.startSocket(); clearInterval(this.clockTimer); this.clockTimer=setInterval(()=>this.updateClock(),1000); },
  onHide() { if(this.scanning)return;if(venueResources.isBootstrapping?.()||modelResources.isBootstrapping?.()){this._resourceHide=true;return;} this.cleanup(!this.devPreview&&!!loc.canBackground?.(this.data.roomId,this.data.match?.id)); }, onUnload() { this.unloaded=true;this.scanning=false;this._resourceHide=false;loc.setModalOpen?.(false);if(this._onNetChange&&typeof wx!=='undefined'&&typeof wx.offNetworkStatusChange==='function'){try{wx.offNetworkStatusChange(this._onNetChange);}catch{}}this._onNetChange=null;this.cleanup(); },
  cleanup(keepTracking=false) { this.supplyRequest=null;this._confirmCallback=null;if(this.data.supplyBusy||this.data.loading)this.setData({supplyBusy:false,loading:false});this.closeCode();syncKeepAwake(this,false);if(this.noticeTimer){clearTimeout(this.noticeTimer);this.noticeTimer=null;}if(this.data.layerSheetOpen||this.data.confirmModal?.visible||this.data.rulingModal?.visible||this.data.activeNotice)this.setData({layerSheetOpen:false,'confirmModal.visible':false,'rulingModal.visible':false,activeNotice:null});if(this.drawerExitTimer){clearTimeout(this.drawerExitTimer);this.drawerExitTimer=null;}if(this.data.drawer)this.setData({drawer:false,drawerClosing:false});this._sheetStart=null;this._trayGesture=null;if(this.data.trayDragging)this.setData({trayDragging:false,trayDragY:0});this.active=false;this.backgroundTracking=keepTracking;this.pollSerial=(this.pollSerial||0)+1;this.fetching=false;this.setOffline('', '正在连接');clearInterval(this.pollTimer);clearInterval(this.clockTimer);this.pollTimer=null;this.clockTimer=null;if(!keepTracking){clearInterval(this.heartbeatTimer);clearTimeout(this.connectTimer);clearTimeout(this.reconnectTimer);this.heartbeatTimer=null;this.connectTimer=null;this.reconnectTimer=null;const socket=this.socket;this.socket=null;this.socketOpen=false;if(socket)socket.close();if(!this.devPreview)loc.stop();this.locationRunning=false;} },
  dismissFgTip(){this.setData({fgTipDismissed:true});},
  onTrackingStatus(s){this.locationRunning=s.running;if(this.active){this.setData({trackingText:s.mode==='background'?'后台定位已开启':s.mode==='requesting'?'正在申请后台定位':s.running?'仅前台定位':'定位已停止',trackingNotice:s.notice||'',backgroundReady:!!s.backgroundReady,...(s.reason==='BACKGROUND_UNAVAILABLE'?{fgTipDismissed:false}:{})});if(s.quality)this.localQuality=s.quality;this.updateLocationSignal();}if(!s.running&&this.backgroundTracking)this.cleanup();},
  updateLocationSignal(){if(!this.active)return;const m=this.data.match,signal=presentation.locationSignal(this.localQuality||this.snapshotQuality,{offline:this.data.offline,stopped:!!m&&(done(m)||!!this.data.isReferee||['captured','left'].includes(m.myStatus))});if(JSON.stringify(signal)!==JSON.stringify(this.data.locationSignal))this.setData({locationSignal:signal});},
  onLocationError(e){if(!this.active)return;this.localQuality={...this.localQuality,issue:e.code||e.errMsg||e.message||'LOCATION_UNAVAILABLE'};this.updateLocationSignal();},
  startLocation() { if(!this.data.match || done(this.data.match) || !['active','joining'].includes(this.data.match.myStatus) || this.locationRunning)return; this.locationRunning=true;const started=loc.start(this.data.roomId,e=>this.onLocationError(e),{matchId:this.data.match.id,match:this.data.match,background:true,onStatus:s=>this.onTrackingStatus(s),isLiveConnected:()=>this.socketOpen});if(started===false)this.locationRunning=false; },
  retryBackgroundLocation(){if(this.devPreview||!this.active)return;loc.stop();this.locationRunning=false;this.startLocation();},
  openLocationSettings(){if(this.devPreview)return;wx.openSetting({success:r=>{if(this.active&&r.authSetting?.['scope.userLocationBackground'])this.retryBackgroundLocation();}});},
  openSignalCheck(){
    tapHaptic();
    const sig=this.data.locationSignal;
    const status=this.data.trackingText || '等待定位';
    const sigLine=sig?.text ? `${sig.text}${sig.detail?'（'+sig.detail+'）':''}` : '等待信号读数';
    const tip=this.data.trackingNotice || '建议在户外开阔处保持定位与后台位置权限开启';
    this.setData({
      confirmModal:{
        visible:true,
        action:this.devPreview?'':'openLocationSettings',
        title:'定位信号自检',
        content:`定位通道：${status}\n信号精度：${sigLine}\n排查提示：${tip}`,
        confirmText:this.devPreview?'知道了':'定位设置',
        confirmTone:'green'
      }
    });
  },
  startPolling() { if(this.pollTimer) return; this.pollTimer=setInterval(()=>this.poll(),2000); },
  startSocket:liveRoom.startSocket,socketDropped:liveRoom.socketDropped,scheduleReconnect:liveRoom.scheduleReconnect,
  receiveSnapshot(s){if(this.active)this.apply(s);else if(this.backgroundTracking){loc.syncMatch?.(s);if(!loc.canBackground?.(this.data.roomId,this.data.match?.id))this.cleanup();}},
  async poll() { if(!this.active || this.fetching) return;const run=this.pollSerial=(this.pollSerial||0)+1; this.fetching=true; try { const s=await api.room(this.data.roomId);if(this.active&&run===this.pollSerial){this._reauthTried=false;this.apply(s);} } catch(e) {if(run!==this.pollSerial)return; if(this.active && e.code==='UNAUTHENTICATED'){if(!this.devPreview&&!this._reauthTried&&typeof api.session==='function'){this._reauthTried=true;try{await api.session();const s=await api.room(this.data.roomId);if(this.active&&run===this.pollSerial){this._reauthTried=false;this.apply(s);if(!this.socketOpen)this.startSocket();}return;}catch{}}this.cleanup();this.setOffline(e.message,'身份失效');}else if(this.active && e.code==='NOT_MEMBER'){this.cleanup();this.setOffline(e.message,'身份失效');}else if(this.active && this.data.offline && this.socketOpen){this.startPolling();}else if(this.active && !this.socketOpen){if(this.locationRunning){loc.stop();this.locationRunning=false;}if(!this.data.offline)this.setOffline('状态暂不可用：'+e.message,'重连中');} } finally {if(run===this.pollSerial)this.fetching=false; } },
  setOffline(error,connection='重连中'){this.cameraRevision=(this.cameraRevision||0)+1;this.nativeFogKey=null;this.captureFeedback=null;this.closeCode();this.setData({...presentation.project({match:this.data.match,roster:this.data.roster,owner:this.data.owner,isReferee:this.data.isReferee,venue:{mapId:this.data.venueMapId||venueCatalog.DEFAULT_ID}},true),offline:true,...(this.data.drawerTab==='supply'||this.data.drawerTab==='control'?{drawerTab:'team'}:{}),connection,error,clock:'--:--',clockAlert:'',supply:null,supplyError:'',markers:[],circles:[],nativePolygons:[],venuePolygons:[],geoData:{points:[],regions:[]},nearbyCat:false,sharedEnemyCount:0,hasSelf:false,meetingGuideText:'',locationText:'等待重连 · 位置已隐藏',locationSignal:presentation.locationSignal(null,{offline:true}),canEmergencyControl:false,canManage:false,extendSheetOpen:false,'rulingModal.visible':false});},
  processNotices(s){
    const list=Array.isArray(s.notices)?s.notices:[];
    if(!list.length)return;
    const sorted=list.slice().sort((a,b)=>(Number(a.seq)||0)-(Number(b.seq)||0));
    const latest=sorted[sorted.length-1],latestSeq=Number(latest?.seq)||0;
    if(!latestSeq)return;
    if(this.lastNoticeSeq==null){
      this.lastNoticeSeq=latestSeq;
      const now=Number.isFinite(s.serverTime)?s.serverTime:Date.now();
      if(Number.isFinite(latest.at)&&now-latest.at<=12000&&latest.text)this.showNoticeBanner(latest);
      return;
    }
    if(latestSeq>this.lastNoticeSeq){
      this.lastNoticeSeq=latestSeq;
      if(latest.text)this.showNoticeBanner(latest);
    }
  },
  showNoticeBanner(notice){
    if(!this.active||!notice?.text)return;
    if(this.noticeTimer){clearTimeout(this.noticeTimer);this.noticeTimer=null;}
    if(!this.devPreview&&this.data.vibeOn)tapHaptic('light');
    this.setData({activeNotice:{id:notice.id||String(notice.seq),seq:notice.seq,text:notice.text,kind:notice.kind||'system'}});
    this.noticeTimer=setTimeout(()=>{this.noticeTimer=null;if(this.active)this.setData({activeNotice:null});},5200);
  },
  dismissNotice(){if(this.noticeTimer){clearTimeout(this.noticeTimer);this.noticeTimer=null;}if(this.data.activeNotice)this.setData({activeNotice:null});},
  pairDesk(){return require('../../utils/organizer-pair').pair(this,api);},
  syncSteps(){return require('../../utils/organizer-player').syncSteps(this,true);},
  sendOrganizerSos(){return require('../../utils/organizer-player').sos(this,uuid);},
  apply(s) {
    if(!this.active || (!this.devPreview&&s?.roomId&&this.data.roomId&&s.roomId!==this.data.roomId) || s?.viewerId&&s.viewerId!==wx.getStorageSync('v2UserId') || !(s?.match?shouldApply:shouldApplyRoom)(this.lastSnapshot,s)) return;
    if(!this.devPreview){loc.syncMatch?.(s);if(s?.venue)loc.setDevtoolsAnchor?.(s.venue);}
    if(s?.match?.id&&this._stepMatch===s.match.id)require('../../utils/organizer-player').syncSteps(this);
    if(!s.match){this.lastSnapshot={roomId:s.roomId,viewerId:s.viewerId,version:s.version,serverTime:s.serverTime};this.nativeFogKey=null;this.closeCode();syncKeepAwake(this,false);if(this.locationRunning&&!this.devPreview)loc.stop();this.locationRunning=false;this.setData({supply:null,supplyError:'',markers:[],circles:[],nativePolygons:[],venuePolygons:[],hasSelf:false,meetingGuideText:'',clockAlert:'',mapCalibration:null,geoData:{points:[],regions:[]},match:null,nearbyCat:false,sharedEnemyCount:0,error:'活动尚未开始，请返回准备房间',canScan:false,canShowCode:false,canResume:false,canReplay:false,canEmergencyControl:false});return;}
    if(this.data.match?.id && this.data.match.id!==s.match.id){this.closeCode();this.cameraTouched=false;this.setData({extendSheetOpen:false,'rulingModal.visible':false});}
    if(this.data.match?.id!==s.match.id){this.cameraRevision=(this.cameraRevision||0)+1;this.hasCenter=false;this.initialMapFocus=null;this.nativeFogKey=null;this.supplyRetry=null;this.supplyRequest=null;this.setData({supplyBusy:false,supplyError:''});this.localQuality=null;this.snapshotQuality=null;this.seenEventSeq=null;this.lastNoticeSeq=null;this.lastVibeAlert='';this.lastTickAlertSec=-1;this.errorExpiresAt=0;}
    this.lastSnapshot={roomId:s.roomId,viewerId:s.viewerId,version:s.version,serverTime:s.serverTime,match:{id:s.match.id}};
    const m=s.match,isReferee=!!s.isReferee,godView=!!(isReferee&&s.godView),myId=this.devPreview?'dev-preview-me':wx.getStorageSync('v2UserId'),visible=Array.isArray(s.visiblePositions)?s.visiblePositions:[],mine=isReferee?null:visible.find(p=>p.id===myId);
    if(this.qualityViewer!==myId){this.qualityViewer=myId;this.localQuality=null;this.snapshotQuality=null;}
    if(mine&&Number.isFinite(mine.receivedAt)&&Number.isFinite(s.serverTime))this.snapshotQuality={accuracy:mine.accuracy,at:Date.now()-Math.max(0,s.serverTime-mine.receivedAt),issue:'',accepted:true};
    const rosterById=new Map(s.roster.map(member=>[member.id,member]));
    const sourcePoints=godView&&Array.isArray(s.allPositions)
      ? s.allPositions.filter(p=>p&&Number.isFinite(p.lat)&&Number.isFinite(p.lng))
      : visible;
    const geoPoints=[],markers=[];
    for(const [index,p] of sourcePoints.entries()){
      const member=rosterById.get(p.id);
      const style=godView?refPointStyle(p):pointStyle(p,myId);
      const nick=member?.nickname||p.nickname||'成员';
      const suffix=member?.simulated?' · 测试模拟':'';
      const label=style.label+suffix;
      const badge=style.tone==='ally'?nick.slice(0,8)+suffix:label;
      geoPoints.push({lat:p.lat,lng:p.lng,tone:style.tone,label});
      markers.push({id:index+1,latitude:p.lat,longitude:p.lng,title:nick+suffix,...mapMarkers.sprite(style.tone),callout:mapMarkers.callout(style.tone,badge)});
    }
    markers.push({id:1000,latitude:s.venue.lat,longitude:s.venue.lng,...mapMarkers.sprite('venue'),callout:mapMarkers.callout('venue','集合点')});
    geoPoints.push({...s.venue,label:'集合点',tone:'venue'});
    this.venueCenter=s.venue;
    const circles=(s.intel||[]).map(p=>({latitude:p.cellLat,longitude:p.cellLng,radius:p.radiusM,color:'#E27B20CC',fillColor:'#F4A2362E',strokeWidth:2}));
    const supply=isReferee?null:this.dataSupply(s.supply,m);
    if(supply?.zone)circles.push({latitude:supply.zone.lat,longitude:supply.zone.lng,radius:supply.zone.radiusM,color:'#12766EFF',fillColor:'#21AB9C38',strokeWidth:3});
    if(!s.venue.boundary&&Number.isFinite(s.venue.radiusM))circles.unshift({latitude:s.venue.lat,longitude:s.venue.lng,radius:s.venue.radiusM,color:'#3F8634CC',fillColor:'#7AC45C20',strokeWidth:2});
    const venuePolygons=s.venue.boundary?[{points:s.venue.boundary.map(p=>({latitude:p.lat,longitude:p.lng})),strokeWidth:3,strokeColor:'#3F8634',fillColor:'#7AC45C26'}]:[];
    const hasSelf=!isReferee && !!mine && m.myStatus==='active' && !done(m);
    const vision=isReferee?null:fog.coverage(s,myId);
    if(vision?.centers.length && mine){
      const {radiusM,centers}=vision;
      circles.push({latitude:mine.lat,longitude:mine.lng,radius:radiusM,color:m.myRole==='cat'?'#E87F2480':'#4A943B80',fillColor:'#00000000',strokeWidth:2});
      const clouds=buildFogClouds(mine.lat,mine.lng,radiusM).filter(cloud=>centers.every(center=>
        venueGeometry.outsideDistance({...center,radiusM},{lat:cloud.latitude,lng:cloud.longitude})>0));
      markers.push(...clouds);
    }
    const locationText=isReferee?'裁判上帝视角 · 全场监控':hasSelf?'本人 · '+(Number.isFinite(mine.accuracy)?'精度约'+Math.round(mine.accuracy)+'米':'已定位'):m.myStatus==='joining'?'补入'+(m.myRole==='cat'?'猫队':'鼠队')+' · 正在定位':m.myStatus==='left'?'本场退出 · 仅公开状态':m.myStatus==='captured'?'已核验 · 仅公开位置':m.phase==='PAUSED'?'已暂停 · 等待重新定位':'等待本人定位';
    const firstCenter=this.hasCenter||this.cameraTouched?{}:{latitude:mine?.lat??s.venue.lat,longitude:mine?.lng??s.venue.lng};
    this.hasCenter=true;
    const pauseReasonText={host:'组织者暂停',referee:'裁判暂停，请原地等待',emergency:'成员紧急暂停',lost_position:'定位或连接失联',outside_venue:'超出活动范围',server_restart:'服务重启，等待重新定位',leave:'有成员退出'}[m.pauseReason] || '等待组织者确认';
    const image=venueCatalog.get(s.venue.mapId||venueCatalog.DEFAULT_ID),mapCompatible=!!image&&(!s.mapRevision||s.mapRevision===image.sha256);const requireNative=!mapCompatible||image?.nativeOnly;
    if(requireNative&&(this.data.artMode||this.data.modelMode))this.setData({artMode:false,modelMode:false});
    const nativePatch=requireNative||(!this.data.artMode&&!this.data.modelMode)?this.nativeFogPatch(vision,venuePolygons,firstCenter):{};
    const projected=presentation.project(s);if(!projected.canScan||this.captureFeedback?.matchId!==m.id)this.captureFeedback=null;if(!projected.canShowCode)this.closeCode();
    const events=(s.events||[]).map(e=>({...e,timeText:presentation.eventTime(e.at),label:eventLabel(e)}));
    const maxSeq=events.reduce((acc,e)=>Math.max(acc,Number(e.seq)||0),0);
    let unreadEvents=0;
    if(this.seenEventSeq==null||this.data.drawer){this.seenEventSeq=maxSeq;}else{unreadEvents=events.filter(e=>(Number(e.seq)||0)>this.seenEventSeq).length;}
    const meetingGuideText=(!done(m)&&!isReferee&&mine&&s.venue)?meetingGuide(mine,s.venue):'';
    const participants=(s.roster||[]).filter(p=>!p.isReferee);
    const totalParticipants=Number.isFinite(s.totalParticipants)?s.totalParticipants:participants.length;
    const onlineCount=Number.isFinite(s.onlineCount)?s.onlineCount:participants.filter(p=>p.presence==='online').length;
    const canManage=!!(isReferee||s.owner);
    const activeMiceCount=(projected.mice||[]).filter(p=>p.status==='active'||p.status==='joining').length;
    const capturedMiceCount=(projected.mice||[]).filter(p=>p.status==='captured').length;
    const phaseMap={HIDING:'准备阶段',CHASING:'进行中',PAUSED:'已暂停',FINISHED:'已结束',CANCELLED:'已取消'};
    const phaseText=isReferee?(phaseMap[m.phase]||'控场中'):(m.myStatus==='joining'?'正在入场':m.myStatus==='left'?'本场退出':m.myStatus==='captured' && !done(m)?'已核验':phaseMap[m.phase]);
    this.setData({...projected,organizerRole:s.organizerRole||null,isReferee,canManage,activeMiceCount,capturedMiceCount,godView,onlineCount,totalParticipants,supply,...((!supply&&this.data.drawerTab==='supply')||(!projected.canEmergencyControl&&this.data.drawerTab==='control')?{drawerTab:'team',supplyError:''}:{}),mouseTeamVision:!!m.settings?.mouseTeamVision,sharedEnemyCount:visible.filter(p=>p.relation==='enemy'&&p.visibility==='team').length,mapCompatible,hasSelf,locationText,meetingGuideText,match:m,roster:s.roster,events,unreadEvents,owner:s.owner,version:s.version,mapCalibration:s.mapCalibration||null,geoData:{vision,supplyZone:supply?.zone||null,boundary:venueGeometry.outline(s.venue),points:geoPoints,regions:(s.intel||[]).map(p=>({lat:p.cellLat,lng:p.cellLng,radiusM:p.radiusM}))},markers,circles,venuePolygons,nearbyCat:!!s.nearbyCat,offline:false,...firstCenter,...nativePatch,roleText:isReferee?'裁判控场':(m.myRole==='cat'?'猫队':'鼠队'),phaseText,pauseReasonText,connection:this.socketOpen?'实时连接':'轮询同步',error:this.captureFeedback?.message||''},()=>this.onMapReady());
    this.processNotices(s);
    if(!this.devPreview&&this.data.vibeOn){const alertKey=(s.nearbyCat?'near:':'')+m.captured+':'+m.phase;if(this.lastVibeAlert&&this.lastVibeAlert!==alertKey&&((!this.lastVibeNear&&s.nearbyCat)||m.captured>(this.lastVibeCaptured||0)||(m.phase==='PAUSED'&&this.lastVibePhase!=='PAUSED'))){tapHaptic('heavy');}this.lastVibeAlert=alertKey;this.lastVibeNear=!!s.nearbyCat;this.lastVibeCaptured=m.captured;this.lastVibePhase=m.phase;}
    this.serverRemaining=m.remainingMs; this.syncedAt=Date.now(); this.updateClock();
    if(this.devPreview)return;
    if(done(m)&&m.id&&typeof wx!=='undefined'&&'getStorageSync' in wx&&'setStorageSync' in wx){
      try{
        const viewerId=s.viewerId||wx.getStorageSync('v2UserId')||'';
        const raw=wx.getStorageSync('v2MatchHistory');
        const list=(Array.isArray(raw)?raw:[]).filter(x=>x&&typeof x==='object');
        const prevEntry=list.find(x=>x.matchId===m.id&&(!x.viewerId||x.viewerId===viewerId));
        const endedAt=prevEntry&&Number.isFinite(prevEntry.endedAt)?prevEntry.endedAt:(Number.isFinite(m.endedAt)?m.endedAt:Number.isFinite(s.serverTime)?s.serverTime:Date.now());
        const entry={matchId:m.id,viewerId,roomId:this.data.roomId,venueName:image?.label||'活动场地',mapId:s.venue?.mapId||venueCatalog.DEFAULT_ID,nativeOnly:!!image?.nativeOnly,myRole:m.myRole,myStatus:m.myStatus,outcome:m.outcome||(m.phase==='CANCELLED'?'cancelled':'finished'),captured:m.captured||0,myTeamCaptured:m.myRole==='cat'?(m.captured||0):0,target:m.target||0,totalPlayers:(s.roster||[]).length,owner:!!s.owner,trackVersion:m.trackVersion||'',endedAt};
        wx.setStorageSync('v2MatchHistory',[entry,...list.filter(x=>!(x.matchId===entry.matchId&&(!x.viewerId||x.viewerId===viewerId)))].slice(0,30));
      }catch{}
    }
    syncKeepAwake(this,!done(m)&&['HIDING','CHASING'].includes(m.phase));
    if(loc.status){const state=loc.status();if(state.roomId!==this.data.roomId||state.matchId!==m.id)this.locationRunning=false;}
    if(done(m) || isReferee || ['captured','left'].includes(m.myStatus)) { loc.stop(); this.locationRunning=false; } else this.startLocation();
    if(!this.devPreview&&projected.canScan&&this.pendingCapture&&!this.captureFeedback&&!this.submittingCapture&&!this.data.loading)this.submitCapture();
  },
  updateClock() { this.updateLocationSignal();if(!this.data.match || this.data.offline) return; const ms=this.data.match.phase==='PAUSED'?this.serverRemaining:Math.max(0,this.serverRemaining-(Date.now()-this.syncedAt)); const sec=Math.ceil(ms/1000); const clock=String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0'); const phase=this.data.match.phase; const clockAlert=(phase==='HIDING'||phase==='CHASING')&&sec>0&&sec<=10?(sec<=3?'urgent':'warn'):''; const patch={clock}; if(clockAlert!==(this.data.clockAlert||''))patch.clockAlert=clockAlert; if(this.data.error&&this.errorExpiresAt&&Date.now()>=this.errorExpiresAt){this.errorExpiresAt=0;patch.error='';} this.setData(patch); if(!this.devPreview&&this.data.vibeOn&&sec>0&&sec!==this.lastTickAlertSec&&((phase==='HIDING'&&sec<=3)||(phase==='CHASING'&&(sec===10||sec<=3)))){this.lastTickAlertSec=sec;tapHaptic(sec<=3?'medium':'light');} },
  toggleDrawer(e) { if(this.data.drawer){this.closeDrawer();return;}this.openDrawer(e); },
  openDrawer(e) { tapHaptic();this.closeCode();if(this.drawerExitTimer){clearTimeout(this.drawerExitTimer);this.drawerExitTimer=null;}this.seenEventSeq=(this.data.events||[]).reduce((a,ev)=>Math.max(a,Number(ev.seq)||0),this.seenEventSeq||0);this.setData({drawer:true,drawerClosing:false,unreadEvents:0,drawerTab:e?.currentTarget?.dataset?.tab || 'team'}); },
  selectDrawerTab(e){this.setData({drawerTab:e.currentTarget.dataset.tab});},
  closeDrawer() { if(!this.data.drawer || this.data.drawerClosing)return;this._sheetStart=null;this.setData({drawerClosing:true});this.drawerExitTimer=setTimeout(()=>{this.drawerExitTimer=null;if(this.active&&this.data.drawerClosing)this.setData({drawer:false,drawerClosing:false});},220); },
  drawerAnimationEnd(e){if(e?.detail?.animationName && e.detail.animationName!=='sheetExit')return;if(this.data.drawerClosing){if(this.drawerExitTimer){clearTimeout(this.drawerExitTimer);this.drawerExitTimer=null;}this.setData({drawer:false,drawerClosing:false});}},
  sheetTouchStart(e){this._sheetStart=e.touches?.length===1?e.touches[0]:null;},
  sheetTouchEnd(e){const a=this._sheetStart,b=e.changedTouches?.[0];this._sheetStart=null;if(a&&b&&b.clientY-a.clientY>50&&Math.abs(b.clientX-a.clientX)<60)this.closeDrawer();},
  toggleTray(){if(Date.now()<(this._traySuppressUntil||0))return;this.setData({trayExpanded:!this.data.trayExpanded,trayDragging:false,trayDragY:0});},
  trayTouchStart(e){this._trayGesture=e.touches?.length===1?{x:e.touches[0].clientX,y:e.touches[0].clientY,dy:0,expanded:this.data.trayExpanded}:null;},
  trayTouchMove(e){const g=this._trayGesture;if(!g)return;if(e.touches?.length!==1){this.trayTouchCancel();return;}const t=e.touches[0],dy=t.clientY-g.y;if(Math.abs(t.clientX-g.x)>Math.max(24,Math.abs(dy))){this.trayTouchCancel();return;}g.dy=dy;if(g.expanded&&dy>6)this.setData({trayDragging:true,trayDragY:Math.min(220,dy)});},
  trayTouchEnd(){const g=this._trayGesture;this._trayGesture=null;if(!g)return;const moved=Math.abs(g.dy)>8;if(moved)this._traySuppressUntil=Date.now()+350;this.setData({trayExpanded:g.expanded?g.dy<36:g.dy< -28,trayDragging:false,trayDragY:0});},
  trayTouchCancel(){this._traySuppressUntil=Date.now()+350;this._trayGesture=null;this.setData({trayDragging:false,trayDragY:0});},
  toggleMapMode() {
    if(this.data.layerLoading)return;
    tapHaptic();
    if(this.data.venueMapId!=='seu-jiulonghu-v1'){this.selectMapLayer(this.data.artMode?'native':'art');return;}
    this.setData({
      layerSheetOpen:true,
      layerOptions:[
        {id:'art',label:'像素场地地图',hint:'星露谷风格导览底图',active:!!this.data.artMode},
        {id:'native',label:'微信实时地图',hint:'标准地理底图与精准范围',active:!this.data.artMode&&!this.data.modelMode},
        {id:'model',label:'3D 校园体量图',hint:'三维建筑参考视角',active:!!this.data.modelMode}
      ]
    });
  },
  closeLayerSheet(){this.setData({layerSheetOpen:false});},
  onSelectLayer(e){const id=e.detail?.id;this.closeLayerSheet();if(id)this.selectMapLayer(id);},
  async selectMapLayer(layer){if(venueCatalog.get(this.data.venueMapId)?.nativeOnly&&layer!=='native')return;if(!['art','native','model'].includes(layer)||this.data.layerLoading)return;const id=this.data.venueMapId;if(layer!=='native'&&this.data.mapCompatible===false){this.setTransientError('地图版本不一致，请更新小程序；当前使用实时地图');return;}if(layer==='model'&&id!=='seu-jiulonghu-v1')return;if(layer!=='model'){this.cameraRevision=(this.cameraRevision||0)+1;this.setData({artMode:layer==='art',modelMode:false,error:'',...(layer==='native'?this.nativeFogPatch(this.data.geoData?.vision,this.data.venuePolygons):this.clearNativeFog())});return;}this.setData({layerLoading:true,error:''});try{if(layer==='model')await modelResources.ensure();if(this.unloaded||this.data.venueMapId!==id)return;this.cameraRevision=(this.cameraRevision||0)+1;this.setData({artMode:layer==='art',modelMode:layer==='model',...this.clearNativeFog()});}catch(e){if(this.active)this.setTransientError(e.message);}finally{if(!this.unloaded)this.setData({layerLoading:false});}},
  openVenue() { if(this.data.devPreview)wx.navigateTo({url:'/pages/venue/venue?mapId='+encodeURIComponent(this.data.venueMapId||venueCatalog.DEFAULT_ID)}); },
  locateSelf(){
    if(this.data.isReferee){
      tapHaptic();
      if(this.data.artMode||this.data.modelMode){
        mapCamera.manual(this);
        this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt')?.reset?.();
      }else if(this.venueCenter)mapCamera.locate(this,this.venueCenter,'gameMap',wx);
      return;
    }
    tapHaptic();if(!this.data.hasSelf){this.setTransientError(this.data.offline?'连接恢复后可重新定位':'尚无可用的本人位置，请检查定位权限并等待同步');return;}if(this.data.artMode||this.data.modelMode){mapCamera.manual(this);if(!this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt')?.focusSelf())this.setTransientError('本人位置超出此图参考或地图尚未就绪，请切换实时地图。');else this.clearError();return;}const p=this.data.geoData.points.find(p=>p.tone==='self');if(p)mapCamera.locate(this,p,'gameMap',wx);},
  onMapRegion(e){mapCamera.recordGesture(this,e,'gameMap',wx);},
  ignoreTouch() {},
  showCode() {
    if(!this.data.canShowCode || this.data.offline || this.data.codeOpen)return;
    this.setData({drawer:false,drawerClosing:false,codeOpen:true,image:'',seconds:this.devPreview?15:0,codeError:''});
    this.lifecycle=(this.lifecycle||0)+1;this.expiresAt=0;this.nextRetryAt=0;
    if(this.devPreview)return;
    boostBrightness(this);
    this.refresh();this.proofTimer=setInterval(()=>{if(!this.active || !this.data.codeOpen)return;const seconds=Math.max(0,Math.ceil(((this.expiresAt||0)-Date.now())/1000));this.setData({seconds});if(seconds<=2 && Date.now()>=(this.nextRetryAt||0))this.refresh();},1000);
  },
  refresh:proof.refresh, removeImage:proof.removeImage,
  stopProof(){this.closeCode();},
  closeCode(){restoreBrightness(this);if(this.proofTimer){clearInterval(this.proofTimer);this.proofTimer=null;}this.lifecycle=(this.lifecycle||0)+1;this.expiresAt=0;this.removeImage(this.imagePath);this.imagePath=null;const clearErr=/^无法生成抓捕码：/.test(this.data.error||'');if(this.data.codeOpen||this.data.image||clearErr)this.setData({codeOpen:false,image:'',seconds:0,codeError:'',...(clearErr?{error:''}:{})});},
  scan:captureFlow.scan,retryCapture:captureFlow.retryCapture,submitCapture:captureFlow.submitCapture,
  async pause() { if(this.devPreview || !this.data.owner || this.data.offline || this.data.loading)return;this.setData({loading:true});try { await api.pause(this.data.roomId,'host'); await this.poll(); } catch(e) {this.setData({error:e.message});} finally {this.setData({loading:false});} },
  async emergency() { if(this.devPreview || this.data.loading)return;this.setData({loading:true});try { await api.pause(this.data.roomId,'emergency'); await this.poll(); } catch(e) {this.setData({error:e.message});} finally {this.setData({loading:false});} },
  promptEmergency() {
    if(this.devPreview)return;
    this.setData({confirmModal:{visible:true,action:'emergency',title:'触发紧急暂停？',content:'全体成员的活动计时将立即暂停，并收到原地等待提示。',confirmText:'立即暂停',confirmTone:'red'}});
  },
  openEmergencyControl(){if(!this.data.canEmergencyControl)return;this.openDrawer({currentTarget:{dataset:{tab:'control'}}});},
  closeEmergencyControl(){this.closeDrawer();},
  async confirmBecomeReferee(){
    if(this.devPreview||!this.data.canEmergencyControl||this.data.loading)return;
    tapHaptic('medium');
    this.setData({loading:true});
    this.closeDrawer();
    try{
      const snap=await api.becomeReferee(this.data.roomId);
      if(snap&&snap.match)this.apply(snap);
      else await this.poll();
    }catch(e){this.setTransientError('转裁判失败：'+e.message);}
    finally{if(this.active)this.setData({loading:false});}
  },
  async emergencyFromModal(){this.closeDrawer();await this.emergency();},
  async sendBroadcast(e){
    const preset=e?.currentTarget?.dataset?.preset;
    if(!preset||this.devPreview||!this.data.canManage||this.data.offline||this.data.loading)return;
    tapHaptic('medium');
    this.setData({loading:true});
    if(this.data.drawer&&this.data.drawerTab==='control')this.closeDrawer();
    try{
      const snap=await api.broadcast(this.data.roomId,{matchId:this.data.match.id,commandId:uuid(),preset});
      if(snap&&snap.match)this.apply(snap);
      else await this.poll();
    }catch(e){this.setTransientError('发送指令失败：'+e.message);}
    finally{if(this.active)this.setData({loading:false});}
  },
  async quickExtend(e){
    const minutes=Number(e?.currentTarget?.dataset?.minutes);
    if((minutes!==2&&minutes!==5)||this.devPreview||!this.data.canManage||this.data.offline||this.data.loading)return;
    const m=this.data.match;
    if(!m||(m.phase!=='CHASING'&&!(m.phase==='PAUSED'&&m.resumePhase==='CHASING')))return;
    tapHaptic('medium');
    this.setData({loading:true});
    if(this.data.drawer&&this.data.drawerTab==='control')this.closeDrawer();
    try{
      const snap=await api.extendTime(this.data.roomId,{matchId:this.data.match.id,commandId:uuid(),minutes});
      if(snap&&snap.match)this.apply(snap);
      else await this.poll();
    }catch(err){this.setTransientError('加时失败：'+err.message);}
    finally{if(this.active)this.setData({loading:false});}
  },
  openExtendSheet(){
    if(!this.data.canManage||this.data.offline||this.data.loading)return;
    const m=this.data.match;
    if(!m||(m.phase!=='CHASING'&&!(m.phase==='PAUSED'&&m.resumePhase==='CHASING')))return;
    tapHaptic();
    this.setData({extendSheetOpen:true});
  },
  closeExtendSheet(){if(this.data.extendSheetOpen)this.setData({extendSheetOpen:false});},
  async onSelectExtend(e){
    const minutes=Number(e?.detail?.item?.value);
    this.closeExtendSheet();
    if((minutes!==2&&minutes!==5)||this.devPreview||!this.data.canManage||this.data.offline||this.data.loading)return;
    tapHaptic('medium');
    this.setData({loading:true});
    try{
      const snap=await api.extendTime(this.data.roomId,{matchId:this.data.match.id,commandId:uuid(),minutes});
      if(snap&&snap.match)this.apply(snap);
      else await this.poll();
    }catch(err){this.setTransientError('加时失败：'+err.message);}
    finally{if(this.active)this.setData({loading:false});}
  },
  openRulingModal(e){
    if(!this.data.canManage||this.data.terminal||this.data.offline)return;
    const d=e?.currentTarget?.dataset||{};
    if(!d.id)return;
    tapHaptic();
    this.setData({rulingModal:{visible:true,playerId:d.id,nickname:d.nickname||'成员',role:d.role||'mouse',status:d.status||'active'}});
  },
  closeRulingModal(){if(this.data.rulingModal?.visible)this.setData({'rulingModal.visible':false});},
  async submitRuling(e){
    const action=e?.currentTarget?.dataset?.action,playerId=this.data.rulingModal?.playerId;
    if(!action||!playerId||this.devPreview||!this.data.canManage||this.data.offline||this.data.loading)return;
    tapHaptic('medium');
    this.setData({loading:true,'rulingModal.visible':false});
    try{
      const snap=await api.ruling(this.data.roomId,{matchId:this.data.match.id,commandId:uuid(),playerId,action});
      if(snap&&snap.match)this.apply(snap);
      else await this.poll();
    }catch(e){this.setTransientError('裁决失败：'+e.message);}
    finally{if(this.active)this.setData({loading:false});}
  },
  async resume() { if(this.devPreview || !this.data.canResume || this.data.loading)return;this.setData({loading:true,...(this.data.error?{error:''}:{})});if(this.data.drawer&&this.data.drawerTab==='control')this.closeDrawer();try { if(!this.data.isReferee&&this.data.match?.myStatus==='active')await loc.once(this.data.roomId); await api.resume(this.data.roomId); await this.poll(); } catch(e) {this.setData({error:'恢复失败：'+e.message});} finally {this.setData({loading:false});} },
  async cancel() {
    if(this.devPreview || !this.data.owner || this.data.offline || this.data.match?.phase!=='PAUSED')return;
    this.setData({confirmModal:{visible:true,action:'cancel',title:'取消本场活动？',content:'取消后不记完成状态，已有记录和轨迹将保留归档。',confirmText:'确认取消',cancelText:'先不',confirmTone:'red'}});
  },
  async leave() {
    if(done(this.data.match) && !this.data.devPreview){this.goHome();return;}
    if(this.devPreview){this.backToDev();return;}
    this.setData({confirmModal:{visible:true,action:'leave',title:'退出本场活动？',content:'退出后会触发活动暂停，请提前告知组织者。',confirmText:'确认退出',cancelText:'先不',confirmTone:'amber'}});
  },
  openPairModal(opts={}){
    this._confirmCallback=typeof opts.onConfirm==='function'?opts.onConfirm:null;
    this.setData({confirmModal:{visible:true,action:'callback',title:opts.title||'工作台配对码',content:opts.content||'',confirmText:opts.confirmText||'复制',cancelText:opts.cancelText||'关闭',confirmTone:opts.confirmTone||'green'}});
  },
  openSosModal(opts={}){
    this._confirmCallback=typeof opts.onConfirm==='function'?opts.onConfirm:null;
    this.setData({confirmModal:{visible:true,action:'callback',title:opts.title||'向本场主持人求助？',content:opts.content||'主持人将看到你的求助和最近有效定位。',confirmText:opts.confirmText||'发出求助',cancelText:opts.cancelText||'先不',confirmTone:opts.confirmTone||'red'}});
  },
  closeConfirmModal(){this._confirmCallback=null;if(this.data.confirmModal?.visible)this.setData({'confirmModal.visible':false});},
  async onConfirmModal(){
    const action=this.data.confirmModal?.action,cb=this._confirmCallback;
    this.closeConfirmModal();
    if(action==='callback'&&cb){await cb();}
    else if(action==='cancel'){if(this.data.loading)return;this.setData({loading:true});try{await api.cancel(this.data.roomId);await this.poll();}catch(e){this.setData({error:e.message});}finally{this.setData({loading:false});}}
    else if(action==='leave'){if(this.data.loading)return;this.setData({loading:true});try{await api.leave(this.data.roomId);if(typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}this.cleanup();wx.reLaunch({url:'/pages/index/index'});}catch(e){this.setData({error:e.message});}finally{if(this.active)this.setData({loading:false});}}
    else if(action==='emergency'){await this.emergency();}
    else if(action==='openLocationSettings'){this.openLocationSettings();}
  },
  backToDev(){if(this.devPreview)wx.reLaunch({url:'/pages/dev/dev'});},
  backToRoom(){if(this.data.roomId){this.cleanup();wx.redirectTo({url:'/pages/room/room?roomId='+encodeURIComponent(this.data.roomId)});}else this.goHome();},
  goHome() { this.cleanup(); if(this.devPreview)this.backToDev();else wx.reLaunch({url:'/pages/index/index'}); },
  openTracks(e){if(this.devPreview||this.data.offline||!done(this.data.match)||this.data.match.trackVersion!=='tracks-v1')return;const scope=e?.currentTarget?.dataset?.scope==='all'?'all':'self';if(scope==='all'&&!this.data.owner)return;wx.navigateTo({url:'/room-tools/pages/tracks/tracks?matchId='+encodeURIComponent(this.data.match.id)+'&scope='+scope});},
  replay() { if(!this.data.canReplay)return;wx.redirectTo({url:this.devPreview?'/pages/room/room?devPreview=ready':'/pages/room/room?roomId='+encodeURIComponent(this.data.roomId)}); }
});
function uuid() { return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:(r&3|8)).toString(16);}); }
