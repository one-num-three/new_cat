const api=require('../../../utils/v2'),presentation=require('../../../utils/presentation');
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:r&3|8).toString(16);});
Page({
 data:{roomId:'',fontScale:1,navHeight:64,themeMode:'day',nightMode:false,mouseTeamVision:false,editable:false,loading:false,saving:false,loaded:false,error:'',notice:''},
 onLoad(o){this.setData({...presentation.metrics(),roomId:o.roomId||''});this.serial=0;},
 onShow(){this.active=true;this.serial++;this.body=null;try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}this.load();},onHide(){this.active=false;this.serial++;this.setData({loading:false,saving:false});},onUnload(){this.onHide();},onResize(e){this.setData(presentation.resize(e));},
 async load(){
  if(!this.active||this.data.loading)return;
  if(!this.data.roomId){this.setData({error:'缺少房间参数，请返回重进',editable:false});return;}
  const run=this.serial;
  this.setData({loading:true,error:''});
  try{
   await api.session();
   const s=await api.room(this.data.roomId);
   if(!this.active||run!==this.serial)return;
   this.version=s.version;
   const vision=s.rules?.vision||null;
   const live=s.match&&!['FINISHED','CANCELLED'].includes(s.match.phase);
   const supported=typeof s.settings?.mouseTeamVision==='boolean';
   this.setData({
    vision,hidingSeconds:s.rules?.hidingMs/1000||30,
    mouseTeamVision:!!s.settings?.mouseTeamVision,loaded:supported,
    editable:!vision&&supported&&!!s.owner&&!live,
    notice:vision?'':!supported?'服务端需要更新到0.6.0':live?'活动进行中已锁定':s.owner?'保存后全员需要重新准备':'仅组织者可修改',error:''
   });
  }catch(e){if(this.active&&run===this.serial)this.setData({error:e.message,editable:false});}
  finally{if(this.active&&run===this.serial)this.setData({loading:false});}
 },
 toggle(e){if(!this.data.editable||this.data.saving)return;this.body=null;this.setData({mouseTeamVision:!!e.detail.value,error:''});},
 async save(){if(!this.active||!this.data.editable||this.data.saving)return;const run=this.serial;if(!this.body)this.body={commandId:uuid(),expectedVersion:this.version,mouseTeamVision:this.data.mouseTeamVision};this.setData({saving:true,error:''});try{const r=await api.settings(this.data.roomId,this.body);if(!this.active||run!==this.serial)return;this.version=r.version;this.body=null;this.setData({mouseTeamVision:r.settings.mouseTeamVision,notice:'已保存，请返回房间全员重新准备'});}catch(e){if(!this.active||run!==this.serial)return;if(e.code==='VERSION_CONFLICT'){this.body=null;await this.load();if(this.active&&run===this.serial)this.setData({error:'房间状态已变化，已重新读取配置；请确认后再次保存'});}else this.setData({error:e.code==='HTTP_404'?'服务端需要更新到0.6.0':e.message});}finally{if(this.active&&run===this.serial)this.setData({saving:false});}}
});
