const api=require('../../../utils/v2'),presentation=require('../../../utils/presentation');
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:r&3|8).toString(16);});
const shareLabel=(cat,mouse)=>cat&&mouse?'猫鼠都共享':cat?'仅猫共享':mouse?'仅鼠共享':'猫鼠都不共享';
Page({
 data:{roomId:'',fontScale:1,navHeight:64,themeMode:'day',nightMode:false,mouseTeamVision:false,editable:false,canEditRules:false,hidingSeconds:60,chaseMinutes:6,catVisionM:300,mouseVisionM:200,clueBufferM:200,catTeamShare:true,mouseTeamShare:true,visionShareLabel:'猫鼠都共享',capturedSpectate:false,loading:false,saving:false,loaded:false,error:'',notice:'',
  supplySetup:null,supplyChecked:false,canManageSupply:false,sitesOpen:false,supplyMessage:'',siteConfirmOpen:false},
 onLoad(o){this.setData({...presentation.metrics(),roomId:o.roomId||''});this.serial=0;},
 onShow(){this.active=true;this.serial++;this.body=null;try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}this.load();},
 onHide(){this.active=false;this.serial++;this.resolveSiteModal(false);this.setData({loading:false,saving:false,supplySetup:null,supplyChecked:false,sitesOpen:false,supplyMessage:'',supplyCircles:[],canManageSupply:false,siteConfirmOpen:false});},onUnload(){this.onHide();},onResize(e){this.setData(presentation.resize(e));},
 async load(){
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
   const vision=s.rules?.vision||s.rules?.customVision||null;
   const live=s.match&&!['FINISHED','CANCELLED'].includes(s.match.phase);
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
   const canEditRules=!!s.owner&&!live;
   this.setData({
    supplySetup:s.supplySetup||null,supplyChecked:!!s.supplySetup?.enabled,canManageSupply:!!s.supplySetup&&!!s.owner&&!live,
    sitesOpen:!!s.owner&&!live&&!!this.data.sitesOpen, supplyLocked:!!live,
    supplyCircles:(s.supplySetup?.sites||[]).map(site=>({latitude:site.lat,longitude:site.lng,radius:50,color:'#16756EFF',fillColor:'#22A39738',strokeWidth:2})),
    supplyCenter:s.venue,vision,hidingSeconds,chaseMinutes,catVisionM,mouseVisionM,clueBufferM,
    catTeamShare,mouseTeamShare,visionShareLabel:shareLabel(catTeamShare,mouseTeamShare),capturedSpectate,
    mouseTeamVision:!!s.settings?.mouseTeamVision,loaded:supported,
    editable:!vision&&supported&&!!s.owner&&!live,canEditRules,
    notice:live?'活动进行中已锁定':'',error:''
   });
   return s;
  }catch(e){if(this.active&&run===this.serial)this.setData({error:e.message||e.errMsg||'无法读取房间配置',editable:false,canEditRules:false,canManageSupply:false,supplySetup:null,supplyChecked:false,supplyCircles:[]});}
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
  this.setData({[field]:next,notice:'',error:''});
 },
 pickChaseMinutes(e){
  if(!this.data.canEditRules||this.data.saving||this.data.loading)return;
  const minutes=Number(e.currentTarget?.dataset?.minutes);
  if(!Number.isInteger(minutes)||minutes<3||minutes>60||minutes===this.data.chaseMinutes)return;
  this.body=null;
  this.setData({chaseMinutes:minutes,notice:'',error:''});
 },
 pickVisionShare(e){
  if(!this.data.canEditRules||this.data.saving||this.data.loading)return;
  const mode=e.currentTarget?.dataset?.mode;
  if(!['both','cat','mouse','none'].includes(mode))return;
  const catTeamShare=mode==='both'||mode==='cat';
  const mouseTeamShare=mode==='both'||mode==='mouse';
  if(catTeamShare===this.data.catTeamShare&&mouseTeamShare===this.data.mouseTeamShare)return;
  this.body=null;
  this.setData({catTeamShare,mouseTeamShare,visionShareLabel:shareLabel(catTeamShare,mouseTeamShare),notice:'',error:''});
 },
 toggleSites(){if(this.data.canManageSupply)this.setData({sitesOpen:!this.data.sitesOpen});},
 toggleCapturedSpectate(){if(!this.data.canEditRules||this.data.saving||this.data.loading)return;this.body=null;this.setData({capturedSpectate:!this.data.capturedSpectate,notice:'',error:''});},
 toggleSupplyBtn(){this.toggleSupply({detail:{value:!this.data.supplyChecked}});},
 toggleVisionBtn(){this.toggle({detail:{value:!this.data.mouseTeamVision}});},
 resolveSiteModal(ok){const fn=this._siteModalResolve;this._siteModalResolve=null;if(this.data.siteConfirmOpen)this.setData({siteConfirmOpen:false});if(typeof fn==='function')fn(!!ok);},
 confirmSiteModal(){this.resolveSiteModal(true);},
 cancelSiteModal(){this.resolveSiteModal(false);},
 askSiteConfirm(){
  if(typeof this.selectComponent!=='function'&&typeof wx!=='undefined'&&typeof wx.showModal==='function'){
   return new Promise(resolve=>wx.showModal({title:'现场确认步行点',content:'我已从集合点步行到这里。通路开放，这里可安全停留，周围没有水面、车道、围栏或施工风险。',confirmText:'确认到场',success:r=>resolve(!!r.confirm),fail:()=>resolve(false)}));
  }
  return new Promise(resolve=>{this._siteModalResolve=resolve;this.setData({siteConfirmOpen:true});});
 },
 toggleSupply(e){
  const wanted=!!e.detail.value,setup=this.data.supplySetup;
  if(!this.active||!setup||!this.data.canManageSupply||this.data.saving||this.data.loading||wanted===setup.enabled)return;
  if(wanted&&!setup.siteCount)return;
  this.setData({supplyChecked:wanted});
  return this.writeSupply(wanted?'enable':'disable');
 },
 changeSupply(e){
  const {action,siteId}=e.currentTarget.dataset;
  return this.writeSupply(action,siteId);
 },
 async writeSupply(action,siteId){
  if(!this.active||!this.data.canManageSupply||this.data.saving||this.data.loading)return;
  const run=this.serial,room=this.data.roomId;
  const current=()=>this.active&&run===this.serial;
  const key=[wx.getStorageSync('v2UserId'),room,action,siteId||'',this.version].join('/');
  this.setData({saving:true,error:'',supplyMessage:''});
  try{
   if(this.supplyRetry?.key!==key){
    this.supplyRetry=null;
    if(action==='addHere'){
     const confirmed=await this.askSiteConfirm();
     if(!confirmed||!current())return;
     await require('../../../utils/location-v2').once(room,current);
     if(!current())return;
    }
    this.supplyRetry={key,body:{action,expectedVersion:this.version,commandId:uuid(),...(siteId?{siteId}:{}),...(action==='addHere'?{walkableConfirmed:true}:{})}};
   }
   await api.supplySettings(room,this.supplyRetry.body);
   if(!current())return;
   this.supplyRetry=null;await this.load();
   if(current()&&!this.data.error)this.setData({supplyMessage:'已保存，请全员重新准备'});
  }catch(e){
   if(!current())return;
   if(e.code)this.supplyRetry=null;
   if(!e.code||['VERSION_CONFLICT','IN_PROGRESS','FORBIDDEN'].includes(e.code)){
    const fresh=await this.load();
    if(!current())return;
    if(!e.code&&['enable','disable'].includes(action)&&fresh?.supplySetup?.enabled===(action==='enable')){
     this.supplyRetry=null;this.setData({supplyMessage:'已与房间同步'});return;
    }
   }
   if(current())this.setData({error:e.message||e.errMsg||'网络中断，请重试同一操作'});
  }finally{if(current())this.setData({saving:false,supplyChecked:!!this.data.supplySetup?.enabled});}
 },
 toggle(e){if(!this.data.editable||this.data.saving)return;this.body=null;this.setData({mouseTeamVision:!!e.detail.value,error:''});},
 async save(){if(!this.active||!this.data.canEditRules||this.data.saving)return;const run=this.serial;if(!this.body)this.body={commandId:uuid(),expectedVersion:this.version,hidingSeconds:this.data.hidingSeconds,chaseMinutes:this.data.chaseMinutes,catVisionM:this.data.catVisionM,mouseVisionM:this.data.mouseVisionM,catTeamShare:this.data.catTeamShare,mouseTeamShare:this.data.mouseTeamShare,capturedSpectate:!!this.data.capturedSpectate};this.setData({saving:true,error:''});try{const r=await api.settings(this.data.roomId,this.body);if(!this.active||run!==this.serial)return;this.version=r.version;this.body=null;this.setData({notice:'已保存，开局将按新设置执行'});}catch(e){if(!this.active||run!==this.serial)return;if(e.code==='VERSION_CONFLICT'){this.body=null;await this.load();if(this.active&&run===this.serial)this.setData({error:'房间状态已变化，已重新读取配置；请确认后再次保存'});}else this.setData({error:e.code==='HTTP_404'?'服务端需要更新到最新版本':e.message});}finally{if(this.active&&run===this.serial)this.setData({saving:false});}}
});
