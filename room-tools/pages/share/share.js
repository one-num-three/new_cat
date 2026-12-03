const api=require('../../../utils/v2'),presentation=require('../../../utils/presentation'),catalog=require('../../../utils/venue-catalog'),resources=require('../../../utils/venue-resources'),poster=require('../../utils/track-poster');
const localMap=require('../../utils/poster-local-map');
function mapFallback(e){
 if(['UNAUTHENTICATED','FORBIDDEN','STALE_SESSION','TRACK_EXPIRED','TRACK_NOT_AVAILABLE','MATCH_NOT_FINISHED'].includes(e.code))return false;
 return e.status===404||e.status>=500||['POSTER_MAP_UNAVAILABLE','POSTER_MAP_NOT_CONFIGURED','POSTER_MAP_EMPTY'].includes(e.code)||
   /request:fail|callContainer:fail|network error/i.test(e.errMsg||'');
}
const live=p=>p.active&&p.viewer===wx.getStorageSync('v2UserId');
Page({
 data:{matchId:'',fontScale:1,navHeight:64,themeMode:'day',nightMode:false,needAlbumSetting:false,loading:false,saving:false,action:'',feedback:'',posterPath:'',notice:'',error:'',mapLayer:'auto',canPixel:false,sourceLabel:''},
 onLoad(o){this.serial=0;this.files=new Set();this.disposed=false;const layer=['pixel','standard','model'].includes(o.mapLayer)?o.mapLayer:'auto';this.setData({...presentation.metrics(),matchId:o.matchId||'',mapLayer:layer==='model'?'standard':layer,source3D:layer==='model'});},
 onShow(){this.active=true;const viewer=wx.getStorageSync('v2UserId');if(this.viewer&&this.viewer!==viewer){this.serial++;this.cleanFiles();this.actionResult=null;this.setData({posterPath:'',notice:'',loading:false,error:'',feedback:'',needAlbumSetting:false});}try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}this.viewer=viewer;const result=this.actionResult;this.actionResult=null;this.setData({saving:!!this.pendingAction,action:this.pendingAction?.kind||'',...(result&&result.viewer===viewer&&result.path===this.data.posterPath?result.status:{})});if(this.resume){const resume=this.resume;this.resume=null;resume();}if(!this.data.posterPath&&!this.data.loading)this.load();},
 openAlbumSetting(){try{if(typeof wx!=='undefined'&&'openSetting' in wx)wx.openSetting({success:r=>{if(live(this)&&r?.authSetting?.['scope.writePhotosAlbum'])this.setData({needAlbumSetting:false,error:''});}});}catch{}},
 onHide(){this.active=false;if(!this.resourceLoading){this.serial++;this.setData({loading:false});}},onUnload(){this.disposed=true;this.active=false;this.serial++;if(this.resume){this.resume();this.resume=null;}this.cleanFiles();},onResize(e){this.setData(presentation.resize(e));},
 // Native image menus can outlive the page. Keep their file until the callback,
 // and never let an old identity's completion change a new identity's UI.
 cleanFiles(){for(const f of this.files||[])if(f!==this.pendingAction?.path){this.remove(f);this.files.delete(f);}},
 remove(path){try{wx.getFileSystemManager().unlinkSync(path);}catch{}},
 canvas(){return new Promise((resolve,reject)=>wx.createSelectorQuery().in(this).select('#posterCanvas').fields({node:true}).exec(r=>r?.[0]?.node?resolve(r[0].node):reject(Error('当前环境不支持海报画布，请升级微信'))));},
 selectLayer(e){const layer=e.currentTarget.dataset.layer;if(!['pixel','standard'].includes(layer)||layer===this.data.mapLayer||this.data.loading||this.data.saving||this.pendingAction||layer==='pixel'&&!this.data.canPixel)return;this.setData({mapLayer:layer});this.load();},
 async load(){if(!live(this)||this.data.loading||this.pendingAction)return;if(!this.data.matchId){this.setData({error:'缺少对局参数，请从对局结果打开'});return;}const run=++this.serial;let viewer=this.viewer,mapPath='',path='';this.cleanFiles();this.setData({loading:true,error:'',feedback:'',posterPath:'',notice:'',sourceLabel:''});
  try{await api.session();if(!viewer&&typeof wx!=='undefined'&&'getStorageSync' in wx){try{viewer=wx.getStorageSync('v2UserId');this.viewer=viewer;}catch{}}const raw=await api.tracks(this.data.matchId,'self');if(!live(this)||run!==this.serial)return;if(!viewer||raw?.matchId!==this.data.matchId||raw.scope!=='self'||raw.schema!=='tracks-v1'||raw.coordinateSystem!=='gcj02'||!Array.isArray(raw.players)||raw.players.length!==1||raw.players[0]?.id!==viewer||!Array.isArray(raw.players[0].points))throw Error('本人轨迹响应不匹配');
   if(!localMap.usableSegments(raw.players[0].points).length)throw Error('本场没有有效 GPS 定位，无法生成个人轨迹海报');
   const knownImage=raw.venue?.mapId&&catalog.get(raw.venue.mapId),image=knownImage||{id:raw.venue?.mapId||'unknown',label:'本场场地',nativeOnly:true},canPixel=!!knownImage&&!knownImage.nativeOnly;let layer=this.data.mapLayer;if(layer==='auto'||layer==='pixel'&&!canPixel)layer=canPixel?'pixel':'standard';this.setData({mapLayer:layer,canPixel});
   let standard;
   if(layer==='pixel'){
    // Package bootstrap briefly hides this page; an actual back/unload cancels it.
    this.resourceLoading=true;try{await resources.ensure(image.id);if(!this.active&&run===this.serial)await new Promise(resolve=>this.resume=resolve);}finally{this.resourceLoading=false;}if(!live(this)||run!==this.serial)return;
   }else{
    let result;
    try{result=await api.posterMap(this.data.matchId);}
    catch(e){if(!live(this)||run!==this.serial)return;if(!mapFallback(e))throw e;standard=localMap.layerFor(raw.players[0].points);}
    if(!live(this)||run!==this.serial)return;
    if(!standard){
     if(!result||typeof result.pngBase64!=='string'||!result.pngBase64.startsWith('iVBORw0KGgo')||result.pngBase64.length>6000000||!Number.isFinite(result.center?.lat)||!Number.isFinite(result.center?.lng)||!Number.isFinite(result.zoom)||result.width!==800||result.height!==800)throw Error('普通地图返回数据异常，请重试');
     mapPath=wx.env.USER_DATA_PATH+'/poster-map-'+Date.now()+'-'+run+'.png';wx.getFileSystemManager().writeFileSync(mapPath,result.pngBase64,'base64');this.files.add(mapPath);
     standard={kind:'standard',path:mapPath,center:result.center,zoom:result.zoom,width:result.width,height:result.height};
    }
   }
   const canvas=await this.canvas();if(!live(this)||run!==this.serial)return;const result=await poster.render(canvas,raw,image,standard);if(!live(this)||run!==this.serial)return;
   path=await new Promise((resolve,reject)=>wx.canvasToTempFilePath({canvas,fileType:'png',destWidth:941,destHeight:1672,success:r=>resolve(r.tempFilePath),fail:reject},this));
   if(!live(this)||run!==this.serial){this.remove(path);return;}this.files.add(path);this.rawViewer=viewer;const sourceLabel={standard:'腾讯地图',streets:'离线街道图 · © OpenStreetMap',trace:'本人轨迹示意 · 无街道底图',pixel:'© OpenStreetMap'}[result.kind||standard?.kind||'pixel'];
   this.setData({posterPath:path,sourceLabel,notice:result.notice,settlementLabel:raw.outcome==='cancelled'?'已取消 · 已归档':'已结束 · 已归档'});
  }catch(e){
   if(this.active&&run===this.serial&&e.code==='UNAUTHENTICATED'&&!wx.getStorageSync('v2UserId')){
    this.viewer=wx.getStorageSync('v2UserId');this.rawViewer=null;
   }
   if(live(this)&&run===this.serial)this.setData({error:e.message||e.errMsg||'生成失败，请重试'});
  }
  finally{if(mapPath){this.remove(mapPath);this.files.delete(mapPath);}if(run===this.serial)this.setData({loading:false});}
 },
 async imageAction(kind){if(!live(this)||this.rawViewer!==this.viewer||!this.data.posterPath||this.pendingAction)return;
  let method={save:'saveImageToPhotosAlbum',share:'showShareImageMenu',preview:'previewImage'}[kind];if(!method)return;
  if(kind==='share'&&typeof wx[method]!=='function'){method='previewImage';kind='preview';}
  if(typeof wx[method]!=='function'){this.setData({error:'当前环境不支持，请在手机微信中操作',feedback:''});return;}
  const action={kind,viewer:this.viewer,path:this.data.posterPath};this.pendingAction=action;this.setData({saving:true,action:kind,error:'',feedback:'',needAlbumSetting:false});let status;
  try{const options=kind==='save'?{filePath:action.path}:kind==='preview'?{current:action.path,urls:[action.path]}:{path:action.path};await new Promise((resolve,reject)=>wx[method]({...options,success:resolve,fail:reject}));status={error:'',needAlbumSetting:false,feedback:kind==='save'?'已保存到手机相册':kind==='preview'?'可长按海报保存或转发':'已打开微信图片菜单，请选择转发对象'};}
  catch(e){const message=e.errMsg||e.message||'';const authDenied=kind==='save'&&/auth|deny|denied|permission/i.test(message);status={feedback:'',needAlbumSetting:authDenied,error:/cancel/i.test(message)?'已取消，海报仍保留，可再次操作':authDenied?'未保存：请在微信设置中允许相册访问后重试':kind==='save'?'保存失败，请检查相册权限后重试':'分享未打开，可点海报长按保存或转发'};}
  finally{if(this.pendingAction===action)this.pendingAction=null;const same=!this.disposed&&action.viewer===wx.getStorageSync('v2UserId')&&action.path===this.data.posterPath;
   if(same){if(live(this))this.setData({...status,saving:false,action:''});else this.actionResult={viewer:action.viewer,path:action.path,status};}
   else{this.remove(action.path);this.files.delete(action.path);}if(live(this)){this.setData({saving:!!this.pendingAction,action:this.pendingAction?.kind||''});if(!this.data.posterPath&&!this.data.loading)this.load();}
  }
 },
 saveImage(){return this.imageAction('save');},shareImage(){return this.imageAction('share');},previewImage(){return this.imageAction('preview');}
});
