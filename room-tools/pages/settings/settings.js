const api=require('../../../utils/v2'),presentation=require('../../../utils/presentation');
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:r&3|8).toString(16);});
const shareLabel=(cat,mouse)=>cat&&mouse?'猫鼠都共享':cat?'仅猫共享':mouse?'仅鼠共享':'猫鼠都不共享';
Page({
 data:{roomId:'',fontScale:1,navHeight:64,themeMode:'day',nightMode:false,mouseTeamVision:false,editable:false,canEditRules:false,hidingSeconds:60,chaseMinutes:6,catVisionM:300,mouseVisionM:200,clueBufferM:200,catTeamShare:true,mouseTeamShare:true,visionShareLabel:'猫鼠都共享',capturedSpectate:false,allowLateJoin:true,dirty:false,loading:false,saving:false,loaded:false,error:'',notice:'',
  supplySetup:null,supplyChecked:false,canManageSupply:false,supplyMessage:'',unsavedModalOpen:false},
 onLoad(o){this.channel=this.getOpenerEventChannel?.();this.setData({...presentation.metrics(),roomId:o.roomId||''});this.serial=0;},
 onShow(){this.active=true;this.serial++;this.returning=false;this.syncUnloadAlert(this.data.dirty);try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}this.load();},
 onHide(){this.active=false;this.serial++;this.syncUnloadAlert(false);this.setData({loading:false,saving:false,unsavedModalOpen:false,supplySetup:null,supplyChecked:false,supplyMessage:'',canManageSupply:false});},onUnload(){this.onHide();},onResize(e){this.setData(presentation.resize(e));},
 syncUnloadAlert(dirty){if(typeof wx==='undefined')return;try{if(dirty&&typeof wx.enableAlertBeforeUnload==='function')wx.enableAlertBeforeUnload({message:'规则修改尚未保存，确认放弃并返回？'});else if(!dirty&&typeof wx.disableAlertBeforeUnload==='function')wx.disableAlertBeforeUnload();}catch{}},
 onTapBack(){if(this.data.saving||this.returning)return;if(this.data.dirty){this.setData({unsavedModalOpen:true});return;}this.navigateBackNow();},
 closeUnsavedModal(){this.setData({unsavedModalOpen:false});},
 confirmDiscardBack(){this.setData({unsavedModalOpen:false,dirty:false});this.syncUnloadAlert(false);this.navigateBackNow();},
 navigateBackNow(){
  if(this.returning)return;
  this.returning=true;
  const fail=()=>{this.returning=false;if(this.active)this.setData({error:'暂时无法返回房间，请重试'});};
  try{
   if(typeof getCurrentPages==='function'&&getCurrentPages().length<=1)wx.redirectTo({url:'/pages/room/room?roomId='+encodeURIComponent(this.data.roomId),fail});
   else wx.navigateBack({delta:1,fail});
  }catch{fail();}
 },
 async load(supplyOnly=false){
  if(!this.active||this.data.loading)return;
  if(!this.data.roomId){this.setData({error:'缺少房间参数，请返回重进',editable:false,canEditRules:false});return;}
  const run=this.serial;
  this.setData({loading:true,error:''});
  try{
   let s;
   const hasToken=typeof wx!=='undefined'&&'getStorageSync' in wx&&!!wx.getStorageSync('v2Token');
   if(hasToken){
    try{s=await api.room(this.data.roomId);}
    catch(err){if(err?.code==='UNAUTHENTICATED'){await api.session();s=await api.room(this.data.roomId);}else throw err;}
   }else{
    await api.session();
    s=await api.room(this.data.roomId);
   }
   if(!this.active||run!==this.serial)return;
   this.version=s.version;
   const live=s.match&&!['FINISHED','CANCELLED'].includes(s.match.phase);
   const canEditRules=!!s.owner&&!live;
   // Refresh permissions/version without replacing a draft after a conflict,
   // retry, or round trip through the background.
   if(supplyOnly===true||this.data.dirty){
    this.setData({
     supplySetup:s.supplySetup?{enabled:!!s.supplySetup.enabled}:null,
     supplyChecked:!!s.supplySetup?.enabled,
     canManageSupply:!!s.supplySetup&&canEditRules,
     supplyLocked:!!live,
     canEditRules,editable:canEditRules&&!s.rules?.vision&&typeof s.settings?.mouseTeamVision==='boolean',
     error:''
    });
    return s;
   }
   const vision=s.rules?.vision||s.rules?.customVision||null;
   const supported=typeof s.settings?.mouseTeamVision==='boolean';
   const rawHidingMs=Number.isInteger(s.rules?.customHidingMs)?s.rules.customHidingMs:(s.rules?.hidingMs===30000?60000:(s.rules?.hidingMs||60000));
   const hidingSeconds=Math.max(30,Math.min(300,Math.round(rawHidingMs/1000)));
   const chaseMinutes=Math.max(3,Math.min(60,Math.round((s.rules?.chasingMs||360000)/60000)));
   const catVisionM=Math.max(50,Math.min(1000,Math.round(vision?.catM||300)));
   const mouseVisionM=Math.max(50,Math.min(1000,Math.round(vision?.mouseM||200)));
   const clueBufferM=vision?.clueBufferM||200;
   const catTeamShare=vision?.catTeamShare ?? (vision ? !!vision.teamShare : true);
   const mouseTeamShare=vision?.mouseTeamShare ?? (vision ? !!vision.teamShare : true);
   const capturedSpectate=!!s.rules?.capturedSpectate;
   const allowLateJoin=s.rules?.allowLateJoin!==false;
   this.setData({
    supplySetup:s.supplySetup?{enabled:!!s.supplySetup.enabled}:null,supplyChecked:!!s.supplySetup?.enabled,
    canManageSupply:!!s.supplySetup&&canEditRules,supplyLocked:!!live,
    vision,hidingSeconds,chaseMinutes,catVisionM,mouseVisionM,clueBufferM,
    catTeamShare,mouseTeamShare,visionShareLabel:shareLabel(catTeamShare,mouseTeamShare),capturedSpectate,allowLateJoin,
    mouseTeamVision:!!s.settings?.mouseTeamVision,loaded:supported,
    editable:!vision&&supported&&!!s.owner&&!live,canEditRules,dirty:false,
    notice:'',error:''
   });
   this.syncUnloadAlert(false);
   return s;
  }catch(e){if(this.active&&run===this.serial)this.setData({error:e.message||e.errMsg||'无法读取房间配置',editable:false,canEditRules:false,canManageSupply:false,supplySetup:null,supplyChecked:false});}
  finally{if(this.active&&run===this.serial)this.setData({loading:false});}
 },
 stepRule(e){
  if(!this.data.canEditRules||this.data.saving||this.data.loading)return;
  const d=e.currentTarget?.dataset||{};
  const field=d.field;
  if(!['hidingSeconds','chaseMinutes','catVisionM','mouseVisionM'].includes(field))return;
  const delta=Number(d.delta)||0,min=Number(d.min)||0,max=Number(d.max)||1000;
  const cur=Number(this.data[field])||min;
  const next=Math.max(min,Math.min(max,cur+delta));
  if(next===cur)return;
  this.body=null;
  this.setData({[field]:next,dirty:true,notice:'',error:''});
  this.syncUnloadAlert(true);
 },
 pickChaseMinutes(e){
  if(!this.data.canEditRules||this.data.saving||this.data.loading)return;
  const minutes=Number(e.currentTarget?.dataset?.minutes);
  if(!Number.isInteger(minutes)||minutes<3||minutes>60||minutes===this.data.chaseMinutes)return;
  this.body=null;
  this.setData({chaseMinutes:minutes,dirty:true,notice:'',error:''});
  this.syncUnloadAlert(true);
 },
 pickVisionShare(e){
  if(!this.data.canEditRules||this.data.saving||this.data.loading)return;
  const mode=e.currentTarget?.dataset?.mode;
  if(!['both','cat','mouse','none'].includes(mode))return;
  const catTeamShare=mode==='both'||mode==='cat';
  const mouseTeamShare=mode==='both'||mode==='mouse';
  if(catTeamShare===this.data.catTeamShare&&mouseTeamShare===this.data.mouseTeamShare)return;
  this.body=null;
  this.setData({catTeamShare,mouseTeamShare,visionShareLabel:shareLabel(catTeamShare,mouseTeamShare),dirty:true,notice:'',error:''});
  this.syncUnloadAlert(true);
 },
 toggleCapturedSpectate(){if(!this.data.canEditRules||this.data.saving||this.data.loading)return;this.body=null;this.setData({capturedSpectate:!this.data.capturedSpectate,dirty:true,notice:'',error:''});this.syncUnloadAlert(true);},
 toggleAllowLateJoin(){if(!this.data.canEditRules||this.data.saving||this.data.loading)return;this.body=null;this.setData({allowLateJoin:!this.data.allowLateJoin,dirty:true,notice:'',error:''});this.syncUnloadAlert(true);},
 toggleSupplyBtn(){return this.toggleSupply({detail:{value:!this.data.supplyChecked}});},
 toggleVisionBtn(){this.toggle({detail:{value:!this.data.mouseTeamVision}});},
 async toggleSupply(e){
  const wanted=!!e.detail.value,setup=this.data.supplySetup;
  if(!this.active||!setup||!this.data.canManageSupply||this.data.saving||this.data.loading||wanted===setup.enabled)return;
  const action=wanted?'enable':'disable';
  const run=this.serial,room=this.data.roomId;
  const current=()=>this.active&&run===this.serial;
  const key=[wx.getStorageSync('v2UserId'),room,action,this.version].join('/');
  this.setData({supplyChecked:wanted,saving:true,error:'',supplyMessage:''});
  try{
   if(this.supplyRetry?.key!==key){
    this.supplyRetry={key,body:{action,expectedVersion:this.version,commandId:uuid()}};
   }
   await api.supplySettings(room,this.supplyRetry.body);
   if(!current())return;
   this.supplyRetry=null;const fresh=await this.load(true);
   if(!current()||this.data.error)return;
   if(fresh?.supplySetup?.enabled!==wanted){this.setData({error:'道具状态已变化，请核对后重试'});return;}
   this.supplyApplied(fresh);
  }catch(e){
   if(!current())return;
   if(e.code)this.supplyRetry=null;
   if(!e.code||['VERSION_CONFLICT','IN_PROGRESS','FORBIDDEN'].includes(e.code)){
    const fresh=await this.load(true);
    if(!current())return;
    if(!e.code && fresh?.supplySetup?.enabled===wanted){
     this.supplyRetry=null;this.supplyApplied(fresh);return;
    }
   }
   if(current())this.setData({error:e.message||e.errMsg||'网络中断，请重试同一操作'});
  }finally{if(current())this.setData({saving:false,supplyChecked:!!this.data.supplySetup?.enabled});}
 },
 supplyApplied(fresh){
  this.body=null;
  const supplyEnabled=fresh.supplySetup.enabled;
  this.setData({supplyMessage:'已保存并同步 · 道具已'+(supplyEnabled?'开启':'关闭')+'并生效，请全员重新准备'});
  this.channel?.emit('settingsSaved',{version:fresh.version,supplyEnabled});
 },
 toggle(e){if(!this.data.editable||this.data.saving)return;this.body=null;this.setData({mouseTeamVision:!!e.detail.value,dirty:true,error:''});},
 async save(){
  if(!this.active||!this.data.canEditRules||this.data.saving||this.data.loading||this.returning)return;
  if(!this.data.dirty){this.navigateBackNow();return;}
  const run=this.serial,d=this.data;
  if(!this.body)this.body={
   commandId:uuid(),expectedVersion:this.version,hidingSeconds:d.hidingSeconds,chaseMinutes:d.chaseMinutes,
   catVisionM:d.catVisionM,mouseVisionM:d.mouseVisionM,catTeamShare:d.catTeamShare,mouseTeamShare:d.mouseTeamShare,
   capturedSpectate:!!d.capturedSpectate,allowLateJoin:!!d.allowLateJoin
  };
  this.setData({saving:true,error:''});
  try{
   const r=await api.settings(this.data.roomId,this.body);
   if(!this.active||run!==this.serial)return;
   if(!Number.isFinite(r?.version))throw Error('未收到保存结果，请重试');
   this.version=r.version;this.body=null;
   this.setData({dirty:false,notice:'已保存，开局将按新设置执行'});this.syncUnloadAlert(false);
   this.channel?.emit('settingsSaved',{version:r.version,rules:r.rules});
   this.navigateBackNow();
  }catch(e){
   if(!this.active||run!==this.serial)return;
   if(e.code==='VERSION_CONFLICT'){
    this.body=null;const fresh=await this.load(true);
    if(this.active&&run===this.serial&&fresh)this.setData({error:this.data.canEditRules?'房间状态已变化，草稿已保留，请核对后再次保存':'本局已开始或权限已变化，无法保存规则'});
   }else this.setData({error:e.code==='HTTP_404'?'服务端需要更新到最新版本':e.message||'保存未确认，草稿已保留，请重试'});
  }finally{if(this.active&&run===this.serial)this.setData({saving:false});}
 }
});
