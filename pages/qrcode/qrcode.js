const presentation=require('../../utils/presentation');
const api=require('../../utils/v2'); const loc=require('../../utils/location-v2'); const preview=require('../../utils/dev-preview');
const proof=require('../../utils/capture-proof').create(api,wx);
function boostBrightness(ctx){presentation.boostBrightness?.(ctx);}
function restoreBrightness(ctx){presentation.restoreBrightness?.(ctx);}
Page({
  onResize(e) { this.setData(presentation.resize(e)); },
  data:{fontScale:1,themeMode:'day',nightMode:false,roomId:'',image:'',seconds:0,error:'',devPreview:false},
  onLoad(o){this.setData(presentation.metrics());this.devPreview=preview.accepts(o.devPreview);if(o.devPreview && !this.devPreview){this.previewDenied=true;wx.reLaunch({url:'/pages/index/index'});return;}const fallbackId=typeof wx!=='undefined'&&'getStorageSync' in wx?wx.getStorageSync('v2RoomId'):'';this.setData({roomId:this.devPreview?'dev-preview-room':(o.roomId||fallbackId||''),devPreview:this.devPreview});},
  onShow(){if(this.previewDenied)return;this.active=true;this.previousMatch=null;this.previousViewer=null;this.setData({confirmed:false,captureMoments:[]});this.lifecycle=(this.lifecycle||0)+1;try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}if(this.devPreview){this.setData({image:'',seconds:15,error:''});return;}if(!this.data.roomId){this.setData({image:'',seconds:0,error:'缺少活动房间信息，请返回地图重试'});return;}boostBrightness(this);this.expiresAt=0;this.nextRetryAt=0;this.setData({image:'',seconds:0,error:''});this.checkStatus();this.refresh();clearInterval(this.timer);clearInterval(this.statusTimer);this.timer=setInterval(()=>{if(!this.active)return;if(!this.expiresAt){if(!this.refreshing && Date.now()>=this.nextRetryAt)this.refresh();return;}const seconds=Math.max(0,Math.ceil((this.expiresAt-Date.now())/1000));this.setData({seconds});if(seconds<=2 && !this.refreshing)this.refresh();},1000);this.statusTimer=setInterval(()=>this.checkStatus(),3000);},
  onHide(){this.stop(!this.devPreview&&!!loc.canBackground?.(this.data.roomId,loc.status?.().matchId));},onUnload(){this.stop();},
  removeImage:proof.removeImage,
  stopProof(){
    // A capture can invalidate the token before the next status poll arrives.
    this.stop();
    if(this.previousMatch?.myStatus==='active')this.checkStatus(true);
  },
  stop(keepTracking=false){restoreBrightness(this);this.active=false;this.checking=false;this.lifecycle=(this.lifecycle||0)+1;clearInterval(this.timer);clearInterval(this.statusTimer);this.timer=null;this.statusTimer=null;this.expiresAt=0;if(!this.devPreview&&!keepTracking)loc.stop();this.removeImage(this.imagePath);this.imagePath=null;},
  async checkStatus(finalRead=false){
    if((!this.active && !finalRead) || this.checking)return;
    this.checking=true;const lifecycle=this.lifecycle;
    try{
      const s=await api.room(this.data.roomId);
      if(lifecycle!==this.lifecycle || (finalRead ? s.match?.myStatus!=='captured' : !this.active))return;
      const match=s.match;loc.syncMatch?.(s);
      if(match?.phase==='FINISHED'||match?.phase==='CANCELLED'){
        this.stop();this.setData({image:'',seconds:0,captureMoments:[],error:'本场已结束，请返回地图查看战报'});
        const stack=typeof getCurrentPages==='function'?getCurrentPages():[],last=stack[stack.length-2];
        if(last?.route==='pages/map/map'&&last.data.roomId===this.data.roomId)wx.navigateBack({delta:1});
        else wx.redirectTo({url:'/pages/map/map?roomId='+encodeURIComponent(this.data.roomId)});
        return;
      }
      const scene=match?.myStatus==='captured' && s.viewerId && s.viewerId===this.previousViewer &&
        s.viewerId===wx.getStorageSync('v2UserId') && proof.confirmedScene(this.previousMatch,s);
      this.previousMatch=match;
      this.previousViewer=s.viewerId;
      if(match?.phase==='CHASING' && match.myStatus==='active' && match.myRole==='mouse'){loc.start(this.data.roomId,()=>{if(this.active)this.setData({error:'定位中断，请返回地图检查权限'});},{matchId:match.id,match,background:true,onStatus:state=>{if(this.active&&state.notice)this.setData({error:state.notice});}});return;}
      const message=match?.myStatus==='captured'?'你已完成核验，请返回地图查看活动状态':match?.phase==='PAUSED'?'活动已暂停，请返回地图等待恢复':'活动状态已更新，请返回地图查看';
      this.stop();this.setData({image:'',seconds:0,confirmed:match?.myStatus==='captured',error:message,captureMoments:scene?[scene]:[]});
    }catch(e){if(this.active && lifecycle===this.lifecycle && (e.code==='UNAUTHENTICATED' || e.code==='NOT_MEMBER')){this.stop();this.setData({image:'',seconds:0,error:'房间身份已失效，请返回首页重新进入'});}}
    finally{if(lifecycle===this.lifecycle)this.checking=false;}
  },
  refresh:proof.refresh,
  backToDev(){if(this.devPreview)wx.reLaunch({url:'/pages/dev/dev'});},
  back(){if(this.devPreview)wx.redirectTo({url:'/pages/map/map?devPreview=mouse'});else if(typeof getCurrentPages==='function'&&getCurrentPages().length<=1)wx.reLaunch({url:'/pages/index/index'});else wx.navigateBack({delta:1,fail:()=>wx.reLaunch({url:'/pages/index/index'})});}
});
