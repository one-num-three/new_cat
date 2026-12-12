const permissionDenied=e=>!e?.status&&/auth|deny|denied|permission|authorize|权限/i.test(e?.errMsg||e?.message||'');
const presentation=require('../../utils/presentation');
const {shouldApplyRoom}=require('../../utils/snapshot-v2');
const liveRoom=require('../../utils/room-live').create(require('../../utils/v2'),wx,{setInterval:(f,t)=>setInterval(f,t),clearInterval:id=>clearInterval(id),setTimeout:(f,t)=>setTimeout(f,t),clearTimeout:id=>clearTimeout(id)});
const teams=require('../../utils/team-config');
const venueGeometry=require('../../utils/venue-boundary');
const catalog=require('../../utils/venue-catalog'),resources=require('../../utils/venue-resources');
const api = require('../../utils/v2'); const location = require('../../utils/location-v2'); const preview = require('../../utils/dev-preview');
const tapHaptic=(type='light')=>{try{if(typeof wx!=='undefined'&&'vibrateShort' in wx)wx.vibrateShort({type});}catch{}};
const VENUE_THUMBS={'xuanwu-v4':'/assets/sdv-v1/thumb-xuanwu.jpg','seu-jiulonghu-v1':'/assets/sdv-v1/thumb-jiulonghu.jpg','seu-sipailou-v1':'/assets/sdv-v1/thumb-sipailou.jpg'};
const DEFAULT_TEAM_REC={total:8,catMin:2,catMax:3,mouseMin:5,mouseMax:6,cats:2,mice:6,target:4,catRange:'2–3人',mouseRange:'5–6人',ratioLabel:'按猫约20%–35%参考配比',summary:'猫 2–3人 · 鼠 5–6人'};
const localRecommend=total=>{
  if(!Number.isInteger(total)||total<2||total>60)return null;
  if(total===2)return {total:2,catMin:1,catMax:1,mouseMin:1,mouseMax:1,cats:1,mice:1,target:1,catRange:'1人',mouseRange:'1人',ratioLabel:'2人测试局（各半50%）',summary:'参考：猫 1人 · 鼠 1人'};
  const catMin=Math.max(1,Math.round(total*0.2));
  const catMax=Math.max(catMin,Math.min(total-1,total===4?2:Math.round(total*0.35)));
  const mouseMin=total-catMax,mouseMax=total-catMin;
  const cats=total<=4?1:Math.max(catMin,Math.min(catMax,Math.round(total*0.28)));
  const mice=total-cats,target=Math.ceil(mice*0.6);
  const fmt=(a,b)=>a===b?a+'人':a+'–'+b+'人';
  return {total,catMin,catMax,mouseMin,mouseMax,cats,mice,target,catRange:fmt(catMin,catMax),mouseRange:fmt(mouseMin,mouseMax),ratioLabel:'按猫约20%–35%参考配比',summary:'猫 '+fmt(catMin,catMax)+' · 鼠 '+fmt(mouseMin,mouseMax)};
};
const recommendTeams=n=>(typeof teams.recommend==='function'?teams.recommend:localRecommend)(n);
const validateTeamTarget=(total,cats,mice,target)=>{
  const err=teams.validate(total,cats,mice,target);
  if(err)return err;
  if(!Number.isInteger(target)||target<1)return '捕鼠目标请填写至少1人的整数';
  if(target>mice)return '捕鼠目标不能超过鼠队人数（'+mice+'人）';
  return '';
};
const makeUuid=()=>'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3|8)).toString(16);});
function avatarIndex(id){const s=String(id||'');let h=0;for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))&255;return h%8;}
const buildMapPreview=(v,simulatedPositions=[],roster=[])=>{
  if(!v||!Number.isFinite(v.lat)||!Number.isFinite(v.lng))return {mapPreviewLat:0,mapPreviewLng:0,mapPreviewScale:15,mapPreviewPolygons:[],mapPreviewCircles:[],mapPreviewMarkers:[]};
  let lat=v.lat,lng=v.lng,scale=15;
  const polygons=[],circles=[];
  if(Array.isArray(v.boundary)&&v.boundary.length>=3){
    const pts=v.boundary.map(p=>({latitude:p.lat,longitude:p.lng}));
    polygons.push({points:pts,strokeColor:'#2c6122',strokeWidth:3,fillColor:'#4a943b33'});
    const lats=v.boundary.map(p=>p.lat),dLngs=v.boundary.map(p=>((p.lng-v.lng+540)%360)-180);
    const minLat=Math.min(...lats),maxLat=Math.max(...lats),minDLng=Math.min(...dLngs),maxDLng=Math.max(...dLngs);
    lat=(minLat+maxLat)/2;lng=((v.lng+(minDLng+maxDLng)/2+540)%360)-180;
    const spanM=Math.max((maxLat-minLat)*111320,(maxDLng-minDLng)*111320*Math.cos(lat*Math.PI/180));
    scale=spanM>1800?13:spanM>900?14:spanM>420?15:16;
  }else if(Number.isFinite(v.radiusM)){
    circles.push({latitude:v.lat,longitude:v.lng,radius:v.radiusM,color:'#2c6122',strokeWidth:2,fillColor:'#4a943b33'});
    scale=v.radiusM>350?14:v.radiusM>180?15:16;
  }
  const markers=[{id:1,latitude:v.lat,longitude:v.lng,iconPath:'/assets/map-markers-v3/venue.png',width:34,height:34,anchor:{x:63/192,y:161/192},callout:{content:'集合点',display:'BYCLICK',padding:4,borderRadius:2,borderWidth:2,borderColor:'#7b3c14',bgColor:'#fcf5e3',color:'#4f2710',fontSize:11,textAlign:'center'}}];
  const simulated=new Map(roster.filter(p=>p.simulated).map(p=>[p.id,p.nickname]));
  for(const fix of simulatedPositions){
    if(!simulated.has(fix.id)||!Number.isFinite(fix.lat)||!Number.isFinite(fix.lng))continue;
    markers.push({id:markers.length+1,latitude:fix.lat,longitude:fix.lng,iconPath:'/assets/map-markers-v3/ally.png',width:24,height:24,
      callout:{content:simulated.get(fix.id)+' · 测试模拟',display:'ALWAYS',padding:3,borderRadius:4,bgColor:'#fffefa',color:'#4d3f78',fontSize:10}});
  }
  return {mapPreviewLat:lat,mapPreviewLng:lng,mapPreviewScale:scale,mapPreviewPolygons:polygons,mapPreviewCircles:circles,mapPreviewMarkers:markers};
};
Page({
  onResize(e) { this.setData(presentation.resize(e)); },
  data:{ roomScrollTop:0,rosterScrollTop:0,updatedCard:'',navHeight:64, statusHeight:20, viewportWidth:390, viewportHeight:844, safeBottom:0, fontScale:1, themeMode:'day', nightMode:false, mouseTeamVision:false, supplySupported:false, supplyEnabled:false, hostMode:'player', isReferee:false, refereeId:'', lobbyRoles:{}, participantCount:0, mapPreviewLat:0, mapPreviewLng:0, mapPreviewScale:15, mapPreviewPolygons:[], mapPreviewCircles:[], mapPreviewMarkers:[], needSetting:false, bgLocReady:true, bgTipDismissed:false, mapId:catalog.DEFAULT_ID,nativeOnly:false,venueOptions:catalog.options,venueMapIndex:0,venueName:catalog.get().label,venueSource:catalog.get().src,venueThumb:VENUE_THUMBS[catalog.DEFAULT_ID]||'',venueResource:'ready',venueSummaryText:'',roomId:'', code:'', connection:'', roster:[], rules:null, owner:false, total:8, totals:[6,7,8,9,10,11,12], venue:null, catsCount:2, miceCount:6, teamRec:DEFAULT_TEAM_REC, teamError:'', editingField:'', targetCount:4, targetCustom:false, ready:false, readyBusy:false, readyCount:0, canStart:false, earlyStart:false, earlyStartModalOpen:false, earlyStartContent:'', startHint:'等待成员加入', error:'', loading:false, match:null, devPreview:false, locationSignal:null, signalModalOpen:false, signalModalContent:'', signalModalNeedSetting:false, venueMapSheetOpen:false, venueMapSheetItems:[], inviteModalOpen:false, inviteQrImage:'', inviteQrLoading:false, inviteQrError:'', inviteJoinHint:'', leaveModalOpen:false, deleteModalOpen:false, roomClosedModalOpen:false, memberSheetOpen:false, memberSheetTitle:'', memberSheetItems:[], memberTargetId:'', memberTargetName:'', memberTargetRole:'', kickModalOpen:false, kickTargetId:'', kickTargetName:'', teamModalOpen:false, editTotal:8, editCats:2, editMice:6, editTarget:4, editTargetCustom:false, editTeamRec:DEFAULT_TEAM_REC, editTeamError:'', teamSaving:false, editField:'', copyTip:'' },
  openGuide(){this.setData({guideOpen:true});},
  closeGuide(){this.setData({guideOpen:false});},
  onLoad(options={}) { this.devPreview=preview.accepts(options.devPreview);this.previewInvite=this.devPreview&&options.devPreview==='invite';if(options.devPreview && !this.devPreview){this.previewDenied=true;wx.reLaunch({url:'/pages/index/index'});return;}this.creating=options.mode==='create' || options.devPreview==='create' && this.devPreview;const patch={...presentation.metrics(),foregroundDenied:options.locDenied==='1',catsCount:2,targetCount:4,targetCustom:false,roomId:options.roomId || '',devPreview:this.devPreview};if(this.creating&&!this.devPreview&&!options.mapId){const nativeImg=catalog.get('native-gcj02-v1');if(nativeImg){Object.assign(patch,{mapId:nativeImg.id,nativeOnly:true,venueName:nativeImg.label,venueSource:nativeImg.src,venueThumb:'',venueMapIndex:catalog.options.findIndex(x=>x.id===nativeImg.id),venueResource:'ready'});}}if(this.creating&&api.config.localTestIdentities&&!this.devPreview)patch.totals=[2,6,7,8,9,10,11,12];this.setData(patch); },
  async onShow() { if(this.previewDenied)return;if(this._resourceHide){this._resourceHide=false;return;}this.active=true;this.restoreEditorPosition();this.checkBgLocation();this.fetching=false;this.lifecycle=(this.lifecycle||0)+1;if(this.data.loading||this.data.readyBusy||this.data.teamSaving)this.setData({loading:false,readyBusy:false,teamSaving:false});try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}if(!this._onNetChange&&!this.devPreview&&typeof wx!=='undefined'&&typeof wx.onNetworkStatusChange==='function'){this._onNetChange=res=>{if(res?.isConnected&&this.active&&!this.devPreview&&this.data.roomId){this.reconnectAttempt=0;this.refresh();if(!this.socketOpen)this.startSocket?.();}};wx.onNetworkStatusChange(this._onNetChange);}if(this.devPreview){if(!this._previewSeeded){this._previewSeeded=true;this.applyRoom(this.previewRoom || preview.roomData(this.creating?'create':'ready'));if(this.previewInvite)this.invite();}return;}this.updateTitle();const run=this.lifecycle;if(this.data.roomId) { try { await api.session();if(!this.active || run!==this.lifecycle)return; if(/^[0-9A-F]{10}$/.test(this.data.roomId)) { let r;try{r=await api.join(this.data.roomId,wx.getStorageSync('nickname') || '成员');}catch(e){if(e?.code==='UNAUTHENTICATED'&&typeof api.session==='function'){await api.session();if(!this.active||run!==this.lifecycle)return;r=await api.join(this.data.roomId,wx.getStorageSync('nickname') || '成员');}else throw e;}if(!this.active || run!==this.lifecycle)return;this.setData({roomId:r.roomId}); wx.setStorageSync('v2RoomId',r.roomId); } this.retryAttempt=0;this.begin(); } catch(e) { if(this.active && run===this.lifecycle){this.setData({error:'连接房间失败：'+e.message});this.scheduleRetry(e);} } } },
  updateTitle(){wx.setNavigationBarTitle?.({title:this.data.roomId?'活动准备':'创建活动'});},
  applyRoom(changes){const image=catalog.get(changes.venue?.mapId||this.data.mapId);let artToLoad=false;if(image){const readyArt=!!image.nativeOnly||this.devPreview||(typeof resources.ready==='function'?resources.ready(image.id):true);artToLoad=!readyArt;changes={...changes,mapId:image.id,nativeOnly:!!image.nativeOnly,venueName:image.label,venueSource:image.src,venueThumb:VENUE_THUMBS[image.id]||'',venueResource:readyArt?'ready':'loading',venueMapIndex:catalog.options.findIndex(x=>x.id===image.id)};}if(this.devPreview)this.previewRoom={...this.previewRoom,...changes};const roster=changes.roster || this.data.roster,rosterAvatars={};for(const p of roster)rosterAvatars[p.id]=avatarIndex(p.id);const rulesObj=changes.rules || this.data.rules,total=rulesObj?.total || this.data.total,hostMode=changes.hostMode || this.data.hostMode || 'player',owner=Object.prototype.hasOwnProperty.call(changes,'owner')?!!changes.owner:!!this.data.owner,isReferee=Object.prototype.hasOwnProperty.call(changes,'isReferee')?!!changes.isReferee:!!this.data.isReferee;const lobbyRoles=(owner || isReferee)?(changes.lobbyRoles || this.data.lobbyRoles || {}):{};const participants=roster.filter(p=>!p.isReferee),participantCount=participants.length,readyCount=participants.filter(p=>p.ready).length;const readyNow=Object.prototype.hasOwnProperty.call(changes,'ready')?!!changes.ready:!!this.data.ready;const fullReady=participantCount===total && readyCount===total;const canStart=readyCount>=2 && (isReferee || readyNow);const earlyStart=canStart && !fullReady;const startHint=fullReady?'可以开始':earlyStart?'可提前开局（已就绪 '+readyCount+'/'+total+' 人）':participantCount<total?'差 '+(total-participantCount)+' 人':(total-readyCount)+' 人未就绪';const catsCount=rulesObj?.cats ?? this.data.catsCount,miceCount=rulesObj?.mice ?? (total-catsCount),defTarget=Math.ceil((total-catsCount)*.6),targetCount=Number.isInteger(rulesObj?.target)?rulesObj.target:defTarget;const hidingSec=Math.max(30,Math.round((rulesObj?.customHidingMs||(rulesObj?.hidingMs===30000?60000:(rulesObj?.hidingMs||60000)))/1000)),chaseMin=Math.max(3,Math.round((rulesObj?.chasingMs||360000)/60000)),supplyOn=Object.prototype.hasOwnProperty.call(changes,'supplyEnabled')?!!changes.supplyEnabled:!!this.data.supplyEnabled,detailSummaryText='躲藏 '+hidingSec+'秒 · 追逐 '+chaseMin+'分'+(supplyOn?' · 道具开':'');const venuePatch=Object.prototype.hasOwnProperty.call(changes,'venue')?{venueSummaryText:this.venueSummary(changes.venue),...buildMapPreview(changes.venue,changes.lobbySimulatedPositions,roster)}:{};if(changes.venue&&!this.devPreview)location.setDevtoolsAnchor?.(changes.venue,changes.roomId||this.data.roomId);this.setData({...changes,rosterAvatars,...venuePatch,hostMode,owner,isReferee,lobbyRoles,participantCount,total,catsCount,miceCount,detailSummaryText,teamRec:recommendTeams(total)||this.data.teamRec,targetCount,targetCustom:targetCount!==defTarget,readyCount,canStart,earlyStart,startHint});this.updateTitle();if(artToLoad&&!this.data.roomId&&this.active)this.loadVenueArt();},
  onHide() { if(resources.isBootstrapping?.()){this._resourceHide=true;return;} this.stop(); }, onUnload() { this.unloaded=true;this._resourceHide=false;if(this._onNetChange&&typeof wx!=='undefined'&&typeof wx.offNetworkStatusChange==='function'){try{wx.offNetworkStatusChange(this._onNetChange);}catch{}}this._onNetChange=null;this.stop(); },
  stop() { this.active=false;if(this.data.loading||this.data.readyBusy||this.data.teamSaving)this.setData({loading:false,readyBusy:false,teamSaving:false});const socket=this.socket;this.socket=null;this.socketOpen=false;clearInterval(this.heartbeatTimer);clearTimeout(this.connectTimer);clearTimeout(this.reconnectTimer);this.heartbeatTimer=null;this.connectTimer=null;this.reconnectTimer=null;try{clearTimeout(this.copyResetTimer);}catch{}this.copyResetTimer=null;if(socket)socket.close();this.fetchSerial=(this.fetchSerial||0)+1;this.fetching=false;this.venueResourceSerial=(this.venueResourceSerial||0)+1;this.inviteSerial=(this.inviteSerial||0)+1;this.removeInviteImage?.();this.lifecycle=(this.lifecycle||0)+1;clearInterval(this.pollTimer);clearInterval(this.locTimer);clearTimeout(this.retryTimer);this.pollTimer=null;this.locTimer=null;this.retryTimer=null;this.locationPromise=null; },
  clearError(){this.setData({error:'',needSetting:false});},
  checkBgLocation(){
    if(this.devPreview||typeof wx.getSetting!=='function')return;
    const seq=this.settingSeq=(this.settingSeq||0)+1;
    wx.getSetting({success:r=>{
      if(!this.active||this.unloaded||seq!==this.settingSeq)return;
      const auth=r.authSetting||{},fg=auth['scope.userLocation'];
      this.setData({bgLocReady:!!auth['scope.userLocationBackground'],
        ...(typeof fg==='boolean'?{foregroundDenied:!fg}:{}),
        ...(fg&&this.data.foregroundDenied?{needSetting:false,error:''}:{})});
    }});
  },
  dismissBgTip(){this.setData({bgTipDismissed:true});},
  openPermSettings(){
    tapHaptic();
    wx.openSetting({success:r=>{
      if(this.unloaded)return;
      const auth=r.authSetting||{},fg=!!auth['scope.userLocation'];
      this.settingSeq=(this.settingSeq||0)+1;
      this.setData({foregroundDenied:!fg,needSetting:!fg,bgLocReady:!!auth['scope.userLocationBackground'],
        error:fg?'':'请允许使用位置，或在手机系统设置中为微信开启定位。'});
      if(fg&&this.active&&this.data.roomId&&!this.data.isReferee)this.requestLocation().catch(()=>{});
    }});
  },
  scheduleRetry(error) { if(!this.active || this.retryTimer || error.code && !/^(?:HTTP_5|RATE_LIMITED$)/.test(error.code))return;const delay=Math.min(15000,3000*2**Math.min(this.retryAttempt||0,3));this.retryAttempt=(this.retryAttempt||0)+1;this.retryTimer=setTimeout(()=>{this.retryTimer=null;if(this.active)this.onShow();},delay); },
  selectTotal(e) { const total=this.data.totals[Number(e.detail.value)],rec=recommendTeams(total);if(!rec)return;const target=this.data.targetCustom?this.data.targetCount:rec.target;this.setData({total,catsCount:rec.cats,miceCount:rec.mice,teamRec:rec,targetCount:target,teamError:this.data.targetCustom?validateTeamTarget(total,rec.cats,rec.mice,target):teams.validate(total,rec.cats,rec.mice)}); },
  applyPreset(e) { const total=Number(e.currentTarget.dataset.total),rec=recommendTeams(total);if(!rec)return;tapHaptic();const target=this.data.targetCustom?this.data.targetCount:rec.target;this.setData({total:rec.total,catsCount:rec.cats,miceCount:rec.mice,teamRec:rec,error:'',targetCount:target,teamError:this.data.targetCustom?validateTeamTarget(rec.total,rec.cats,rec.mice,target):teams.validate(rec.total,rec.cats,rec.mice)}); },
  applyRecommendedTeams(){const rec=recommendTeams(this.data.total);if(!rec){this.setData({teamError:'请先填写 2–60 的总人数'});return;}tapHaptic();const target=this.data.targetCustom?this.data.targetCount:rec.target;this.setData({total:rec.total,catsCount:rec.cats,miceCount:rec.mice,teamRec:rec,targetCount:target,teamError:this.data.targetCustom?validateTeamTarget(rec.total,rec.cats,rec.mice,target):teams.validate(rec.total,rec.cats,rec.mice),error:''});},
  selectHostMode(e){
    if(this.data.roomId||this.data.loading)return;
    const mode=e?.currentTarget?.dataset?.mode;
    if(mode!=='referee'&&mode!=='player')return;
    if(mode===this.data.hostMode)return;
    tapHaptic();
    this.setData({hostMode:mode,error:''});
  },
  openSignalModal(){
    tapHaptic();
    const sig=this.data.locationSignal;
    const text=sig?.text || '等待定位';
    const detail=sig?.detail ? `\n定位说明：${sig.detail}` : '';
    const need=!this.devPreview && (!sig || sig.level===0);
    this.setData({
      signalModalOpen:true,
      signalModalNeedSetting:need,
      signalModalContent:`当前定位状态：${text}${detail}\n后台定位需在设置中选「使用时和离开后」；若未开启，对局中请保持亮屏在前台运行。`
    });
  },
  closeSignalModal(){this.setData({signalModalOpen:false});},
  confirmSignalModal(){
    const need=!!this.data.signalModalNeedSetting;
    this.setData({signalModalOpen:false});
    if(need)this.openPermSettings();
  },
  openVenueActionSheet(){
    this.openVenueEditor();
  },
  openVenueMapSheet(){
    if(this.data.roomId||this.data.loading)return;
    const items=catalog.options.map((item,idx)=>({id:String(idx),label:item.label,hint:item.id===this.data.mapId?'当前地图':''}));
    this.setData({venueMapSheetOpen:true,venueMapSheetItems:items});
  },
  closeVenueMapSheet(){this.setData({venueMapSheetOpen:false});},
  onSelectVenueMapItem(e){
    const idx=Number(e.detail?.id);
    this.closeVenueMapSheet();
    if(Number.isInteger(idx))this.selectVenueMap({detail:{value:idx}});
  },
  teamFocus(e){this.setData({editingField:e.currentTarget.dataset.field});},
  teamBlur(){this.setData({editingField:''});},
  teamInput(e){
    const field=e?.currentTarget?.dataset?.field;
    if(!['total','catsCount','miceCount'].includes(field))return;
    const raw=e.detail?.value;
    const value=raw===''||raw===undefined||raw===null?'':Number(raw);
    const next={total:this.data.total,catsCount:this.data.catsCount,miceCount:this.data.miceCount,[field]:value};
    if(field==='total'&&Number.isInteger(value)&&value>=2&&value<=60){
      const rec=recommendTeams(value);
      const cats=Math.max(1,Math.min(value-1,Number.isInteger(next.catsCount)?next.catsCount:(rec?.cats||1)));
      next.catsCount=cats;
      next.miceCount=value-cats;
    }else if(field!=='total'&&Number.isInteger(next.total)&&next.total>=2&&next.total<=60&&Number.isInteger(value)&&value>=0&&value<=next.total){
      if(field==='catsCount')next.miceCount=next.total-value;
      else next.catsCount=next.total-value;
    }
    const defaultTarget=Number.isInteger(next.miceCount)&&next.miceCount>0?Math.ceil(next.miceCount*.6):0;
    const targetCount=this.data.targetCustom?this.data.targetCount:defaultTarget;
    const teamError=this.data.targetCustom?validateTeamTarget(next.total,next.catsCount,next.miceCount,targetCount):teams.validate(next.total,next.catsCount,next.miceCount);
    const patch={total:next.total,catsCount:next.catsCount,miceCount:next.miceCount,error:'',teamError,targetCount};
    if(field==='total')patch.teamRec=recommendTeams(value);
    this.setData(patch);
  },
  targetInput(e){
    const raw=e?.detail?.value;
    const value=raw===''||raw===undefined||raw===null?'':Number(raw);
    const def=Number.isInteger(this.data.miceCount)&&this.data.miceCount>0?Math.ceil(this.data.miceCount*.6):0;
    const err=validateTeamTarget(this.data.total,this.data.catsCount,this.data.miceCount,value);
    this.setData({targetCount:value,targetCustom:value!==def,error:'',teamError:err});
  },
  stepTarget(e){
    const delta=Number(e?.currentTarget?.dataset?.delta);
    if(!delta||!Number.isInteger(this.data.miceCount)||this.data.miceCount<1)return;
    tapHaptic();
    const def=Math.ceil(this.data.miceCount*.6);
    const cur=Number.isInteger(this.data.targetCount)?this.data.targetCount:def;
    const next=Math.max(1,Math.min(this.data.miceCount,cur+delta));
    this.setData({targetCount:next,targetCustom:next!==def,error:'',teamError:validateTeamTarget(this.data.total,this.data.catsCount,this.data.miceCount,next)});
  },
  resetTargetDefault(){
    if(!Number.isInteger(this.data.miceCount)||this.data.miceCount<1)return;
    tapHaptic();
    const next=Math.ceil(this.data.miceCount*.6);
    this.setData({targetCount:next,targetCustom:false,error:'',teamError:validateTeamTarget(this.data.total,this.data.catsCount,this.data.miceCount,next)});
  },
  onTapTeamSummary(){
    if(this.data.owner&&(!this.data.match||['FINISHED','CANCELLED'].includes(this.data.match.phase)))this.openTeamModal();
  },
  validateEditTeams(total,cats,mice,target){
    const err=validateTeamTarget(total,cats,mice,target);
    if(err)return err;
    const cur=this.data.hostMode==='referee'?this.data.participantCount:this.data.roster.length;
    if(total<cur)return '总人数不能少于当前已进房人数（'+cur+'人）';
    return '';
  },
  openTeamModal(prefillTotal){
    if(!this.data.owner||this.data.loading||this.data.teamSaving)return;
    if(this.data.match&&!['FINISHED','CANCELLED'].includes(this.data.match.phase))return;
    tapHaptic();
    const baseTotal=Number.isInteger(prefillTotal)?prefillTotal:(this.data.rules?.total||this.data.total||8);
    const rec=recommendTeams(baseTotal);
    const cats=Number.isInteger(prefillTotal)&&rec?rec.cats:(Number.isInteger(this.data.rules?.cats)?this.data.rules.cats:this.data.catsCount);
    const mice=Number.isInteger(prefillTotal)&&rec?rec.mice:(Number.isInteger(this.data.rules?.mice)?this.data.rules.mice:(baseTotal-cats));
    const defTarget=mice>0?Math.ceil(mice*.6):1;
    const curTarget=Number.isInteger(this.data.rules?.target)?this.data.rules.target:this.data.targetCount;
    const isCustomNow=Number.isInteger(curTarget)&&Number.isInteger(this.data.miceCount)&&this.data.miceCount>0&&curTarget!==Math.ceil(this.data.miceCount*.6);
    const target=Number.isInteger(prefillTotal)?(isCustomNow?Math.max(1,Math.min(mice,curTarget)):defTarget):(Number.isInteger(curTarget)&&curTarget>=1?Math.min(mice,curTarget):defTarget);
    this.setData({teamModalOpen:true,editTotal:baseTotal,editCats:cats,editMice:mice,editTarget:target,editTargetCustom:target!==defTarget,editTeamRec:rec,editTeamError:this.validateEditTeams(baseTotal,cats,mice,target),editField:''});
  },
  openTeamModalForRoster(){const cur=this.data.hostMode==='referee'?this.data.participantCount:this.data.roster.length;this.openTeamModal(Math.max(2,Math.min(60,cur)));},
  closeTeamModal(){this.setData({teamModalOpen:false,editField:'',editTeamError:''});},
  editTeamFocus(e){this.setData({editField:e.currentTarget.dataset.field});},
  editTeamBlur(){this.setData({editField:''});},
  editTeamInput(e){
    const field=e?.currentTarget?.dataset?.field;
    if(!['editTotal','editCats'].includes(field))return;
    const raw=e.detail?.value;
    const value=raw===''||raw===undefined||raw===null?'':Number(raw);
    const next={editTotal:this.data.editTotal,editCats:this.data.editCats,editMice:this.data.editMice,[field]:value};
    if(field==='editTotal'&&Number.isInteger(value)&&value>=2&&value<=60){
      const rec=recommendTeams(value);
      const cats=Math.max(1,Math.min(value-1,Number.isInteger(next.editCats)?next.editCats:(rec?.cats||1)));
      next.editCats=cats;
      next.editMice=value-cats;
    }else if(field==='editCats'&&Number.isInteger(next.editTotal)&&next.editTotal>=2&&next.editTotal<=60&&Number.isInteger(value)&&value>=0&&value<=next.editTotal){
      next.editMice=next.editTotal-value;
    }
    const defTarget=Number.isInteger(next.editMice)&&next.editMice>0?Math.ceil(next.editMice*.6):0;
    const target=this.data.editTargetCustom?this.data.editTarget:defTarget;
    const patch={
      editTotal:next.editTotal,
      editCats:next.editCats,
      editMice:next.editMice,
      editTarget:target,
      editTeamError:this.validateEditTeams(next.editTotal,next.editCats,next.editMice,target)
    };
    if(field==='editTotal')patch.editTeamRec=recommendTeams(value);
    this.setData(patch);
  },
  editTargetInput(e){
    const raw=e?.detail?.value;
    const value=raw===''||raw===undefined||raw===null?'':Number(raw);
    const def=Number.isInteger(this.data.editMice)&&this.data.editMice>0?Math.ceil(this.data.editMice*.6):0;
    this.setData({editTarget:value,editTargetCustom:value!==def,editTeamError:this.validateEditTeams(this.data.editTotal,this.data.editCats,this.data.editMice,value)});
  },
  stepEditTarget(e){
    const delta=Number(e?.currentTarget?.dataset?.delta);
    if(!delta||!Number.isInteger(this.data.editMice)||this.data.editMice<1)return;
    tapHaptic();
    const def=Math.ceil(this.data.editMice*.6);
    const cur=Number.isInteger(this.data.editTarget)?this.data.editTarget:def;
    const next=Math.max(1,Math.min(this.data.editMice,cur+delta));
    this.setData({editTarget:next,editTargetCustom:next!==def,editTeamError:this.validateEditTeams(this.data.editTotal,this.data.editCats,this.data.editMice,next)});
  },
  resetEditTargetDefault(){
    if(!Number.isInteger(this.data.editMice)||this.data.editMice<1)return;
    tapHaptic();
    const next=Math.ceil(this.data.editMice*.6);
    this.setData({editTarget:next,editTargetCustom:false,editTeamError:this.validateEditTeams(this.data.editTotal,this.data.editCats,this.data.editMice,next)});
  },
  applyEditRecommendedTeams(){
    const rec=recommendTeams(this.data.editTotal);
    if(!rec){this.setData({editTeamError:'请先填写 2–60 的总人数'});return;}
    tapHaptic();
    const target=this.data.editTargetCustom?Math.max(1,Math.min(rec.mice,Number.isInteger(this.data.editTarget)?this.data.editTarget:rec.target)):rec.target;
    this.setData({editTotal:rec.total,editCats:rec.cats,editMice:rec.mice,editTarget:target,editTargetCustom:target!==rec.target,editTeamRec:rec,editTeamError:this.validateEditTeams(rec.total,rec.cats,rec.mice,target)});
  },
  fillRosterCountInModal(){
    const cur=this.data.hostMode==='referee'?this.data.participantCount:this.data.roster.length;
    const total=Math.max(2,Math.min(60,cur));
    const rec=recommendTeams(total);
    if(!rec)return;
    tapHaptic();
    const target=this.data.editTargetCustom&&Number.isInteger(this.data.editTarget)?Math.max(1,Math.min(rec.mice,this.data.editTarget)):rec.target;
    this.setData({editTotal:rec.total,editCats:rec.cats,editMice:rec.mice,editTarget:target,editTargetCustom:target!==rec.target,editTeamRec:rec,editTeamError:this.validateEditTeams(rec.total,rec.cats,rec.mice,target)});
  },
  fillTwoPlayersInModal(){
    const rec=recommendTeams(2);
    if(!rec)return;
    tapHaptic();
    this.setData({editTotal:rec.total,editCats:rec.cats,editMice:rec.mice,editTarget:rec.target,editTargetCustom:false,editTeamRec:rec,editTeamError:this.validateEditTeams(rec.total,rec.cats,rec.mice,rec.target)});
  },
  async confirmTeamModal(){
    if(!this.data.owner||this.data.loading||this.data.teamSaving)return;
    const total=this.data.editTotal,cats=this.data.editCats,mice=this.data.editMice,target=this.data.editTarget;
    const err=this.validateEditTeams(total,cats,mice,target);
    if(err){this.setData({editTeamError:err});return;}
    tapHaptic();
    if(this.devPreview){
      const baseRules=this.data.rules||{};
      this.applyRoom({rules:{...baseRules,version:'pilot-0.3',total,cats,mice,target}});
      this.closeTeamModal();
      return;
    }
    if(!this.data.roomId)return;
    const body={commandId:makeUuid(),expectedVersion:this.data.matchVersion,total,cats,mice,target};
    this.setData({teamSaving:true,editTeamError:''});
    try{
      await api.teams(this.data.roomId,body);
      await this.refresh();
      if(this.active)this.closeTeamModal();
    }catch(e){
      if(!this.active)return;
      if(e?.code==='VERSION_CONFLICT'){
        await this.refresh().catch(()=>{});
        if(this.active)this.setData({editTeamError:'房间状态已更新，请核对后再次确认'});
      }else if(e?.code==='HTTP_404'||e?.code==='NOT_FOUND'){
        this.setData({editTeamError:'当前线上服务更新后支持房内改人数，可返回重创（创建页已支持2–60人填空）'});
      }else if(e?.code==='INVALID_CONFIG'){
        this.setData({editTeamError:'当前线上服务更新后支持自定捕鼠目标，可先点「恢复60%」再试'});
      }else{
        this.setData({editTeamError:e.message||'修改失败'});
      }
    }finally{
      if(this.active)this.setData({teamSaving:false});
      else this.data.teamSaving=false;
    }
  },
  useNativeMap(){const index=catalog.options.findIndex(x=>x.id==='native-gcj02-v1');if(this.data.mapId!=='native-gcj02-v1')this.selectVenueMap({detail:{value:index}});this.openVenueEditor();},
  selectVenuePill(e){this.selectVenueMap({detail:{value:Number(e.currentTarget.dataset.index)}});},
  selectVenueMap(e){if(this.data.roomId||this.data.loading)return;const item=catalog.options[Number(e.detail.value)];if(!item)return;const image=catalog.get(item.id);if(this.devPreview&&this.previewRoom)this.previewRoom.venue=null;const readyNow=!!image.nativeOnly||this.devPreview||resources.ready(image.id);this.setData({mapId:image.id,venueMapIndex:Number(e.detail.value),nativeOnly:!!image.nativeOnly,venueName:image.label,venueSource:image.src,venueThumb:VENUE_THUMBS[image.id]||'',venueResource:readyNow?'ready':'loading',venue:null,error:''});if(!readyNow)this.loadVenueArt();},
  loadVenueArt(){const image=catalog.get(this.data.mapId),run=this.venueResourceSerial=(this.venueResourceSerial||0)+1;if(!image)return;if(resources.ready(image.id)){if(this.data.venueResource!=='ready')this.setData({venueResource:'ready'});return;}if(this.data.venueResource!=='loading')this.setData({venueResource:'loading'});resources.ensure(image.id).then(()=>{if(this.active&&run===this.venueResourceSerial)this.setData({venueResource:'ready'});},e=>{if(this.active&&run===this.venueResourceSerial)this.setData({venueResource:'error',error:e.message});});},
  chooseVenue(){if(catalog.get(this.data.mapId)?.nativeOnly){this.openVenueEditor();return;}if(this.data.venue?.boundary){this.openVenueEditor();return;}const id=this.data.mapId;if(this.devPreview){const image=catalog.get(id),p=image.demoPoints?.[0]||{lat:32.0584,lng:118.7968};this.setData({venue:{...p,mapId:id,radiusM:200,confirmed:true},venueSummaryText:'活动范围：半径 200 米',error:'',needSetting:false});return;}const run=this.lifecycle;wx.getLocation({type:'gcj02',isHighAccuracy:true,success:p=>{if(!this.active||run!==this.lifecycle||id!==this.data.mapId)return;const point={lat:p.latitude,lng:p.longitude};if(!catalog.contains(id,point)){this.setData({venue:null,needSetting:false,error:'当前位置不在所选场地范围，请切换场地或改用地图框选'});return;}this.setData({venue:{...point,mapId:id,radiusM:200,confirmed:true},venueSummaryText:'活动范围：半径 200 米',error:'',needSetting:false});},fail:()=>{if(this.active&&run===this.lifecycle&&id===this.data.mapId)this.setData({error:'无法获取位置，请先授权定位',needSetting:true});}});},
  async create() { const teamError=validateTeamTarget(this.data.total,this.data.catsCount,this.data.miceCount,this.data.targetCount);if(teamError){this.setData({teamError,error:teamError});return;}const hasCustomTarget=Number.isInteger(this.data.targetCount)&&this.data.targetCount!==Math.ceil(this.data.miceCount*.6);const hostMode=this.data.hostMode==='referee'?'referee':'player';if(this.devPreview){if(!this.data.venue){this.setData({error:'请先确认演示场地'});return;}const sample=preview.roomData('ready');sample.venue={...this.data.venue,mapId:this.data.mapId};sample.rules={...sample.rules,total:this.data.total,cats:this.data.catsCount,mice:this.data.miceCount,target:this.data.targetCount,version:'pilot-0.3'};sample.mouseTeamVision=!!this.data.mouseTeamVision;sample.hostMode=hostMode;sample.isReferee=hostMode==='referee';if(hostMode==='referee'){const players=Array.from({length:this.data.total},(_,i)=>({id:'dev-player-'+(i+1),nickname:'成员'+(i+1),ready:true,isOwner:false,isReferee:false}));const lobbyRoles={};players.forEach((p,i)=>{lobbyRoles[p.id]=i<this.data.catsCount?'cat':'mouse';});sample.roster=[{id:'dev-me',nickname:'我 · 裁判',ready:true,isOwner:true,isReferee:true},...players];sample.lobbyRoles=lobbyRoles;sample.refereeId='dev-me';}else{sample.roster=Array.from({length:this.data.total},(_,i)=>({id:i?'dev-player-'+i:'dev-me',nickname:i?'成员'+i:'我 · 演示',ready:true,isOwner:!i,isReferee:false}));sample.lobbyRoles={};sample.refereeId='';}this.applyRoom(sample);this.creating=false;wx.pageScrollTo?.({scrollTop:0,duration:0});return;}if (this.data.loading) return; this.setData({loading:true,error:''});const runCreate=this.lifecycle; try { if(!this.data.venue) throw Error('请先确认集合点与活动范围'); if(typeof api.session==='function'){await api.session();if(!this.active||runCreate!==this.lifecycle)return;} const storedName=typeof wx!=='undefined'&&'getStorageSync' in wx?wx.getStorageSync('nickname'):''; const createInput={ ...(this.data.mapId!==catalog.DEFAULT_ID?{mapId:this.data.mapId}:{}),total:this.data.total, cats:this.data.catsCount, mice:this.data.miceCount, ...(hasCustomTarget?{target:this.data.targetCount}:{}), hostMode, venue:this.data.venue,mapRevision:catalog.get(this.data.mapId).sha256,...(this.data.venue.boundary?{venueFormat:'polygon-v1'}:{}), nickname:String(storedName||'').trim()||'组织者' };const fingerprint=JSON.stringify(createInput);if(!this.createCommand||this.createCommand.fingerprint!==fingerprint)this.createCommand={fingerprint,commandId:makeUuid()};const r=await api.create({...createInput,commandId:this.createCommand.commandId});if(!this.active||runCreate!==this.lifecycle)return; wx.setStorageSync('v2RoomId',r.roomId); this.setData({roomId:r.roomId,code:r.code,hostMode,isReferee:hostMode==='referee'});wx.pageScrollTo?.({scrollTop:0,duration:0});this.updateTitle(); this.begin(); } catch(e) { if(this.active&&runCreate===this.lifecycle){api.reportFailure?.('创建房间',e);this.setData({error:e.code==='INVALID_CONFIG'&&hasCustomTarget?'当前线上服务更新后支持自定捕鼠目标，可先点「恢复60%」创建':e.code==='INVALID_CONFIG'&&this.data.venue?.boundary?'服务端尚未支持多边形范围，请更新服务后重试':e.code==='INVALID_CONFIG'&&this.data.mapId!==catalog.DEFAULT_ID?'服务端尚未支持校区地图，请更新服务后重试':e.message});} } finally { if(this.active)this.setData({loading:false});else this.data.loading=false; } },
  updateLocationSignal(){if(!this.active)return;const key=wx.getStorageSync('v2UserId')+'/'+this.data.roomId;if(this.qualityKey!==key){this.qualityKey=key;this.locationQuality=null;}this.setData({locationSignal:presentation.locationSignal(this.locationQuality)});},
  requestLocation() { if(this.data.foregroundDenied)return Promise.reject(Error('请先开启定位权限'));this.updateLocationSignal();if(this.locationPromise)return this.locationPromise;const run=this.lifecycle;const task=location.once(this.data.roomId,()=>this.active && run===this.lifecycle,sample=>{if(this.active&&run===this.lifecycle){this.locationQuality=sample;this.updateLocationSignal();}});this.locationPromise=task;task.then(()=>{if(this.locationPromise===task)this.locationPromise=null;},()=>{if(this.locationPromise===task)this.locationPromise=null;});return task; },
  begin() { if(!this.active||this.pollTimer||this.socket)return;this.refresh();this.startPolling();this.startSocket();if(!this.data.isReferee){if(!this.locTimer)this.locTimer=setInterval(()=>this.requestLocation().catch(()=>{}),4000);this.requestLocation().catch(e=>{if(this.active&&!this.data.isReferee)this.setData({error:e?.details||'定位不可用，请检查权限或到开阔处重试',needSetting:permissionDenied(e)});});} },
  startPolling(){if(this.active&&!this.pollTimer)this.pollTimer=setInterval(()=>this.refresh(),2000);},
  poll(){return this.refresh();},
  startSocket:liveRoom.startSocket,socketDropped:liveRoom.socketDropped,scheduleReconnect:liveRoom.scheduleReconnect,
  receiveSnapshot(s){this.acceptRoom(s);},
  acceptRoom(s){
    if(!this.active||s?.viewerId&&s.viewerId!==wx.getStorageSync('v2UserId')||!shouldApplyRoom(this.lastSnapshot,s))return;
    this.lastSnapshot={viewerId:s.viewerId,roomId:s.roomId,version:s.version,serverTime:s.serverTime};
    const own=s.roster.find(x=>x.id===wx.getStorageSync('v2UserId'));
    const hostMode=s.hostMode==='referee'?'referee':'player',isReferee=!!s.isReferee;
    this.applyRoom({code:s.code,lobbySimulatedPositions:s.owner?(s.lobbySimulatedPositions||[]):[],roster:s.roster,rules:s.rules,owner:s.owner,hostMode,isReferee,refereeId:s.refereeId||'',lobbyRoles:(s.owner||isReferee)?(s.lobbyRoles||{}):{},ready:!!own?.ready,match:s.match,matchVersion:s.version,venue:s.venue,mouseTeamVision:!!s.settings?.mouseTeamVision,supplySupported:!!s.supplySetup,supplyEnabled:!!s.supplySetup?.enabled,trackRecordingSupported:!!s.settings,error:'',connection:this.socketOpen?'实时连接':'轮询同步'});
    if(isReferee){if(this.locTimer){clearInterval(this.locTimer);this.locTimer=null;}}
    else{if(!this.locTimer&&this.active&&this.pollTimer){this.locTimer=setInterval(()=>this.requestLocation().catch(()=>{}),4000);this.requestLocation().catch(()=>{});}this.updateLocationSignal();}
    if(s.match&&!['FINISHED','CANCELLED'].includes(s.match.phase)){this.stop();wx.redirectTo({url:'/pages/map/map?roomId='+encodeURIComponent(this.data.roomId)});}
  },
  async refresh(force=false) { if(!this.active)return;if(this.fetching){if(force)this._refetch=true;return;}this.fetching=true;const run=this.lifecycle,serial=this.fetchSerial=(this.fetchSerial||0)+1;try{const s=await api.room(this.data.roomId);if(!this.active||run!==this.lifecycle||serial!==this.fetchSerial)return;this._reauthTried=false;this.acceptRoom(s);}catch(e){if(e?.code==='UNAUTHENTICATED'&&!this.devPreview&&!this._reauthTried&&typeof api.session==='function'&&this.active&&run===this.lifecycle&&serial===this.fetchSerial){this._reauthTried=true;try{await api.session();const s=await api.room(this.data.roomId);if(this.active&&run===this.lifecycle&&serial===this.fetchSerial){this._reauthTried=false;this.acceptRoom(s);if(!this.socketOpen)this.startSocket?.();}return;}catch{}}if(this.active&&run===this.lifecycle&&serial===this.fetchSerial){this.setData({error:'连接中断，正在自动重试：'+e.message});if(['UNAUTHENTICATED','NOT_MEMBER','ROOM_NOT_FOUND','HTTP_404','HTTP_410'].includes(e?.code)){const closed=['ROOM_NOT_FOUND','HTTP_404','HTTP_410'].includes(e.code);if(['NOT_MEMBER','ROOM_NOT_FOUND','HTTP_404','HTTP_410'].includes(e.code)&&typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}this.stop();this.setData({connection:closed?'已关闭':'身份失效',error:closed?'':e.message,...(closed?{roomClosedModalOpen:true}:{})});}}}finally{if(serial===this.fetchSerial){this.fetching=false;if(this._refetch&&this.active){this._refetch=false;this.refresh();}}} },
  async toggleReady() { tapHaptic();if(this.devPreview){const ready=!this.data.ready;this.applyRoom({ready,roster:this.data.roster.map(p=>p.id==='dev-me'?{...p,ready}:p),error:'',needSetting:false});return;}if(this.data.readyBusy||this.data.loading)return;this.setData({readyBusy:true});try { const nextReady=!this.data.ready;if(nextReady){await this.requestLocation();if(!this.active)return;}await api.ready(this.data.roomId,nextReady); await this.refresh(true); } catch(e) { if(this.active){this.setData({error:'准备失败：'+(e.message||'请检查微信和手机定位权限'),needSetting:permissionDenied(e)});api.reportFailure?.('准备',e);} } finally { if(this.active)this.setData({readyBusy:false});else this.data.readyBusy=false; } },
  closeEarlyStartModal(){this.setData({earlyStartModalOpen:false});},
  confirmEarlyStart(){this.setData({earlyStartModalOpen:false});this.start(true);},
  async start(confirmed=false) { if(!this.data.owner || !this.data.canStart || this.data.loading)return;if(this.devPreview){wx.navigateTo({url:'/pages/map/map?devPreview=hiding&mapId='+encodeURIComponent(this.data.mapId)});return;}if(this.data.earlyStart && confirmed!==true){this.setData({earlyStartModalOpen:true,earlyStartContent:'当前已定位就绪 '+this.data.readyCount+'/'+(this.data.rules?this.data.rules.total:this.data.total)+' 人。未就绪或晚到成员开局后可继续定位补入，确认现在开始？'});return;}this.setData({loading:true,error:''});const runStart=this.lifecycle; try { await api.start(this.data.roomId); if(this.active&&runStart===this.lifecycle)await this.refresh(true); } catch(e) { if(this.active&&runStart===this.lifecycle){this.setData({error:'无法开始：'+e.message});api.reportFailure?.('开始活动',e);} } finally { if(this.active)this.setData({loading:false});else this.data.loading=false; } },
  rememberRoomScroll(e){this.roomScroll=Math.max(0,e.detail.scrollTop||0);},
  rememberRosterScroll(e){this.rosterScroll=Math.max(0,e.detail.scrollTop||0);},
  editorPosition(){return {roomScrollTop:this.roomScroll||0,rosterScrollTop:this.rosterScroll||0};},
  restoreEditorPosition(){
    const saved=this.editorReturn;
    if(!saved)return;
    this.editorReturn=null;
    this.setData({...saved.position,updatedCard:''});
    if(saved.card==='venue'&&saved.roomId&&!this.devPreview)wx.showToast?.({title:'场地已更新，请重新定位准备',icon:'none'});
    const highlight=()=>{if(this.active&&!this.unloaded&&saved.roomId===this.data.roomId)this.setData({updatedCard:saved.card});};
    if(typeof wx.nextTick==='function')wx.nextTick(highlight);else highlight();
  },
  clearEditorHighlight(e){
    if(e.detail?.animationName==='ruleUpdated'&&this.data.updatedCard)this.setData({updatedCard:''});
  },
  openVenueEditor(){if(this.data.loading||this.data.roomId&&(!this.data.owner||this.data.match&&!['FINISHED','CANCELLED'].includes(this.data.match.phase)))return;const roomId=this.data.roomId,mapId=this.data.mapId,position=this.editorPosition();wx.navigateTo({url:'/field-editor/pages/edit/edit?mapId='+encodeURIComponent(mapId)+(roomId&&!this.devPreview?'&roomId='+encodeURIComponent(roomId):'')+(this.devPreview?'&devPreview=venueEditor':'')+(this.data.foregroundDenied?'&locDenied=1':''),events:{venueSaved:r=>{if(this.unloaded||!r?.venue||roomId!==this.data.roomId||mapId!==this.data.mapId)return;
    this.editorReturn={roomId,card:'venue',position};
    this.applyRoom({venue:r.venue,error:'',...(roomId?{ready:false,supplyEnabled:false,roster:this.data.roster.map(p=>({...p,ready:false}))}:{})});
    if(roomId&&!this.devPreview)this.refresh();}},success:r=>r.eventChannel?.emit('init',{mapId,venue:this.data.venue})});},
  openVenueView(){if(this.data.loading)return;if(this.data.owner&&(!this.data.match||['FINISHED','CANCELLED'].includes(this.data.match.phase))){this.openVenueEditor();return;}tapHaptic();const roomId=this.data.roomId,mapId=this.data.mapId;wx.navigateTo({url:'/field-editor/pages/edit/edit?mapId='+encodeURIComponent(mapId)+(roomId&&!this.devPreview?'&roomId='+encodeURIComponent(roomId):'')+'&readonly=1'+(this.devPreview?'&devPreview=venueEditor':''),success:r=>r.eventChannel?.emit('init',{mapId,venue:this.data.venue,readonly:true})});},
  venueSummary(v){if(!v)return '未设范围';if(v.boundary){const area=Math.round(venueGeometry.area(v.boundary));const areaText=area>=100000?(area/1000000).toFixed(2)+' km²':area>=10000?(area/1000000).toFixed(3)+' km²':area+' ㎡';return v.boundary.length+'点范围 · '+areaText;}return '半径 '+v.radiusM+'m';},
  promptLeaveRoom(){if(this.devPreview){this.backToDev();return;}this.setData({leaveModalOpen:true});},
  closeLeaveModal(){this.setData({leaveModalOpen:false});},
  promptDeleteRoom(){
    if(this.data.loading)return;
    if(this.devPreview){this.backToDev();return;}
    if(!this.data.owner)return;
    if(this.data.match&&!['FINISHED','CANCELLED'].includes(this.data.match.phase)){this.setData({error:'活动进行中，请先结束后再删除房间'});return;}
    tapHaptic();
    this.setData({deleteModalOpen:true});
  },
  closeDeleteModal(){this.setData({deleteModalOpen:false});},
  async confirmDeleteRoom(){
    if(this.data.loading||!this.data.owner)return;
    this.setData({deleteModalOpen:false,loading:true,error:''});
    try{
      if(this.data.roomId){
        try{
          await api.deleteRoom(this.data.roomId);
        }catch(e){
          if((e?.code==='HTTP_404'||e?.code==='NOT_FOUND')&&this.data.roster.length<=1){
            await api.leave(this.data.roomId);
          }else if(e?.code==='HTTP_404'||e?.code==='NOT_FOUND'){
            throw Error('当前线上服务更新后支持多人时删除房间，可先移出其他成员再退出');
          }else{
            throw e;
          }
        }
      }
      this.stop();
      if(typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}
      if(typeof wx!=='undefined'&&'reLaunch' in wx)wx.reLaunch({url:'/pages/index/index'});
    }catch(e){
      if(this.active)this.setData({error:'删除失败：'+(e?.message||'请重试')});
    }finally{
      if(this.active)this.setData({loading:false});
    }
  },
  confirmRoomClosed(){
    this.setData({roomClosedModalOpen:false});
    if(typeof wx!=='undefined'&&'reLaunch' in wx)wx.reLaunch({url:'/pages/index/index'});
  },
  onTapMemberCard(e){
    if(!this.data.owner||this.data.loading)return;
    if(this.data.match&&!['FINISHED','CANCELLED'].includes(this.data.match.phase))return;
    const d=e.currentTarget?.dataset||{};
    const selfId=typeof wx!=='undefined'&&'getStorageSync' in wx?wx.getStorageSync('v2UserId'):'';
    if(!d.id||d.referee)return;
    const isSelf=!!d.owner||(!!selfId&&d.id===selfId);
    const role=d.role||this.data.lobbyRoles?.[d.id]||'';
    const items=[];
    if(role==='cat')items.push({id:'to_mouse',label:'切换为鼠队',hint:'开局时将按当前阵营分配'});
    else if(role==='mouse')items.push({id:'to_cat',label:'切换为猫队',hint:'开局时将按当前阵营分配'});
    if(!isSelf&&!this.devPreview)items.push({id:'kick',label:'移出成员',hint:'释放该名额，对方可凭房间码重进',danger:true});
    if(items.length){
      tapHaptic();
      const roleTag=role==='cat'?'（当前猫队）':role==='mouse'?'（当前鼠队）':'';
      this.setData({memberSheetOpen:true,memberSheetTitle:(d.name||'该成员')+roleTag,memberSheetItems:items,memberTargetId:d.id,memberTargetName:d.name||'该成员',memberTargetRole:role});
      return;
    }
    this.promptKickMember(e);
  },
  closeMemberSheet(){this.setData({memberSheetOpen:false,memberSheetTitle:'',memberSheetItems:[],memberTargetId:'',memberTargetName:'',memberTargetRole:''});},
  onSelectMemberAction(e){
    const id=e.detail?.id;
    const targetId=this.data.memberTargetId,targetName=this.data.memberTargetName;
    this.closeMemberSheet();
    if(!targetId)return;
    if(id==='kick'){
      if(this.devPreview)return;
      tapHaptic();
      this.setData({kickModalOpen:true,kickTargetId:targetId,kickTargetName:targetName});
    }else if(id==='to_cat'||id==='to_mouse'){
      return this.swapLobbyMember(targetId,id==='to_cat'?'cat':'mouse');
    }
  },
  async swapLobbyMember(playerId,targetRole){
    if(!this.data.owner||this.data.loading)return;
    tapHaptic();
    if(this.devPreview){
      const nextRoles={...(this.data.lobbyRoles||{}),[playerId]:targetRole};
      const participants=this.data.roster.filter(p=>!p.isReferee);
      const cats=participants.filter(p=>nextRoles[p.id]==='cat').length;
      const mice=participants.filter(p=>nextRoles[p.id]==='mouse').length;
      if(cats<1||mice<1){this.setData({error:'猫队和鼠队均需至少保留 1 人'});return;}
      const baseRules=this.data.rules||{total:participants.length};
      this.applyRoom({lobbyRoles:nextRoles,rules:{...baseRules,cats,mice,target:Math.ceil(mice*.6)},error:''});
      return;
    }
    if(!this.data.roomId)return;
    this.setData({loading:true,error:''});
    try{
      const snap=await api.lobbySwap(this.data.roomId,{playerId,targetRole,expectedVersion:this.data.matchVersion});
      if(this.active){
        if(snap&&snap.roster)this.acceptRoom(snap);
        else await this.refresh();
      }
    }catch(e){
      if(this.active)this.setData({error:'切换阵营失败：'+(e?.message||'请重试')});
    }finally{
      if(this.active)this.setData({loading:false});
    }
  },
  promptKickMember(e){if(this.devPreview||!this.data.owner||this.data.loading)return;if(this.data.match&&!['FINISHED','CANCELLED'].includes(this.data.match.phase))return;const d=e.currentTarget?.dataset||{};const selfId=typeof wx!=='undefined'&&'getStorageSync' in wx?wx.getStorageSync('v2UserId'):'';if(!d.id||d.owner||d.id===selfId)return;tapHaptic();this.setData({kickModalOpen:true,kickTargetId:d.id,kickTargetName:d.name||'该成员'});},
  closeKickModal(){this.setData({kickModalOpen:false,kickTargetId:'',kickTargetName:''});},
  async confirmKickMember(){const targetId=this.data.kickTargetId;this.closeKickModal();if(!targetId||!this.data.roomId||!this.data.owner||this.data.loading)return;this.setData({loading:true,error:''});try{await api.kick(this.data.roomId,targetId);await this.refresh();}catch(e){if(this.active)this.setData({error:'移出失败：'+e.message});}finally{if(this.active)this.setData({loading:false});}},
  async confirmLeaveRoom(){
    if(this.data.loading)return;
    this.setData({leaveModalOpen:false,loading:true,error:''});
    try{
      if(this.data.roomId)await api.leave(this.data.roomId);
      this.stop();
      if(typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}
      if(typeof wx!=='undefined'&&'reLaunch' in wx)wx.reLaunch({url:'/pages/index/index'});
    }catch(e){
      if(this.active)this.setData({error:'退出失败：'+e.message});
    }finally{
      if(this.active)this.setData({loading:false});
    }
  },
  removeInviteImage(){if(this.inviteImagePath){try{wx.getFileSystemManager().unlinkSync(this.inviteImagePath);}catch{}this.inviteImagePath=null;}},
  closeInviteModal(){this.inviteSerial=(this.inviteSerial||0)+1;this.removeInviteImage();this.setData({inviteModalOpen:false,inviteQrImage:'',inviteQrLoading:false,inviteQrError:'',inviteJoinHint:''});},
  async invite(){
    if(!this.data.roomId||!this.data.code||this.data.inviteModalOpen)return;
    if(this.devPreview){this.setData({inviteModalOpen:true,inviteQrImage:'/assets/sdv-v1/demo-cat-mouse.png',inviteJoinHint:'邀请示例 · 不可扫码或转发'});return;}
    tapHaptic();
    const run=this.inviteSerial=(this.inviteSerial||0)+1;
    this.setData({inviteModalOpen:true,inviteQrLoading:true,inviteQrError:'',inviteQrImage:'',inviteJoinHint:''});
    try{
      await api.session();
      const r=await api.invite(this.data.roomId);
      if(!this.active||run!==this.inviteSerial)return;
      if(!r?.qrPngBase64||!/^[0-9A-F]{10}$/.test(r.code))throw Error('邀请数据无效，请重试');
      let image='data:image/png;base64,'+r.qrPngBase64,written=null;
      try{if(typeof wx!=='undefined'&&wx.env?.USER_DATA_PATH&&'getFileSystemManager' in wx){const file=wx.env.USER_DATA_PATH+'/room-invite-'+Date.now()+'-'+run+'.png';wx.getFileSystemManager().writeFileSync(file,r.qrPngBase64,'base64');image=file;written=file;}}catch{}
      this.removeInviteImage();this.inviteImagePath=written;
      this.setData({inviteQrImage:image,inviteJoinHint:!r.canNewPlayerJoin?'房间已满，原成员仍可重连':r.lateJoin?'活动进行中；加入后自动分配分组，完成定位即可参与':'扫码或输入房间码加入当前活动'});
    }catch(e){
      if(this.active&&run===this.inviteSerial)this.setData({inviteQrError:'邀请暂不可用：'+(e?.message||'请重试')});
    }finally{
      if(this.active&&run===this.inviteSerial)this.setData({inviteQrLoading:false});
    }
  },
  copy() { if(!this.data.code)return;tapHaptic();if(this.devPreview){this.setData({copyTip:'预览模式'});return;}wx.setClipboardData({data:this.data.code});this.setData({copyTip:'已复制'});try{clearTimeout(this.copyResetTimer);}catch{}this.copyResetTimer=typeof setTimeout==='function'?setTimeout(()=>{if(this.active)this.setData({copyTip:''});},2000):null; },
  openSettings(){
    if(this.devPreview){this.setData({error:'活动配置仅对真实房间保存；请创建房间后查看'});return;}
    const roomId=this.data.roomId,position=this.editorPosition();
    if(!roomId||this.data.loading)return;
    wx.navigateTo({url:'/room-tools/pages/settings/settings?roomId='+encodeURIComponent(roomId),events:{
      settingsSaved:r=>{
        if(this.unloaded||this.data.roomId!==roomId||!r||r.version<this.data.matchVersion)return;
        this.editorReturn={roomId,card:'settings',position};
        this.applyRoom({...(r.rules?{rules:r.rules}:{}),...(typeof r.supplyEnabled==='boolean'?{
          supplyEnabled:r.supplyEnabled,ready:false,roster:this.data.roster.map(p=>({...p,ready:false}))
        }:{}),error:''});
      }
    }});
  },
  backToDev(){if(this.devPreview)wx.reLaunch({url:'/pages/dev/dev'});},
  onShareAppMessage() { if(this.devPreview)return {title:'猫鼠行迹 · 界面预览',path:'/pages/index/index'};if(!this.data.code)return {title:'加入猫鼠行迹户外活动',path:'/pages/index/index'};return {title:'加入猫鼠行迹户外活动',path:'/pages/index/index?roomCode='+encodeURIComponent(this.data.code)}; }
});
