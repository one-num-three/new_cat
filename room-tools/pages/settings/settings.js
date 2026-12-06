const api=require('../../../utils/v2'),presentation=require('../../../utils/presentation');
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:r&3|8).toString(16);});
const shareLabel=(cat,mouse)=>cat&&mouse?'猫鼠都共享':cat?'仅猫共享':mouse?'仅鼠共享':'猫鼠都不共享';
Page({
 data:{roomId:'',fontScale:1,navHeight:64,themeMode:'day',nightMode:false,mouseTeamVision:false,editable:false,canEditRules:false,hidingSeconds:60,chaseMinutes:6,catVisionM:300,mouseVisionM:200,clueBufferM:200,catTeamShare:true,mouseTeamShare:true,visionShareLabel:'猫鼠都共享',capturedSpectate:false,allowLateJoin:true,dirty:false,loading:false,saving:false,loaded:false,error:'',notice:'',
  supplySetup:null,supplyChecked:false,canManageSupply:false,supplyMessage:'',unsavedModalOpen:false},
 onLoad(o){this.setData({...presentation.metrics(),roomId:o.roomId||''});this.serial=0;},
 onShow(){this.active=true;this.serial++;this.body=null;try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}this.load();},
 onHide(){this.active=false;this.serial++;this.syncUnloadAlert(false);this.setData({loading:false,saving:false,unsavedModalOpen:false,supplySetup:null,supplyChecked:false,supplyMessage:'',canManageSupply:false});},onUnload(){this.onHide();},onResize(e){this.setData(presentation.resize(e));},
 syncUnloadAlert(dirty){if(typeof wx==='undefined')return;try{if(dirty&&typeof wx.enableAlertBeforeUnload==='function')wx.enableAlertBeforeUnload({message:'规则修改尚未保存，确认放弃并返回？'});else if(!dirty&&typeof wx.disableAlertBeforeUnload==='function')wx.disableAlertBeforeUnload();}catch{}},
 onTapBack(){if(this.data.dirty){this.setData({unsavedModalOpen:true});return;}this.navigateBackNow();},
 closeUnsavedModal(){this.setData({unsavedModalOpen:false});},
 confirmDiscardBack(){this.setData({unsavedModalOpen:false,dirty:false});this.syncUnloadAlert(false);this.navigateBackNow();},
 navigateBackNow(){if(typeof getCurrentPages==='function'&&getCurrentPages().length<=1)wx.reLaunch({url:'/pages/index/index'});else wx.navigateBack({delta:1,fail:()=>wx.reLaunch({url:'/pages/index/index'})});},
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
   if(supplyOnly===true){
    this.setData({
     supplySetup:s.supplySetup?{enabled:!!s.supplySetup.enabled}:null,
     supplyChecked:!!s.supplySetup?.enabled,
     canManageSupply:!!s.supplySetup&&canEditRules,
     supplyLocked:!!live,
     canEditRules,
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
   this.supplyRetry=null;await this.load(true);
   if(current()&&!this.data.error)this.setData({supplyMessage:'已保存，请全员重新准备'});
  }catch(e){
   if(!current())return;
   if(e.code)this.supplyRetry=null;
   if(!e.code||['VERSION_CONFLICT','IN_PROGRESS','FORBIDDEN'].includes(e.code)){
    const fresh=await this.load(true);
    if(!current())return;
    if(!e.code && fresh?.supplySetup?.enabled===wanted){
     this.supplyRetry=null;this.setData({supplyMessage:'已与房间同步'});return;
    }
   }
   if(current())this.setData({error:e.message||e.errMsg||'网络中断，请重试同一操作'});
  }finally{if(current())this.setData({saving:false,supplyChecked:!!this.data.supplySetup?.enabled});}
 },
 toggle(e){if(!this.data.editable||this.data.saving)return;this.body=null;this.setData({mouseTeamVision:!!e.detail.value,dirty:true,error:''});},
 async save(){if(!this.active||!this.data.canEditRules||this.data.saving||!this.data.dirty)return;const run=this.serial;if(!this.body)this.body={commandId:uuid(),expectedVersion:this.version,hidingSeconds:this.data.hidingSeconds,chaseMinutes:this.data.chaseMinutes,catVisionM:this.data.catVisionM,mouseVisionM:this.data.mouseVisionM,catTeamShare:this.data.catTeamShare,mouseTeamShare:this.data.mouseTeamShare,capturedSpectate:!!this.data.capturedSpectate,allowLateJoin:!!this.data.allowLateJoin};this.setData({saving:true,error:''});try{const r=await api.settings(this.data.roomId,this.body);if(!this.active||run!==this.serial)return;this.version=r.version;this.body=null;this.setData({dirty:false,notice:'已保存，开局将按新设置执行'});this.syncUnloadAlert(false);}catch(e){if(!this.active||run!==this.serial)return;if(e.code==='VERSION_CONFLICT'){this.body=null;await this.load(false);if(this.active&&run===this.serial)this.setData({error:'房间状态已变化，已重新读取配置；请确认后再次保存'});}else this.setData({error:e.code==='HTTP_404'?'服务端需要更新到最新版本':e.message});}finally{if(this.active&&run===this.serial)this.setData({saving:false});}}
});
