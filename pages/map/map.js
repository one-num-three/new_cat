const presentation=require('../../utils/presentation');
const liveRoom=require('../../utils/room-live').create(require('../../utils/v2'),wx,{setInterval:(f,t)=>setInterval(f,t),clearInterval:id=>clearInterval(id),setTimeout:(f,t)=>setTimeout(f,t),clearTimeout:id=>clearTimeout(id)});
const fog=require('../../utils/vision-fog');
const mapCamera=require('../../utils/native-map-camera');
const mapMarkers=require('../../utils/map-markers');
const playFit=require('../../utils/play-camera-fit');
const playBoundary=require('../../utils/play-boundary');
const venueCatalog=require('../../utils/venue-catalog');
const venueResources=require('../../utils/venue-resources');
const venueGeometry=require('../../utils/venue-boundary');
const modelResources=require('../../utils/model-resources');
const api = require('../../utils/v2'); const loc = require('../../utils/location-v2'); const {shouldApply,shouldApplyRoom}=require('../../utils/snapshot-v2'); const preview=require('../../utils/dev-preview');
const proof=require('../../utils/capture-proof').create(api,wx);
const captureFlow=require('../../utils/capture-flow').create(api,loc,wx);
const done = m => m && (m.phase==='FINISHED' || m.phase==='CANCELLED');
const tapHaptic=(type='light')=>{try{if(typeof wx!=='undefined'&&'vibrateShort' in wx)wx.vibrateShort({type});}catch{}};
const CAT_WARNING_M=100, CAT_FOCUS_M=50;
function nearestVisibleCat(own,positions){
  let nearest=null;
  for(const cat of positions||[]){
    if(!cat?.id||cat.role!=='cat'||cat.relation!=='enemy'||cat.stale||cat.masked||['captured','left','joining'].includes(cat.status))continue;
    const metres=mapMarkers.board.distance(own,cat);
    if(metres!==null&&(!nearest||metres<nearest.metres))nearest={cat,metres};
  }
  return nearest;
}
function boostBrightness(ctx){presentation.boostBrightness?.(ctx);}
function restoreBrightness(ctx){presentation.restoreBrightness?.(ctx);}
function syncKeepAwake(ctx,on){const v=!!on;if(ctx._keepAwake===v)return;ctx._keepAwake=v;if(typeof wx!=='undefined'&&'setKeepScreenOn' in wx){try{wx.setKeepScreenOn({keepScreenOn:v});}catch{}}}
function meetingGuide(a,b){
  const d=mapMarkers.board.distance(a,b);
  if(d==null)return '';
  const text=mapMarkers.board.metres(d);
  return d<10?text:text+' '+['北','东北','东','东南','南','西南','西','西北'][Math.round(mapMarkers.board.bearing(a,b)/45)%8];
}
function eventLabel(e){
  const p=e.payload||{};
  if(e.kind==='CAPTURE')return '现场核验 · 猫队 +'+(p.points||1)+' 分';
  if(e.kind==='RULE_CHANGE' && p.after)return '规则第 '+p.after.revision+' 版 · 目标 '+p.after.target+'，每次抓捕 '+p.after.capturePoints+' 分';
  if(e.kind==='RULING' && p.action)return p.action==='remove'?'裁判移出成员':'裁判调整成员身份';
  if(e.kind==='RULING')return '裁判记录 · '+(p.team==='cat'?'猫队':'鼠队')+' '+(p.delta>0?'+':'')+p.delta+' 分';
  if(e.kind==='EXTEND')return (p.minutes??0)<0?'缩短追逐时间':'延长追逐时间';
  if(e.kind==='LEAVE'&&p.reason==='timeout')return '成员失联超时自动移出';
  return {BROADCAST:'裁判广播',BECOME_REFEREE:'房主转为场外裁判',JOIN:'新成员补入',JOIN_READY:'补入定位完成',JOIN_EXPIRED:'入场定位超时',LEAVE:'成员退出',RESULT:'场次汇总',PAUSE:'活动暂停',RESUME:'活动恢复',CHASING:'开始行动',START:'开始准备'}[e.kind]||'活动动态';
}
Page({
  dataSupply(s,m){return mapMarkers.items.inventory(s,m);},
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
  focusSupply(){
    const z=this.data.geoData?.supplyZone;if(!z||this.data.offline)return;
    this.closeDrawer();mapCamera.manual(this);this.hasCenter=true;
    const target={mapScale:17,latitude:z.lat,longitude:z.lng};
    if(!this.data.artMode&&!this.data.modelMode){mapCamera.setView(this,target);return;}
    if(this.selectComponent?.(this.data.modelMode?'.campusModel':'.venueArt')?.focusPoint?.('supply'))return;
    this.nativeViewport=null;
    this.setData({artMode:false,modelMode:false,...target,...this.nativeFogPatch(this.data.geoData?.vision,this.data.venuePolygons,target)});
  },
  remeasureVenue() { if(this.active)this.selectComponent('.venueArt')?.remeasure(); },
  resetBoard(){
    mapCamera.cancelRegionRead(this);
    this.stopMapEntry();
    this.pinHistory=null;
    this.encounterTarget=null;this.noCatsSince=null;
    this.itemSession=null;
    this.boardCourse=null;this.boardOrdinals=new Map();this.seenPieces=null;this.nativePieces=null;
  },
  openBoardCard(e){
    if(!this.active||this.data.offline||this.data.terminal)return;
    const id=Number(e.detail?.markerId??e.markerId);
    const keys=e.detail?.keys||this.nativePieces?.groups.find(g=>g.id===id)?.hitKeys;
    this.setData({pieceCard:mapMarkers.board.card(this.data.geoData?.points||[],keys)});
  },
  closeBoardCard(){if(this.data.pieceCard)this.setData({pieceCard:null});},
  nextBoardCard(){
    const c=this.data.pieceCard;
    if(c?.keys.length>1)this.setData({pieceCard:mapMarkers.board.card(this.data.geoData.points,c.keys,c.keys[(c.index+1)%c.keys.length])});
  },
  nativePiecesAt(points,scale,now,effect=this.data.geoData?.itemEffect){
    this.nativePieces=mapMarkers.board.native(points,scale,now,this.seenPieces);
    return mapMarkers.items.native(this.nativePieces,effect);
  },
  animateNativePieces(now){
    const effect=mapMarkers.items.frame(this.itemSession,now),previous=this.data.geoData?.itemEffect;
    if((effect?.seconds||0)!==(previous?.seconds||0) || effect?.kind!==previous?.kind){
      return {'geoData.itemEffect':effect,markers:this.nativePiecesAt(this.data.geoData?.points||[],this.nativePieceScale||this.data.mapScale,now,effect)};
    }
    if(this.data.artMode||this.data.modelMode||!this.nativePieces)return {};
    const patch={};
    this.nativePieces.groups.forEach((g,i)=>{
      if(g.piece.state!=='seen')return;
      const flash=g.piece.state==='seen'&&now-this.seenPieces?.get(g.piece.key)<800;
      const icon=mapMarkers.board.sprite(g.piece,g.heading,flash);
      if(this.data.markers[i]?.id===g.id && this.data.markers[i].iconPath!==icon)patch['markers['+i+'].iconPath']=icon;
    });
    return patch;
  },
  onArtProjection(e){const n=e.detail.omittedRegions||0,s=e.detail.source,b=!!e.detail.omittedBoundary;if(this.active&&(n!==this.data.omittedArtRegions||s!==this.data.artReferenceState||b!==this.data.omittedArtBoundary))this.setData({omittedArtRegions:n,omittedArtBoundary:b,artReferenceState:s});},
  onArtCamera(e){if(this.active)this.setData({artCanZoomIn:e.detail.canZoomIn,artCanZoomOut:e.detail.canZoomOut});},
  zoomMapIn(){this.zoomMap(1);},zoomMapOut(){this.zoomMap(-1);},
  zoomMap(direction){if(this.data.artMode||this.data.modelMode){mapCamera.manual(this);const c=this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt');if(direction>0)c?.zoomIn();else c?.zoomOut();}else mapCamera.zoom(this,direction);},
  onReady(){
    if(typeof wx.createSelectorQuery!=='function'){this.entryPreferenceKnown=true;this.onMapReady();return;}
    wx.createSelectorQuery().in(this).select('.motionPreference').boundingClientRect(rect=>{
      if(this.unloaded)return;
      this.reducedMotion=rect?.width===0;
      this.entryPreferenceKnown=true;
      this.onMapReady();
    }).exec();
  },
  stopMapEntry(byPlayer=false){
    this.cancelEntry?.();this.cancelEntry=null;
    if(byPlayer&&this.data.match?.id){
      this.enteredMatch=this.data.match.id;
      if(this.encounterTarget){this.encounterHandled=true;this.encounterTarget=null;}
    }
  },
  updateEncounter(s,mine,inPlay){
    this.encounterTarget=null;
    if(this.encounterMatch!==s.match.id){
      this.encounterMatch=s.match.id;this.encounterHandled=false;this.wasInWarning=false;
      this.browsingEncounter=!!this.cameraTouched;
    }
    if(!inPlay||s.match.myRole!=='mouse'||!mine||mine.stale){this.noCatsSince=null;return false;}
    const nearest=nearestVisibleCat(mine,s.visiblePositions);
    if(!nearest){
      // A single missing or expired fix must not turn the next fix into another zoom.
      if(Number.isFinite(s.serverTime)){
        if(this.noCatsSince==null)this.noCatsSince=s.serverTime;
        if(s.serverTime-this.noCatsSince>=15000)this.encounterHandled=false;
      }
      // Only a server declaring the 100m rule can issue a coordinate-free alert for a legacy match.
      return s.catAlertRadiusM===CAT_WARNING_M && !s.match.vision && !s.match.settings?.mouseTeamVision && s.nearbyCat===true;
    }
    this.noCatsSince=null;
    if(nearest.metres>CAT_WARNING_M+1e-6){
      if(this.wasInWarning)this.browsingEncounter=false;
      this.encounterHandled=false;this.wasInWarning=false;return false;
    }
    this.wasInWarning=true;
    if(nearest.metres<=CAT_FOCUS_M+1e-6 && !this.encounterHandled){
      if(this.browsingEncounter)this.encounterHandled=true;
      else this.encounterTarget={mine,cat:nearest.cat};
    }
    return true;
  },
  onManualBrowse(){this.browsingEncounter=true;},
  focusEncounter(){
    if(!this.encounterTarget)return false;
    const {mine,cat}=this.encounterTarget;
    if(this.data.artMode||this.data.modelMode){
      const layer=this.data.modelMode?'model':'art';
      const component=this.selectComponent?.(layer==='model'?'.campusModel':'.venueArt');
      if(!component?.focusPoint?.('self',true,'p/'+cat.id))return false;
      this.initialMapFocus=this.data.match.id+'/'+this.data.venueMapId+'/'+layer;
    }else{
      const frame=playFit.initialNative([mine,cat],this.data.viewportWidth,this.data.viewportHeight);
      frame.mapScale=Math.max(frame.mapScale,mapCamera.view(this).mapScale);
      this.initialNativeFocus=true;
      mapCamera.setView(this,frame);
    }
    this.stopMapEntry(true);
    return true;
  },
  claimMapEntry(){
    const m=this.data.match;
    if(!this.entryPreferenceKnown||!m?.id||this.enteredMatch===m.id||!['HIDING','CHASING'].includes(m.phase)||this.data.offline||!this.data.hasSelf)return false;
    this.enteredMatch=m.id;
    if(!this.devPreview&&typeof wx!=='undefined'){
      try{
        if(wx.getStorageSync?.('playEntryMatch')===m.id)return false;
        wx.setStorageSync?.('playEntryMatch',m.id);
      }catch{}
    }
    return !this.reducedMotion;
  },
  onMapReady(){
    if(!this.active||this.data.codeOpen||this.entryPreferenceKnown===false||!this.data.hasSelf)return;
    if(this.focusEncounter())return;
    if(this.cameraTouched)return;
    if(!this.data.artMode&&!this.data.modelMode){
      if(!this.initialNativeFocus||!this.claimMapEntry())return;
      const target=this.data.mapScale,from=Math.max(3,target-1);
      this.cancelEntry=playFit.playEntrance(progress=>{
        // Only cross native bridge at quarter levels. The geographic overlays stay attached.
        const mapScale=Math.round((from+(target-from)*progress)*4)/4;
        if(this.data.mapScale!==mapScale){this.setData({mapScale});this.refreshNativePixels();}
      });
      return;
    }
    const layer=this.data.modelMode?'model':'art',key=this.data.match?.id+'/'+this.data.venueMapId+'/'+layer;
    if(this.initialMapFocus===key)return;
    const component=this.selectComponent?.(layer==='model'?'.campusModel':'.venueArt');
    const saved=this.layerViews?.[layer];
    if(saved?.key===key&&component?.restoreView?.(saved.view)){
      this.initialMapFocus=key;
      this.cameraTouched=saved.manual;
    }else if(component?.focusSelf?.(true)){
      this.initialMapFocus=key;
      if(this.claimMapEntry()){
        const frames=component.entranceFrames?.();
        if(frames)this.cancelEntry=playFit.playEntrance(frames);
      }
    }
  },
  markManualCamera(){mapCamera.manual(this);},
  clearNativeFog(){
    this.nativeFogKey=null;
    return this.data.nativePolygons?.length?{nativePolygons:[]}:{};
  },
  dismissLegend(){this.setData({legendTip:false});if(!this.devPreview)wx.setStorageSync?.('playMapLegendSeenV1',true);},
  focusMeeting(){
    if(!this.venueCenter||this.data.offline)return;
    if(this.data.artMode||this.data.modelMode){
      mapCamera.manual(this);
      const c=this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt');
      if(!c?.focusPoint?.('venue')){this.setTransientError('集合点超出此图参考，请切换实时地图');return;}
    }else mapCamera.locate(this,this.venueCenter,'gameMap',wx);
    this.openBoardCard({detail:{keys:['venue']}});
  },
  refreshNativePixels(){
    if(!this.active||this.data.artMode||this.data.modelMode)return;
    const patch=this.nativeFogPatch(this.data.geoData?.vision,this.data.venuePolygons);
    const scale=mapCamera.view(this).mapScale;
    if(this.nativePieceScale!==scale && this.data.geoData?.points){
      this.nativePieceScale=scale;
      patch.markers=this.nativePiecesAt(this.data.geoData.points,this.nativePieceScale,Date.now());
    }
    if(Object.keys(patch).length)this.setData(patch);
  },
  nativeFogPatch(vision,boundary=[],camera,zone=this.data.geoData?.supplyZone){
    const frame=vision||boundary.length?fog.nativeFrame({viewportWidth:this.data.viewportWidth,viewportHeight:this.data.viewportHeight,...mapCamera.view(this),...camera}):null;
    const key=JSON.stringify([vision||null,boundary,this.data.themeMode,frame,zone&&[zone.lat,zone.lng,zone.radiusM]]);
    if(key===this.nativeFogKey)return {};
    this.nativeFogKey=key;
    if(!zone&&!vision&&!boundary.length&&!this.data.nativePolygons?.length)return {};
    const polygons=[...playBoundary.nativeShade(boundary[0]?.points,frame),...fog.nativeFog(vision,this.data.themeMode,frame),...boundary];
    if(zone)polygons.push({points:venueGeometry.outline(zone).map(p=>({latitude:p.lat,longitude:p.lng})),strokeWidth:3,strokeColor:'#12766EFF',fillColor:'#21AB9C38',level:'abovebuildings',zIndex:6});
    return {nativePolygons:polygons};
  },
  tiltModel(){this.selectComponent('.campusModel')?.tilt();},
  useArtMap(){this.selectMapLayer('art');},
  onResize(e) { this.stopMapEntry();this.setData(presentation.resize(e));this.refreshNativePixels(); },
  onResultArtError(e){if(this.active && e?.currentTarget?.dataset?.artKey===this.data.resultArtKey)this.setData({resultArtFailed:true});},
  retryResultArt(){if(this.active && this.data.resultArtFailed)this.setData({resultArtFailed:false});},
  data:{ legendTip:false,clockLabel:'剩余',navHeight:64, statusHeight:20, viewportWidth:390, viewportHeight:844, safeBottom:0, locationSignal:null, trackingText:'',trackingNotice:'',backgroundReady:false,fgTipDismissed:false,captureRetry:false,mapCompatible:true,fontScale:1, themeMode:'day', nightMode:false, roomId:'', match:null, roster:[], events:[], unreadEvents:0, vibeOn:true, meetingGuideText:'', supply:null, supplyBusy:false, supplyError:'', sharedEnemyCount:0, pieceCard:null, accuracyLines:[], markers:[], circles:[],nativePolygons:[],venuePolygons:[],omittedArtBoundary:false, hasVenuePreview:false, sosList:[], nearbyCat:false, offline:false, latitude:32.0584,longitude:118.7968, clock:'--:--', clockAlert:'', roleText:'', phaseText:'', pauseReasonText:'', connection:'正在连接', error:'', drawer:false, owner:false, isReferee:false, godView:false, onlineCount:0, totalParticipants:0, canEmergencyControl:false, activeNotice:null,  rulingModal:{visible:false,playerId:'',nickname:'',role:'',status:'',sosId:'',isOutside:false}, extendSheetOpen:false, extendSheetItems:[{value:-5,label:'缩短 -5 分钟',hint:'追逐时间减少 5 分钟（最少留 10 秒）'},{value:-2,label:'缩短 -2 分钟',hint:'追逐时间减少 2 分钟（最少留 10 秒）'},{value:2,label:'延长 +2 分钟',hint:'追逐时间加 2 分钟并全员广播'},{value:5,label:'延长 +5 分钟',hint:'追逐时间加 5 分钟并全员广播'},{value:10,label:'延长 +10 分钟',hint:'追逐时间加 10 分钟并全员广播'}], canManage:false, activeMiceCount:0, capturedMiceCount:0, loading:false, devPreview:false, artMode:true,modelMode:false,layerLoading:false,trayExpanded:true,trayDragging:false,trayDragY:0, drawerTab:'team', drawerClosing:false, codeOpen:false, image:'',seconds:0,codeError:'',hasSelf:false,locationText:'等待定位',mapScale:17, layerSheetOpen:false, layerOptions:[], confirmModal:{visible:false,action:'',title:'',content:'',confirmText:'确认',cancelText:'先不',confirmTone:'amber'} },
  onLoad(o={}) { this.entryPreferenceKnown=false;this.devPreview=preview.accepts(o.devPreview);if(o.devPreview && !this.devPreview){this.previewDenied=true;wx.reLaunch({url:'/pages/index/index'});return;}this.previewCase=o.devPreview;this.previewMapId=this.devPreview&&venueCatalog.get(o.mapId)?o.mapId:venueCatalog.DEFAULT_ID;let vibeOn=true;try{if(typeof wx!=='undefined'&&'getStorageSync' in wx&&wx.getStorageSync('vibeOn')===false)vibeOn=false;}catch{}this.setData({...presentation.metrics(),foregroundDenied:o.locDenied==='1',resultArtBase:(api.config?.settlementAssetBase||'').replace(/\/+$/,''),resultArtFailed:false,resultArtKey:'',roomId:this.devPreview?'dev-preview-room':o.roomId || wx.getStorageSync('v2RoomId'),devPreview:this.devPreview,artMode:true,vibeOn,legendTip:this.devPreview||!wx.getStorageSync?.("playMapLegendSeenV1")}); },
  toggleVibe(){const next=!this.data.vibeOn;this.setData({vibeOn:next});if(!this.devPreview){try{if(typeof wx!=='undefined'&&'setStorageSync' in wx)wx.setStorageSync('vibeOn',next);}catch{}try{if(typeof wx!=='undefined'&&typeof wx.showToast==='function')wx.showToast({title:next?'已开启震动提醒':'已关闭震动提醒',icon:'none',duration:1400});}catch{}}if(next)tapHaptic('medium');},
  toggleNightMode(){tapHaptic();const cur=this.data.themeMode||(this.data.nightMode?'night':'day');const next=cur==='day'?'dusk':cur==='dusk'?'night':'day';const patch={themeMode:next,nightMode:next!=='day'};this.setData(patch,()=>this.refreshNativePixels());try{if(typeof wx!=='undefined'&&'setStorageSync' in wx)wx.setStorageSync('sdvTheme',next);}catch{}},
  clearError(){this.errorExpiresAt=0;if(!this.data.captureRetry)this.captureFeedback=null;if(this.data.error)this.setData({error:''});},
  setTransientError(msg){this.errorExpiresAt=Date.now()+4500;this.setData({error:msg});},
  // The camera can return after scanCode.success has already started verification.
  onShow() { if(this.previewDenied || (this.active && (this.scanning || this.submittingCapture)))return;if(this._resourceHide){this._resourceHide=false;return;}this.active=true;this.backgroundTracking=false;this.fetching=false;this._replaying=false;this.captureEpoch=(this.captureEpoch||0)+1;this.lifecycle=(this.lifecycle||0)+1;if(this.data.loading||this.data.supplyBusy)this.setData({loading:false,supplyBusy:false});try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}if(!this._onNetChange&&!this.devPreview&&typeof wx!=='undefined'&&typeof wx.onNetworkStatusChange==='function'){this._onNetChange=res=>{if(res?.isConnected&&this.active&&!this.devPreview){this.reconnectAttempt=0;this.poll();if(!this.socketOpen)this.startSocket();}};wx.onNetworkStatusChange(this._onNetChange);}if(this.devPreview){this.lastSnapshot=null;this.apply(preview.mapSnapshot(this.previewCase,'dev-preview-me',this.previewMapId));if(this.previewCase==='offline')this.setOffline('', '重连中');else this.setData({connection:'界面预览'});if(this.previewCase==='code'&&!this.codePreviewOpened){this.codePreviewOpened=true;this.showCode();}return;}if(loc.status){const state=loc.status();this.locationRunning=state.running&&state.roomId===this.data.roomId&&state.matchId===this.data.match?.id;this.onTrackingStatus(this.locationRunning?state:{running:false,mode:'off',backgroundReady:false,notice:state.notice||''});}this.reconnectAttempt=0;if(this.socketOpen&&typeof this.socket?.send==='function'){try{this.socket.send({data:'PING',fail:()=>this.socketDropped(this.socket)});}catch{this.socketDropped(this.socket);}} this.poll(); if(!this.socketOpen)this.startPolling(); this.startSocket(); clearInterval(this.clockTimer); this.clockTimer=setInterval(()=>this.updateClock(),1000); },
  onHide() { if(this.scanning)return;if(venueResources.isBootstrapping?.()||modelResources.isBootstrapping?.()){this._resourceHide=true;return;} this.cleanup(!this.devPreview&&!!loc.canBackground?.(this.data.roomId,this.data.match?.id),true); }, onUnload() { this.unloaded=true;this.scanning=false;this._resourceHide=false;loc.setModalOpen?.(false);if(this._onNetChange&&typeof wx!=='undefined'&&typeof wx.offNetworkStatusChange==='function'){try{wx.offNetworkStatusChange(this._onNetChange);}catch{}}this._onNetChange=null;this.cleanup(false,true); },
  cleanup(keepTracking=false,fromHide=false) { this.clearCaptureMotion();this.captureEpoch=(this.captureEpoch||0)+1;this.supplyRequest=null;this._confirmCallback=null;this._pendingRuling=null;this._pendingBroadcast=null;this._replaying=false;this.submittingCapture=false;this._repoll=false;if(this.data.supplyBusy||this.data.loading)this.setData({supplyBusy:false,loading:false});this.closeCode();syncKeepAwake(this,false);if(this.noticeTimer){clearTimeout(this.noticeTimer);this.noticeTimer=null;}if(this.data.extendSheetOpen||this.data.layerSheetOpen||this.data.confirmModal?.visible||this.data.rulingModal?.visible||this.data.activeNotice)this.setData({extendSheetOpen:false,layerSheetOpen:false,'confirmModal.visible':false,'rulingModal.visible':false,activeNotice:null});if(this.drawerExitTimer){clearTimeout(this.drawerExitTimer);this.drawerExitTimer=null;}if(this.data.drawer)this.setData({drawer:false,drawerClosing:false});this._sheetStart=null;this._trayGesture=null;if(this.data.trayDragging)this.setData({trayDragging:false,trayDragY:0});this.active=false;this.backgroundTracking=keepTracking;this.pollSerial=(this.pollSerial||0)+1;this.fetching=false;if(!fromHide)this.setOffline('', '正在连接');clearInterval(this.pollTimer);clearInterval(this.clockTimer);this.pollTimer=null;this.clockTimer=null;if(!keepTracking){clearInterval(this.heartbeatTimer);clearTimeout(this.connectTimer);clearTimeout(this.reconnectTimer);this.heartbeatTimer=null;this.connectTimer=null;this.reconnectTimer=null;const socket=this.socket;this.socket=null;this.socketOpen=false;if(socket)socket.close();if(!this.devPreview)loc.stop();this.locationRunning=false;} },
  dismissFgTip(){this.setData({fgTipDismissed:true});},
  onTrackingStatus(s){this.locationRunning=s.running;if(this.active){this.setData({trackingText:s.mode==='background'?'后台定位已开启':s.mode==='requesting'?'正在申请后台定位':s.running?'仅前台定位':'定位已停止',trackingNotice:s.notice||'',backgroundReady:!!s.backgroundReady,...(s.reason==='BACKGROUND_UNAVAILABLE'?{fgTipDismissed:false}:{})});if(s.quality)this.localQuality=s.quality;this.updateLocationSignal();}if(!s.running&&this.backgroundTracking)this.cleanup();},
  updateLocationSignal(){if(!this.active)return;const m=this.data.match,signal=presentation.locationSignal(this.localQuality||this.snapshotQuality,{offline:this.data.offline,stopped:!!m&&(done(m)||!!this.data.isReferee||['captured','left'].includes(m.myStatus))});const active=m?.myStatus==='active'&&!this.data.isReferee&&['HIDING','CHASING'].includes(m.phase);
    const locationUnavailable=!!(active&&(this.data.heldSelf||this.localQuality?.issue||signal.text==='已过期'||this.data.offline));
    if(locationUnavailable)this.encounterTarget=null;
    if(locationUnavailable!==this.data.locationUnavailable||JSON.stringify(signal)!==JSON.stringify(this.data.locationSignal))this.setData({locationSignal:signal,locationUnavailable});},
  onLocationError(e){if(!this.active)return;this.localQuality={...this.localQuality,issue:e.code||e.errMsg||e.message||'LOCATION_UNAVAILABLE'};this.updateLocationSignal();},
  startLocation() { if(this.data.foregroundDenied||!this.data.match || done(this.data.match) || !['active','joining'].includes(this.data.match.myStatus) || this.locationRunning)return; this.locationRunning=true;const started=loc.start(this.data.roomId,e=>this.onLocationError(e),{matchId:this.data.match.id,match:this.data.match,background:true,onStatus:s=>this.onTrackingStatus(s),isLiveConnected:()=>this.socketOpen});if(started===false)this.locationRunning=false; },
  retryBackgroundLocation(){if(this.devPreview||!this.active)return;loc.stop();this.locationRunning=false;this.startLocation();},
  openLocationSettings(){if(this.devPreview)return;wx.openSetting({success:r=>{if(this.unloaded)return;const granted=!!r.authSetting?.['scope.userLocation'];this.setData({foregroundDenied:!granted});if(granted&&this.active)this.retryBackgroundLocation();}});},
  openGuide(){this.setData({guideOpen:true});},
  closeGuide(){this.setData({guideOpen:false});},
  openSafetyNotice(){this.setData({readingSafety:true});},
  closeSafetyNotice(){this.setData({readingSafety:false});},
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
  async poll(force=false) { if(!this.active)return;if(this.fetching){if(force)this._repoll=true;return;}const run=this.pollSerial=(this.pollSerial||0)+1; this.fetching=true; try { const s=await api.room(this.data.roomId);if(this.active&&run===this.pollSerial){this._reauthTried=false;this.apply(s);} } catch(e) {if(run!==this.pollSerial)return; if(this.active && e.code==='UNAUTHENTICATED'){if(!this.devPreview&&!this._reauthTried&&typeof api.session==='function'){this._reauthTried=true;try{await api.session();const s=await api.room(this.data.roomId);if(this.active&&run===this.pollSerial){this._reauthTried=false;this.apply(s);if(!this.socketOpen)this.startSocket();}return;}catch{}}this.cleanup();this.setOffline(e.message,'身份失效');}else if(this.active && ['NOT_MEMBER','ROOM_NOT_FOUND','FORBIDDEN','STALE_SESSION'].includes(e.code)){this.cleanup();this.setOffline(e.message,'身份失效');}else if(this.active && this.data.offline && this.socketOpen){this.startPolling();}else if(this.active && !this.socketOpen){if(this.locationRunning){loc.stop();this.locationRunning=false;}if(!this.data.offline)this.setOffline('状态暂不可用：'+e.message,'重连中');} } finally {if(run===this.pollSerial){this.fetching=false;if(this._repoll&&this.active){this._repoll=false;this.poll();}} } },
  setOffline(error,connection='重连中'){
    const viewer=this.devPreview?'dev-preview-me':wx.getStorageSync?.('v2UserId');
    this.clearCaptureMotion();
    const history=this.active&&connection==='重连中'&&this.pinHistory&&this.pinHistory.roomId===this.data.roomId&&this.pinHistory.viewer===viewer?this.pinHistory:null;
    const pins=history?Array.from(history.pins.values()).filter(p=>p.tone!=='enemy'||Date.now()-p.seenAt<=30000).map(mapMarkers.board.stalePin):[];
    this.resetBoard();this.pinHistory=history;
    this.cameraRevision=(this.cameraRevision||0)+1;this.nativeFogKey=null;this.captureFeedback=null;this.closeCode();this.setData({...presentation.project({match:this.data.match,roster:this.data.roster,owner:this.data.owner,isReferee:this.data.isReferee,venue:{mapId:this.data.venueMapId||venueCatalog.DEFAULT_ID}},true),offline:true,sosList:[],...(['supply','control'].includes(this.data.drawerTab)?{drawerTab:'team'}:{}),connection,error,clock:'--:--',clockAlert:'',supply:null,supplyError:'',pieceCard:null,accuracyLines:[],markers:pins.length?this.nativePiecesAt(pins,this.nativePieceScale||17,Date.now(),null):[],circles:[],nativePolygons:[],venuePolygons:[],geoData:{playMap:true,points:pins,regions:[]},nearbyCat:false,sharedEnemyCount:0,hasSelf:pins.some(p=>p.tone==='self'),heldSelf:false,locationUnavailable:pins.length>0,meetingGuideText:'',locationText:pins.length?'位置信息无法更新 · 显示上次位置':'等待重连',locationSignal:presentation.locationSignal(null,{offline:true}),canEmergencyControl:false,canManage:false,extendSheetOpen:false,'rulingModal.visible':false});},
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
  syncSteps(){return require('../../utils/organizer-player').syncSteps(this,true);},
  sendOrganizerSos(){return require('../../utils/organizer-player').sos(this,uuid);},
  apply(s) {
    if(!this.active || (!this.devPreview&&s?.roomId&&this.data.roomId&&s.roomId!==this.data.roomId) || s?.viewerId&&s.viewerId!==wx.getStorageSync('v2UserId') || !(s?.match?shouldApply:shouldApplyRoom)(this.lastSnapshot,s)) return;
    const prior=this.data.match;
    if(prior&&prior.id===s.match?.id&&((done(prior)&&(prior.phase!==s.match.phase||prior.outcome!==s.match.outcome))||s.match.eventSeq<prior.eventSeq))return;
    if(!this.devPreview)loc.syncMatch?.(s);
    // Compare observer continuity before retiring the request. A WS receipt
    // for this very scan must still play the cat's non-terminal reaction.
    const pending=this.pendingCapture,observedEpoch=this.captureEpoch;
    if(pending&&(pending.matchId!==s.match?.id||done(s.match)||pending.viewerId&&pending.viewerId!==s.viewerId||
      (s.events||[]).some(e=>e.kind==='CAPTURE'&&e.seq>pending.eventSeq&&e.seq<=s.match.eventSeq&&e.payload?.catId===s.viewerId))){
      this.captureEpoch=(this.captureEpoch||0)+1;
      this.pendingCapture=null;this.submittingCapture=false;this.captureFeedback=null;
      this.setData({loading:false,checkingCode:false,captureRetry:false});
    }
    if(s?.match?.id&&this._stepMatch===s.match.id)require('../../utils/organizer-player').syncSteps(this);
    if(!s.match){this.clearCaptureMotion();this.resetBoard();this.lastSnapshot={roomId:s.roomId,viewerId:s.viewerId,version:s.version,serverTime:s.serverTime};this.nativeFogKey=null;this.closeCode();syncKeepAwake(this,false);if(this.locationRunning&&!this.devPreview)loc.stop();this.locationRunning=false;this.setData({supply:null,supplyError:'',pieceCard:null,accuracyLines:[],markers:[],circles:[],nativePolygons:[],venuePolygons:[],hasSelf:false,heldSelf:false,locationUnavailable:false,meetingGuideText:'',clockAlert:'',mapCalibration:null,geoData:{playMap:true,points:[],regions:[]},match:null,nearbyCat:false,sharedEnemyCount:0,error:'活动尚未开始，请返回准备房间',canScan:false,canShowCode:false,canResume:false,canReplay:false,canEmergencyControl:false});return;}
    if(this.data.match?.id && this.data.match.id!==s.match.id){this.closeCode();this.cameraTouched=false;this.nativeViewport=null;this.setData({extendSheetOpen:false,'rulingModal.visible':false});}
    if(this.data.match?.id!==s.match.id){this.resetBoard();this.closeBoardCard();this.cameraRevision=(this.cameraRevision||0)+1;this.hasCenter=false;this.boardIds=new Map();this.initialMapFocus=null;this.initialNativeFocus=false;this.resultCenteredMatch=null;this.nativeFogKey=null;this.supplyRetry=null;this.supplyRequest=null;this._extendRetry=null;this.setData({supplyBusy:false,supplyError:''});this.localQuality=null;this.snapshotQuality=null;this.seenEventSeq=null;this.lastNoticeSeq=null;this.lastVibeAlert='';this.lastTickAlertSec=-1;this.errorExpiresAt=0;}
    const previous=this.data.match;
    const sameViewer=this.lastSnapshot?.viewerId===s.viewerId &&
      this.lastSnapshot?.captureEpoch===observedEpoch;
    const scene=!this.devPreview && !this.data.offline && sameViewer && previous?.eventSeq<s.match.eventSeq
      ? proof.confirmedScene(previous,s) : null;
    this.lastSnapshot={roomId:s.roomId,viewerId:s.viewerId,version:s.version,serverTime:s.serverTime,match:{id:s.match.id},captureEpoch:this.captureEpoch};
    const m=s.match,isReferee=!!s.isReferee,myId=this.devPreview?'dev-preview-me':wx.getStorageSync('v2UserId');
    if(this.qualityViewer!==myId){this.qualityViewer=myId;this.localQuality=null;this.snapshotQuality=null;}
    const board=mapMarkers.board.scene(s,myId,this.localQuality,this.boardCourse,this.boardOrdinals),geoPoints=board.points,now=Date.now();
    const {mine,godView}=board;
    this.pinHistory=mapMarkers.board.rememberPins(s,myId,this.data.roomId||s.roomId,geoPoints,this.pinHistory);
    if(mine&&Number.isFinite(mine.receivedAt)&&Number.isFinite(s.serverTime))this.snapshotQuality={accuracy:mine.accuracy,at:Date.now()-Math.max(0,s.serverTime-mine.receivedAt),issue:'',accepted:true};
    if(!this.boardIds)this.boardIds=new Map();
    for(const p of geoPoints){
      if(p.piece.kind==='flag')continue;
      if(!this.boardIds.has(p.piece.key)){
        const n=this.boardIds.size+1;
        this.boardIds.set(p.piece.key,n<1000?n:n<9000?n+1:n+9);
      }
      p.id=this.boardIds.get(p.piece.key);
    }
    this.boardCourse=board.course;
    this.seenPieces=new Map(geoPoints.filter(p=>p.piece.state==='seen').map(p=>[p.piece.key,this.seenPieces?.get(p.piece.key)??now]));
    const outline=venueGeometry.outline(s.venue);
    let firstCenter={};
    if(done(m) && outline.length>=3 && this.resultCenteredMatch!==m.id){
      firstCenter=playFit.initialNative(outline,Math.max(200,(this.data.viewportWidth||390)-40),180);
      this.resultCenteredMatch=m.id;
    }else if(!done(m) && !this.data.codeOpen && !this.cameraTouched && (outline.length>=3 || geoPoints.some(p=>p.tone==='self')) && !this.initialNativeFocus){
      const fitPoints=outline.length>=3?outline:geoPoints;
      firstCenter=playFit.initialNative(fitPoints,this.data.viewportWidth||390,this.data.viewportHeight||720);
      this.initialNativeFocus=true;
    }else if(!this.data.codeOpen&&!this.cameraTouched&&!this.hasCenter)firstCenter={latitude:s.venue.lat,longitude:s.venue.lng};
    this.hasCenter=true;
    if(firstCenter.mapScale)this.nativeViewport=null;
    this.nativePieceScale=firstCenter.mapScale||mapCamera.view(this).mapScale;
    const zone=mapMarkers.items.publishedZone(s);
    this.zoneExpiresAt=zone?now+zone.remainingMs:0;
    const supply=isReferee?null:this.dataSupply(s.supply&&{...s.supply,zone},m);
    this.itemSession=mapMarkers.items.sync(supply,m,mine,this.itemSession,now,mapMarkers.board.distance);
    const itemEffect=mapMarkers.items.frame(this.itemSession,now);
    const markers=this.nativePiecesAt(geoPoints,this.nativePieceScale,now,itemEffect);
    const accuracyLines=board.accuracyRing.length?[{points:board.accuracyRing.concat(board.accuracyRing[0]).map(p=>({latitude:p.lat,longitude:p.lng})),color:'#80501FFF',width:2,dottedLine:true}]:[];
    const selected=this.data.pieceCard;
    const pieceCard=selected&&!done(m)?mapMarkers.board.card(geoPoints,selected.keys,selected.key):null;
    this.venueCenter=s.venue;
    const inPlay=!isReferee&&m.myStatus==='active'&&['CHASING','HIDING'].includes(m.phase);
    const nearbyCat=this.updateEncounter(s,this.localQuality?.issue?null:mine,inPlay);
    if(!inPlay)this.stopMapEntry();
    const intel=(inPlay||godView)&&!done(m)?s.intel||[]:[];
    const circles=intel.map(p=>({latitude:p.cellLat,longitude:p.cellLng,radius:p.radiusM,color:'#E27B20CC',fillColor:'#F4A2362E',strokeWidth:2}));
    const venuePolygons=outline.length?[{points:outline.map(p=>({latitude:p.lat,longitude:p.lng})),strokeWidth:3,strokeColor:playBoundary.stroke,fillColor:'#00000000',zIndex:3}]:[];
    const hasSelf=geoPoints.some(p=>p.tone==='self');
    const vision=(isReferee||godView)?null:fog.coverage(s,myId);
    const heldSelf=hasSelf&&!mine;
    const locationText=heldSelf?'位置信息无法更新 · 显示上次位置':isReferee?'裁判上帝视角 · 全场监控':godView?'已核验 · 上帝视角观战中':hasSelf?'本人 · '+(Number.isFinite(mine.accuracy)?'精度约'+Math.round(mine.accuracy)+'米':'已定位'):m.myStatus==='joining'?'补入'+(m.myRole==='cat'?'猫队':'鼠队')+' · 正在定位':m.myStatus==='left'?'本场退出 · 仅公开状态':m.myStatus==='captured'?'已核验 · 请前往集合点':m.phase==='PAUSED'?'已暂停 · 等待重新定位':'等待本人定位';
    const pauseReasonText={host:'组织者暂停',referee:'裁判暂停，请原地等待',emergency:'成员紧急暂停',lost_position:'定位或连接失联',outside_venue:'超出活动范围',server_restart:'服务重启，等待重新定位',leave:'有成员退出'}[m.pauseReason] || '等待组织者确认';
    const image=venueCatalog.get(s.venue.mapId||venueCatalog.DEFAULT_ID),mapCompatible=!!image&&(!s.mapRevision||s.mapRevision===image.sha256);const requireNative=!mapCompatible||image?.nativeOnly;
    if(requireNative&&(this.data.artMode||this.data.modelMode))this.setData({artMode:false,modelMode:false});
    const nativePatch=requireNative||(!this.data.artMode&&!this.data.modelMode)?this.nativeFogPatch(vision,venuePolygons,firstCenter,zone):{};
    const projected=presentation.project(s);if(!projected.canScan||this.captureFeedback?.matchId!==m.id)this.captureFeedback=null;if(!projected.canShowCode)this.closeCode();
    if(done(m)){
      projected.captureMoments=[];projected.checkingCode=false;projected.captureRetry=false;
      projected.lastCaptureText=proof.finalCapture(s);
      Object.assign(projected,presentation.trackAccess({...m,owner:s.owner,isReferee},s.serverTime));
      if(previous?.id!==m.id||!done(previous)){
        if(this.drawerExitTimer){clearTimeout(this.drawerExitTimer);this.drawerExitTimer=null;}
        this.dismissNotice();
        Object.assign(projected,{drawer:false,drawerClosing:false,readingSafety:false,activeNotice:null});
      }
    }else if(scene){
      projected.captureMoments=[scene];
      projected.checkingCode=false;
    }else if(this.data.captureMoments?.length && (!sameViewer || previous?.id!==m.id ||
      previous.myRole!==m.myRole || previous.myStatus!==m.myStatus || previous.phase!==m.phase)){
      projected.captureMoments=[];
    }
    const rawHelp=s.helpRequests??m.helpRequests;
    const rawSos=rawHelp&&!Array.isArray(rawHelp)?Object.entries(rawHelp).map(([playerId,v])=>({id:v?.id||'',playerId,at:v?.at||0,nickname:(s.roster||[]).find(r=>(r.id||r.playerId)===playerId)?.nickname||'成员'})):Array.isArray(rawHelp)?rawHelp.map(v=>({id:v?.id||'',playerId:v?.playerId||'',at:v?.at||0,nickname:v?.nickname||(s.roster||[]).find(r=>(r.id||r.playerId)===v?.playerId)?.nickname||'成员'})):[];
    const sosList=rawSos.filter(x=>x.playerId&&x.id).sort((a,b)=>(b.at||0)-(a.at||0));
    const sosByPlayer=new Map(sosList.map(x=>[x.playerId,x.id]));
    const outsideSet=new Set(Array.isArray(s.outsideIds)?s.outsideIds:[]);
    for(const p of [...(s.allPositions||[]),...(s.visiblePositions||[])]){if(p?.outside&&p.playerId)outsideSet.add(p.playerId);}
    const tagMember=p=>{const pid=p.id||p.playerId;return {...p,hasSos:sosByPlayer.has(pid),sosId:sosByPlayer.get(pid)||'',isOutside:outsideSet.has(pid)};};
    projected.cats=(projected.cats||[]).map(tagMember);
    projected.mice=(projected.mice||[]).map(tagMember);
    const hasVenuePreview=!!(s.venue&&Number.isFinite(s.venue.lat)&&Number.isFinite(s.venue.lng));
    const resultArtKey=String(m.id||'')+':'+projected.uiState;
    projected.resultArtFailed=resultArtKey===this.data.resultArtKey&&!!this.data.resultArtFailed;
    projected.resultArtKey=resultArtKey;
    const events=(s.events||[]).map(e=>({...e,timeText:presentation.eventTime(e.at),label:eventLabel(e)}));
    const maxSeq=events.reduce((acc,e)=>Math.max(acc,Number(e.seq)||0),0);
    let unreadEvents=0;
    if(this.seenEventSeq==null||(this.data.drawer&&!this.data.drawerClosing&&this.data.drawerTab==='events')){this.seenEventSeq=maxSeq;}else{unreadEvents=events.filter(e=>(Number(e.seq)||0)>this.seenEventSeq).length;}
    const meetingGuideText=(!done(m)&&!isReferee&&mine&&s.venue)?meetingGuide(mine,s.venue):'';
    const participants=(s.roster||[]).filter(p=>!p.isReferee);
    const totalParticipants=Number.isFinite(s.totalParticipants)?s.totalParticipants:participants.length;
    const onlineCount=Number.isFinite(s.onlineCount)?s.onlineCount:participants.filter(p=>p.presence==='online').length;
    const canManage=!!(isReferee||s.owner);
    const activeMiceCount=(projected.mice||[]).filter(p=>p.status==='active'||p.status==='joining').length;
    const capturedMiceCount=(projected.mice||[]).filter(p=>p.status==='captured').length;
    const catsOnField=(projected.cats||[]).filter(p=>['active','joining'].includes(p.status)).length;
    projected.catTeamSize=(projected.cats||[]).length;
    projected.mouseTeamSize=(projected.mice||[]).length;
    const teamSummary='鼠 '+activeMiceCount+'/'+projected.mouseTeamSize+' · 猫 '+catsOnField;
    const chaseMinutes=Math.round((s.rules?.chasingMs||360000)/60000);
    const phaseText={HIDING:'躲藏中',CHASING:'追逐中',PAUSED:'已暂停',FINISHED:'已结束',CANCELLED:'已取消'}[m.phase]||'等待同步';
    const clockLabel=m.phase==='HIDING'?'距追逐':m.phase==='PAUSED'?'暂停时剩余':'距结束';
    if(done(m)){this._confirmCallback=null;this._pendingRuling=null;}
    const closeModals=done(m)?{extendSheetOpen:false,layerSheetOpen:false,'rulingModal.visible':false,'confirmModal.visible':false}:{};
    this.setData({...projected,...closeModals,supplyDropId:s.owner&&zone?s.supplyZone?.dropId||'':'',hasVenuePreview,sosList,isReferee,canManage,activeMiceCount,capturedMiceCount,godView,onlineCount,totalParticipants,supply,...((!supply&&this.data.drawerTab==='supply')||(!projected.canEmergencyControl&&this.data.drawerTab==='control')?{drawerTab:'team',supplyError:''}:{}),mouseTeamVision:!!m.settings?.mouseTeamVision,sharedEnemyCount:geoPoints.filter(p=>p.piece.shared).length,mapCompatible,hasSelf,heldSelf,locationText,meetingGuideText,match:m,roster:s.roster,events,unreadEvents,owner:s.owner,version:s.version,mapCalibration:s.mapCalibration||null,pieceCard,accuracyLines,geoData:{playMap:!done(m),vision,itemEffect,accuracyRing:board.accuracyRing,headingTip:board.headingTip,supplyZone:zone,boundary:outline,points:geoPoints,regions:intel.map(p=>({lat:p.cellLat,lng:p.cellLng,radiusM:p.radiusM}))},markers,circles,venuePolygons,nearbyCat,offline:false,...firstCenter,...nativePatch,roleText:isReferee?'裁判控场':(m.myRole==='cat'?'猫队':'鼠队'),phaseText,clockLabel,teamSummary,chaseMinutes,pauseReasonText,connection:this.socketOpen?'实时连接':'轮询同步',error:this.captureFeedback?.message||''},()=>this.onMapReady());
    if(!done(m))this.processNotices(s);
    if(!this.devPreview&&this.data.vibeOn){const alertKey=(nearbyCat?'near:':'')+m.captured+':'+m.phase;if(this.lastVibeAlert&&this.lastVibeAlert!==alertKey&&((!this.lastVibeNear&&nearbyCat)||m.captured>(this.lastVibeCaptured||0)||(m.phase==='PAUSED'&&this.lastVibePhase!=='PAUSED'))){tapHaptic('heavy');}this.lastVibeAlert=alertKey;this.lastVibeNear=!!nearbyCat;this.lastVibeCaptured=m.captured;this.lastVibePhase=m.phase;}
    this.serverRemaining=m.remainingMs; this.syncedAt=Date.now(); this.updateClock();
    if(this.devPreview)return;
    if(done(m)&&m.id&&typeof wx!=='undefined'&&'getStorageSync' in wx&&'setStorageSync' in wx){
      try{
        const viewerId=s.viewerId||wx.getStorageSync('v2UserId')||'';
        const raw=wx.getStorageSync('v2MatchHistory');
        const list=(Array.isArray(raw)?raw:[]).filter(x=>x&&typeof x==='object');
        const prevEntry=list.find(x=>x.matchId===m.id&&x.viewerId===viewerId);
        const endedAt=Number.isFinite(m.endedAt)?m.endedAt:Number.isFinite(prevEntry?.endedAt)?prevEntry.endedAt:Number.isFinite(s.serverTime)?s.serverTime:Date.now();
        const entry={matchId:m.id,viewerId,roomId:this.data.roomId,venueName:image?.label||'活动场地',mapId:s.venue?.mapId||venueCatalog.DEFAULT_ID,nativeOnly:!!image?.nativeOnly,myRole:m.myRole,myStatus:m.myStatus,outcome:m.outcome||(m.phase==='CANCELLED'?'cancelled':'finished'),captured:m.captured||0,myTeamCaptured:m.myRole==='cat'?(m.captured||0):0,target:m.target||0,totalPlayers:(s.roster||[]).length,owner:!!s.owner,isReferee,canExportSelf:m.canExportSelf,canExportAll:m.canExportAll,trackVersion:m.trackVersion,endedAt};
        wx.setStorageSync('v2MatchHistory',[entry,...list.filter(x=>!(x.matchId===entry.matchId&&(!x.viewerId||x.viewerId===viewerId)))].slice(0,30));
      }catch{}
    }
    syncKeepAwake(this,!done(m)&&['HIDING','CHASING'].includes(m.phase));
    if(loc.status){const state=loc.status();if(state.roomId!==this.data.roomId||state.matchId!==m.id)this.locationRunning=false;}
    if(done(m) || isReferee || ['captured','left'].includes(m.myStatus)) { loc.stop(); this.locationRunning=false; } else this.startLocation();
    if(!this.devPreview&&projected.canScan&&this.pendingCapture&&!this.data.captureRetry&&!this.captureFeedback&&!this.submittingCapture&&!this.data.loading)this.submitCapture();
  },
  updateClock() {
    if(this.data.geoData?.supplyZone && Date.now()>=this.zoneExpiresAt){
      const patch={'geoData.supplyZone':null};
      if(this.data.supply)Object.assign(patch,{supply:this.dataSupply({...this.data.supply,zone:null,inZone:false,confirmedMs:0},this.data.match)});
      if(!this.data.artMode&&!this.data.modelMode)Object.assign(patch,this.nativeFogPatch(this.data.geoData.vision,this.data.venuePolygons,undefined,null));
      this.setData(patch);
    }
    if(this.pinHistory&&!this.devPreview&&this.pinHistory.viewer!==wx.getStorageSync('v2UserId')){this.setOffline('身份已切换','身份失效');return;}
    if(this.data.offline&&this.data.geoData?.points?.some(p=>p.tone==='enemy'&&Date.now()-p.seenAt>30000))this.setOffline(this.data.error);
    this.updateLocationSignal();if(!this.data.match || this.data.offline) return; const ms=this.data.match.phase==='PAUSED'?this.serverRemaining:Math.max(0,this.serverRemaining-(Date.now()-this.syncedAt)); const sec=Math.ceil(ms/1000); const clock=String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0'); const phase=this.data.match.phase; const clockAlert=(phase==='HIDING'||phase==='CHASING')&&sec>0&&sec<=10?(sec<=3?'urgent':'warn'):''; const patch={clock,...this.animateNativePieces(Date.now())}; if(clockAlert!==(this.data.clockAlert||''))patch.clockAlert=clockAlert; if(this.data.error&&this.errorExpiresAt&&Date.now()>=this.errorExpiresAt){this.errorExpiresAt=0;patch.error='';} this.setData(patch); if(!this.devPreview&&this.data.vibeOn&&sec>0&&sec!==this.lastTickAlertSec&&((phase==='HIDING'&&sec<=3)||(phase==='CHASING'&&(sec===10||sec<=3)))){this.lastTickAlertSec=sec;tapHaptic(sec<=3?'medium':'light');} },
  toggleDrawer(e) { if(this.data.drawer){this.closeDrawer();return;}this.openDrawer(e); },
  openDrawer(e) { tapHaptic();this.closeCode();if(this.drawerExitTimer){clearTimeout(this.drawerExitTimer);this.drawerExitTimer=null;}const tab=e?.currentTarget?.dataset?.tab||(this.data.terminal?'events':'team');this.setData({pieceCard:null,drawer:true,drawerClosing:false,...this.drawerTabPatch(tab)}); },
  drawerTabPatch(tab){
    if(tab!=='events')return {drawerTab:tab};
    this.seenEventSeq=(this.data.events||[]).reduce((max,e)=>Math.max(max,Number(e.seq)||0),this.seenEventSeq||0);
    return {drawerTab:tab,unreadEvents:0};
  },
  selectDrawerTab(e){this.setData(this.drawerTabPatch(e.currentTarget.dataset.tab));},
  summaryStart(e){this.summaryTouch=e.touches?.length===1?e.touches[0]:null;},
  summaryEnd(e){const a=this.summaryTouch,b=e.changedTouches?.[0];this.summaryTouch=null;if(a&&b&&a.clientY-b.clientY>24&&Math.abs(a.clientX-b.clientX)<45)this.openDrawer();},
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
    tapHaptic();this.closeBoardCard();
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
  async selectMapLayer(layer){
    const id=this.data.venueMapId,matchId=this.data.match?.id;
    const previous=this.data.modelMode?'model':this.data.artMode?'art':'native';
    if(layer===previous||!['art','native','model'].includes(layer)||this.data.layerLoading)return;
    if(venueCatalog.get(id)?.nativeOnly&&layer!=='native')return;
    if(layer!=='native'&&this.data.mapCompatible===false){this.setTransientError('地图版本不一致，请更新小程序；当前使用实时地图');return;}
    if(layer==='model'&&id!=='seu-jiulonghu-v1')return;
    this.stopMapEntry(true);
    if(layer==='model')this.setData({layerLoading:true,error:''});
    try{
      if(layer==='model')await modelResources.ensure();
      if(this.unloaded||this.data.venueMapId!==id||this.data.match?.id!==matchId)return;
      const views=this.layerViews||(this.layerViews={});
      const key=matchId+'/'+id+'/';
      if(previous==='native')views.native={key:key+'native',manual:!!this.cameraTouched};
      else if(this.cameraTouched||this.initialMapFocus===key+previous){
        const component=this.selectComponent?.(previous==='art'?'.venueArt':'.campusModel');
        const view=component?.getView?.();
        if(view)views[previous]={key:key+previous,view,manual:!!this.cameraTouched};
      }
      this.initialMapFocus=null;
      this.cameraTouched=layer==='native'&&views.native?.key===key+'native'&&!!views.native.manual;
      this.cameraRevision=(this.cameraRevision||0)+1;
      const polygons=layer==='native'?this.nativeFogPatch(this.data.geoData?.vision,this.data.venuePolygons):this.clearNativeFog();
      // Commit the observed camera only while removing the native map. It will
      // initialize at the same zoom and center when the layer is reopened.
      const remembered=previous==='native'?this.nativeViewport:null;
      this.nativeViewport=null;
      this.setData({...remembered,artMode:layer==='art',modelMode:layer==='model',error:'',...polygons},()=>this.onMapReady());
    }catch(e){if(this.active)this.setTransientError(e.message);}
    finally{if(layer==='model'&&!this.unloaded)this.setData({layerLoading:false});}
  },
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
    tapHaptic();
    if(!this.data.hasSelf){this.setTransientError(this.data.offline?'连接恢复后可重新定位':'尚无可用的本人位置，请检查定位权限并等待同步');return;}
    if(this.data.artMode||this.data.modelMode){
      mapCamera.manual(this);
      if(!this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt')?.focusSelf()){
        this.setTransientError('本人位置超出此图参考或地图尚未就绪，请切换实时地图。');return;
      }
      this.clearError();
    }else{
      const self=this.data.geoData.points.find(p=>p.tone==='self');
      if(!self)return;
      mapCamera.locate(this,self,'gameMap',wx);
    }
    this.browsingEncounter=false;
  },
  onMapRegion(e){if(!this.data.codeOpen)mapCamera.recordGesture(this,e,'gameMap',wx);},
  ignoreTouch() {},
  clearCaptureMotion(){
    if(this.data.captureMoments?.length || this.data.checkingCode)this.setData({captureMoments:[],checkingCode:false});
  },
  previewCapture(){
    if(!this.devPreview || !this.active || !(this.data.canScan || this.data.codeOpen))return;
    this.closeCode();
    const match=this.data.match;
    this.setData({captureMoments:[{key:Date.now(),preview:true,cat:match.myRole==='cat',captured:match.captured+1,target:match.target}]});
  },
  showCode() {
    if(!this.data.canShowCode || this.data.offline || this.data.codeOpen)return;
    this.stopMapEntry(true);
    const layer=this.data.modelMode?'.campusModel':this.data.artMode?'.venueArt':'';
    const view=layer?this.selectComponent?.(layer)?.getView?.():mapCamera.view(this);
    this.codeCamera={id:this.data.match?.id,layer,view};
    this.setData({captureMoments:[],pieceCard:null,drawer:false,drawerClosing:false,codeOpen:true,image:'',seconds:this.devPreview?15:0,codeError:''});
    this.lifecycle=(this.lifecycle||0)+1;this.expiresAt=0;this.nextRetryAt=0;
    if(this.devPreview)return;
    boostBrightness(this);
    this.refresh();this.proofTimer=setInterval(()=>{if(!this.active || !this.data.codeOpen)return;const seconds=Math.max(0,Math.ceil(((this.expiresAt||0)-Date.now())/1000));this.setData({seconds});if(seconds<=2 && Date.now()>=(this.nextRetryAt||0))this.refresh();},1000);
  },
  refresh:proof.refresh, removeImage:proof.removeImage,
  stopProof(){this.closeCode();},
  closeCode(){
    const saved=this.codeCamera;
    this.codeCamera=null;
    if(saved?.view&&saved.id===this.data.match?.id&&this.active&&!this.unloaded){
      if(saved.layer){
        const restored=this.selectComponent?.(saved.layer)?.restoreView?.(saved.view);
        if(restored)this.initialMapFocus=saved.id+'/'+this.data.venueMapId+'/'+(saved.layer==='.campusModel'?'model':'art');
      }
      else if(!this.data.artMode&&!this.data.modelMode){
        const current=mapCamera.view(this);
        if(Object.keys(saved.view).some(k=>saved.view[k]!==current[k]))mapCamera.setView(this,saved.view);
      }
      if(this.encounterTarget)this.stopMapEntry(true);
    }
    restoreBrightness(this);if(this.proofTimer){clearInterval(this.proofTimer);this.proofTimer=null;}this.refreshing=false;this.lifecycle=(this.lifecycle||0)+1;this.expiresAt=0;this.removeImage(this.imagePath);this.imagePath=null;const clearErr=/^无法生成抓捕码：/.test(this.data.error||'');if(this.data.codeOpen||this.data.image||clearErr)this.setData({codeOpen:false,image:'',seconds:0,codeError:'',...(clearErr?{error:''}:{})});},
  scan:captureFlow.scan,retryCapture:captureFlow.retryCapture,submitCapture:captureFlow.submitCapture,
  async pause() { if(this.devPreview || !this.data.owner || this.data.offline || this.data.loading)return;this.setData({loading:true});try { await api.pause(this.data.roomId,'host'); await this.poll(); } catch(e) {this.setData({error:e.message});} finally {this.setData({loading:false});} },
  canEmergency(){
    const {offline,isReferee,match}=this.data;
    return !this.devPreview&&!offline&&!isReferee&&match?.myStatus==='active'&&['HIDING','CHASING'].includes(match.phase);
  },
  async emergency(){
    if(!this.canEmergency()||this.emergencyRequest)return;
    const id=this.data.match.id;
    this.emergencyRequest=id;
    this.setData({drawer:false,drawerClosing:false,captureMoments:[]});
    // A safety hold must not queue behind a scan or a closing sheet.
    try{
      const result=await api.pause(this.data.roomId,'emergency');
      if(!this.active||this.data.match?.id!==id)return;
      if(result?.match?.id===id)this.apply(result);
      else await this.poll(true);
    }catch(e){if(this.active&&this.data.match?.id===id&&!done(this.data.match))this.setTransientError('紧急暂停未确认，请先停下：'+e.message);}
    finally{if(this.emergencyRequest===id)this.emergencyRequest=null;}
  },
  promptEmergency() {
    if(!this.canEmergency()||this.emergencyRequest)return;
    this.setData({captureMoments:[],confirmModal:{visible:true,matchId:this.data.match.id,action:'emergency',title:'紧急暂停全场？',content:'请先停下。确认后立即请求暂停全场计时，本次暂停不结算胜负，组织者可恢复。',confirmText:'立即暂停',confirmTone:'red'}});
  },
  openEmergencyControl(){if(!this.data.canEmergencyControl)return;this.openDrawer({currentTarget:{dataset:{tab:'control'}}});},
  closeEmergencyControl(){this.closeDrawer();},
  promptBecomeReferee(){
    if(this.devPreview||!this.data.canEmergencyControl||this.data.loading)return;
    tapHaptic();
    this.setData({confirmModal:{visible:true,action:'becomeReferee',title:'退赛并转裁判？',content:'确认退出本场参战并切换为上帝视角裁判？该操作不可撤回，并将按剩余在场人数重新计算捕鼠目标。',confirmText:'确认转裁判',cancelText:'先不',confirmTone:'amber'}});
  },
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
  promptSupplyRelocation(){
    const {owner,supplyDropId,match,roomId,offline,loading}=this.data;
    if(!owner||!supplyDropId||match?.phase!=='CHASING'||offline||loading||this.devPreview)return;
    const req={matchId:match.id,dropId:supplyDropId,commandId:uuid()};
    if(this.data.drawer)this.closeDrawer();
    this._confirmCallback=async()=>{
      if(this.data.loading||this.data.offline||this.data.roomId!==roomId||this.data.match?.id!==req.matchId)return;
      this.setData({loading:true});
      try{await api.relocateSupply(roomId,req);await this.poll();}
      catch(e){this.setTransientError('重新投放失败：'+e.message);}
      finally{if(this.active)this.setData({loading:false});}
    };
    this.setData({confirmModal:{visible:true,action:'callback',title:'这个补给点无法到达？',
      content:'旧点本局停用，所有人的地图会同步换点。如果没有其他合格点，本场将停止投放。已领道具保留。',
      confirmText:'确认重新投放',cancelText:'取消',confirmTone:'amber'}});
  },
  promptBroadcast(e){
    const preset=e?.currentTarget?.dataset?.preset;
    if(!preset||this.devPreview||!this.data.canManage||this.data.offline||this.data.loading)return;
    const meta=preset==='last_2min'?{title:'进入最后 2 分钟？',content:'全员追逐倒计时将缩短到 2 分钟。剩余不足 2 分钟时，沿用当前剩余时间。'}:preset==='pause_hold'?{title:'暂停全场并广播？',content:'暂停全场计时，通知所有人原地等待。可恢复，不结算胜负。'}:{title:'全员集合指令',content:'向全体队员发送「全员到集合点报到」广播？'};
    this._pendingBroadcast={preset,matchId:this.data.match?.id};
    if(this.data.drawer&&this.data.drawerTab==='control')this.closeDrawer();
    this.setData({confirmModal:{visible:true,action:'broadcast',title:meta.title,content:meta.content,confirmText:'立即广播',cancelText:'取消',confirmTone:'amber'}});
  },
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
  async runExtend(minutes){
    if(![-5,-2,2,5,10].includes(minutes)||this.devPreview||!this.data.canManage||this.data.offline||this.data.loading)return;
    const m=this.data.match;
    if(!m||(m.phase!=='CHASING'&&!(m.phase==='PAUSED'&&m.resumePhase==='CHASING')))return;
    tapHaptic('medium');
    this.setData({loading:true});
    const key=m.id+':'+minutes;
    if(this._extendRetry?.key!==key)this._extendRetry={key,body:{matchId:m.id,commandId:uuid(),minutes}};
    const req=this._extendRetry;
    try{
      const snap=await api.extendTime(this.data.roomId,req.body);
      if(this._extendRetry===req)this._extendRetry=null;
      if(snap&&snap.match)this.apply(snap);
      else await this.poll();
    }catch(err){if(err?.code&&this._extendRetry===req)this._extendRetry=null;this.setTransientError('调时失败：'+err.message);}
    finally{if(this.active)this.setData({loading:false});}
  },
  quickExtend(e){
    const minutes=Number(e?.currentTarget?.dataset?.minutes);
    if(this.data.drawer&&this.data.drawerTab==='control')this.closeDrawer();
    return this.runExtend(minutes);
  },
  canFinishNow(){
    const m=this.data.match;
    return this.data.canManage&&!this.data.offline&&!this.devPreview&&(m?.phase==='CHASING'||m?.phase==='PAUSED'&&m.resumePhase==='CHASING');
  },
  promptFinishNow(){
    if(this.devPreview||!this.data.canManage||this.data.offline||!this.canFinishNow())return;
    if(this.data.drawer&&this.data.drawerTab==='control')this.closeDrawer();
    this.setData({confirmModal:{visible:true,matchId:this.data.match.id,action:'finishNow',title:'立即结算全场？',content:'全场结束后不可恢复。按服务端确认的当前核验进度计胜负，达标则猫队胜，否则鼠队胜。',confirmText:'立即结算',cancelText:'先不',confirmTone:'red'}});
  },
  openExtendSheet(){
    if(!this.data.canManage||this.data.offline||this.data.loading)return;
    const m=this.data.match;
    if(!m||(m.phase!=='CHASING'&&!(m.phase==='PAUSED'&&m.resumePhase==='CHASING')))return;
    tapHaptic();
    this.setData({extendSheetOpen:true});
  },
  closeExtendSheet(){if(this.data.extendSheetOpen)this.setData({extendSheetOpen:false});},
  onSelectExtend(e){
    const minutes=Number(e?.detail?.item?.value);
    this.closeExtendSheet();
    return this.runExtend(minutes);
  },
  openRulingModal(e){
    if(!this.data.canManage||this.data.terminal||this.data.offline)return;
    const d=e?.currentTarget?.dataset||{};
    if(!d.id)return;
    tapHaptic();
    this.setData({rulingModal:{visible:true,playerId:d.id,nickname:d.nickname||'成员',role:d.role||'mouse',status:d.status||'active',sosId:d.sos||'',isOutside:!!d.outside}});
  },
  focusSos(e){
    if(!this.data.canManage||this.data.terminal)return;
    const id=e?.currentTarget?.dataset?.id||this.data.sosList?.[0]?.playerId;
    if(!id)return;
    tapHaptic();
    const pt=(this.data.geoData?.points||[]).find(p=>p.id===id||p.piece?.id===id);
    if(pt&&Number.isFinite(pt.lat)&&Number.isFinite(pt.lng)){
      const key=pt.piece?.key||id;
      if(this.data.artMode||this.data.modelMode){
        mapCamera.manual(this);
        const c=this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt');
        if(!c?.focusPoint?.(key))c?.focusPoint?.(id);
      }else mapCamera.locate(this,{latitude:pt.lat,longitude:pt.lng},'gameMap',wx);
      this.openBoardCard({detail:{keys:[key]}});
      return;
    }
    const member=[...(this.data.cats||[]),...(this.data.mice||[])].find(p=>(p.id||p.playerId)===id);
    const sos=this.data.sosList?.find(x=>x.playerId===id);
    this.setData({rulingModal:{visible:true,playerId:id,nickname:member?.nickname||sos?.nickname||'成员',role:member?.role||'mouse',status:member?.status||'active',sosId:sos?.id||'',isOutside:!!member?.isOutside}});
  },
  async resolveSos(e){
    const d=e?.currentTarget?.dataset||{},modal=this.data.rulingModal||{};
    const playerId=d.id||modal.playerId,requestId=d.req||modal.sosId;
    if(!playerId||!requestId||this.devPreview||!this.data.canManage||this.data.offline||this.data.loading)return;
    tapHaptic('medium');
    this.setData({loading:true});
    try{
      const snap=await api.resolveSos(this.data.roomId,{matchId:this.data.match?.id,commandId:uuid(),playerId,requestId});
      if(modal.visible)this.setData({'rulingModal.visible':false});
      if(snap&&snap.match)this.apply(snap);
      else await this.poll();
    }catch(err){this.setTransientError('处理求助失败：'+err.message);}
    finally{if(this.active)this.setData({loading:false});}
  },
  closeRulingModal(){if(this.data.rulingModal?.visible)this.setData({'rulingModal.visible':false});},
  submitRuling(e){
    const action=e?.currentTarget?.dataset?.action,modal=this.data.rulingModal||{};
    if(!action||!modal.playerId||this.devPreview||!this.data.canManage||this.data.offline||this.data.loading)return;
    tapHaptic();
    const label={to_cat:'调整为猫队',to_mouse:'调整为鼠队',revive:'撤销核验并复活为鼠队',remove:'移出本场'}[action]||action;
    this._pendingRuling={playerId:modal.playerId,action};
    this.setData({'rulingModal.visible':false,confirmModal:{visible:true,action:'ruling',title:'确认裁判裁决？',content:`将「${modal.nickname||'成员'}」${label}，裁决立即生效并向全体成员推送通知。`,confirmText:'确认裁决',cancelText:'先不',confirmTone:action==='remove'?'red':action==='to_cat'?'amber':'green'}});
  },
  async executeRuling(playerId,action){
    if(!action||!playerId||this.devPreview||!this.data.canManage||this.data.offline||this.data.loading)return;
    tapHaptic('medium');
    this.setData({loading:true});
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
    this.setData({confirmModal:{visible:true,matchId:this.data.match.id,action:'cancel',title:'取消全场活动？',content:'全场结束，不可恢复，不计胜负。保留已有活动记录。',confirmText:'确认取消',cancelText:'先不',confirmTone:'red'}});
  },
  async leave() {
    if(done(this.data.match) && !this.data.devPreview){this.goHome();return;}
    if(this.devPreview){this.backToDev();return;}
    if(!this.data.match||this.data.offline||this.data.loading)return;
    const transfer=this.data.owner?'房主权限可能移交。':'';
    this.setData({confirmModal:{visible:true,matchId:this.data.match.id,action:'leave',title:'仅我退出？',content:transfer+'退出不可撤销，不会直接取消全场。人数变化可能调整目标或触发结算，胜负以服务端裁定为准。',confirmText:'确认退出',cancelText:'先不',confirmTone:'amber'}});
  },
  openSosModal(opts={}){
    this._confirmCallback=typeof opts.onConfirm==='function'?opts.onConfirm:null;
    this.setData({confirmModal:{visible:true,action:'callback',title:opts.title||'向本场主持人求助？',content:opts.content||'主持人将看到你的求助和最近有效定位。',confirmText:opts.confirmText||'发出求助',cancelText:opts.cancelText||'先不',confirmTone:opts.confirmTone||'red'}});
  },
  closeConfirmModal(){this._confirmCallback=null;this._pendingRuling=null;this._pendingBroadcast=null;if(this.data.confirmModal?.visible)this.setData({'confirmModal.visible':false});},
  async onConfirmModal(){
    if(!this.data.confirmModal?.visible)return;
    const {matchId}=this.data.confirmModal;
    const action=this.data.confirmModal?.action,cb=this._confirmCallback,ruling=this._pendingRuling,broadcastPreset=this._pendingBroadcast;
    this.closeConfirmModal();
    if(matchId&&(matchId!==this.data.match?.id||this.data.offline||done(this.data.match)||this.devPreview))return;
    if(action==='callback'&&cb){await cb();}
    else if(action==='becomeReferee'){await this.confirmBecomeReferee();}
    else if(action==='broadcast'&&broadcastPreset&&broadcastPreset.matchId===this.data.match?.id){await this.sendBroadcast({currentTarget:{dataset:{preset:broadcastPreset.preset}}});}
    else if(action==='ruling'&&ruling){await this.executeRuling(ruling.playerId,ruling.action);}
    else if(action==='cancel'){if(this.data.loading||!this.data.owner||this.data.match?.phase!=='PAUSED'||this.data.offline||this.devPreview)return;this.setData({loading:true});try{await api.cancel(this.data.roomId);await this.poll();}catch(e){this.setData({error:e.message});}finally{this.setData({loading:false});}}
    else if(action==='leave'){if(this.data.loading||this.devPreview||this.data.offline||done(this.data.match))return;this.setData({loading:true});try{await api.leave(this.data.roomId);if(typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}this.cleanup();wx.reLaunch({url:'/pages/index/index'});}catch(e){this.setData({error:e.message});}finally{if(this.active)this.setData({loading:false});}}
    else if(action==='emergency'){await this.emergency();}
    else if(action==='finishNow'){if(this.data.loading||!this.canFinishNow())return;this.setData({loading:true});try{const snap=await api.finishNow(this.data.roomId,{matchId:this.data.match?.id,commandId:uuid()});if(snap&&snap.match)this.apply(snap);else await this.poll();}catch(e){this.setTransientError('结算失败：'+e.message);}finally{if(this.active)this.setData({loading:false});}}
    else if(action==='openLocationSettings'){this.openLocationSettings();}
  },
  backToDev(){if(this.devPreview)wx.reLaunch({url:'/pages/dev/dev'});},
  backToRoom(){if(this.data.roomId){this.cleanup();wx.redirectTo({url:'/pages/room/room?roomId='+encodeURIComponent(this.data.roomId)});}else this.goHome();},
  goHome() { this.cleanup(); if(this.devPreview)this.backToDev();else wx.reLaunch({url:'/pages/index/index'}); },
  openTracks(e){
    const {match,owner,isReferee,offline,artMode,modelMode}=this.data;
    if(this.devPreview||offline||!done(match)||!match.id||this.lastSnapshot?.viewerId&&this.lastSnapshot.viewerId!==wx.getStorageSync('v2UserId'))return;
    const scope=e?.currentTarget?.dataset?.scope;
    const access=presentation.trackAccess({...match,owner,isReferee});
    if(!(scope==='all'&&access.canTrackAll||scope==='self'&&access.canTrackSelf))return;
    const layer=modelMode?'model':artMode?'pixel':'standard';
    wx.navigateTo({url:'/room-tools/pages/tracks/tracks?matchId='+encodeURIComponent(match.id)+'&scope='+scope+'&mapLayer='+layer});
  },
  replay(){
    if(!this.data.canReplay||this._replaying)return;
    this._replaying=true;this.setData({replayError:''});
    const fail=()=>{this._replaying=false;if(!this.unloaded)this.setData({replayError:'暂时无法返回房间，请重试'});};
    try{wx.redirectTo({url:this.devPreview?'/pages/room/room?devPreview=ready':'/pages/room/room?roomId='+encodeURIComponent(this.data.roomId),fail});}catch{fail();}
  }
});
function uuid() { return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:(r&3|8)).toString(16);}); }
