const api=require('../../../utils/v2'),presentation=require('../../../utils/presentation'),exporter=require('../../utils/track-export'),{distance}=require('../../utils/track-highlights'),mapMarkers=require('../../../utils/map-markers');
function playerMetrics(p){
 const pts=p.points||[];let distM=0,durMs=0;
 for(const part of exporter.segments(pts)){
  if(part.length>1){
   durMs+=Math.max(0,part[part.length-1].sampledAt-part[0].sampledAt);
   for(let i=1;i<part.length;i++){const d=distance(part[i-1],part[i]);if(Number.isFinite(d)&&d<150)distM+=d;}
  }
 }
 if(!pts.length)return '无可用点';
 const distText=distM>=1000?(distM/1000).toFixed(2)+'km':Math.round(distM)+'m';
 const sec=Math.round(durMs/1000),min=Math.floor(sec/60),rem=sec%60;
 const timeText=sec>0?(min?min+'分'+String(rem).padStart(2,'0')+'秒':sec+'秒'):'';
 return distM>0&&timeText?distText+' · '+timeText:pts.length+' 点';
}
Page({
 data:{matchId:'',scope:'self',fontScale:1,navHeight:64,themeMode:'day',nightMode:false,loading:false,exporting:false,loaded:false,error:'',notice:'',pointCount:0,playerCount:0,fileName:'',players:[],polylines:[],markers:[],latitude:32.0584,longitude:118.7968,exportSheetOpen:false,exportSheetItems:[{id:'csv',label:'导出 CSV 表格',hint:'保留 GCJ-02 原始坐标、时间戳与精度'},{id:'geojson',label:'导出 GeoJSON 路线',hint:'转换为近似 WGS84，适合地图工具打开'}]},
 onLoad(o){this.serial=0;this.files=new Set();this.setData({...presentation.metrics(),matchId:o.matchId||'',scope:o.scope==='all'?'all':'self'});},
 onShow(){
  this.active=true;
  const viewer=wx.getStorageSync('v2UserId'),mode=presentation.readThemeMode();
  this.setData({themeMode:mode,nightMode:mode!=='day'});
  // Keep the native map mounted across the poster and file-share surfaces.
  if(viewer&&viewer===this.viewer&&this.raw&&this.data.loaded&&!this.expired()){
    this.setData({exporting:!!this.sharing,...(this.sendResult||{})});this.sendResult=null;return;
  }
  this.serial++;this.raw=null;this.viewer=viewer;this.exportPath=null;this.sendResult=null;this.sharing=null;
  this.setData({fileName:'',notice:'',settlementLabel:'',canPoster:false,loaded:false,loading:false,exporting:false,exportSheetOpen:false,pointCount:0,playerCount:0,polylines:[],markers:[],players:[]});
  this.load();
 },
 expired(){return Number.isFinite(this.raw?.expiresAt)&&Date.now()>this.raw.expiresAt;},
 validTrack(){
  if(!this.active||!this.raw||!this.viewer||this.viewer!==wx.getStorageSync('v2UserId'))return false;
  if(this.expired()){this.onShow();return false;}
  return true;
 },
 onHide(){
  this.active=false;this.serial++;
  if(this.viewer!==wx.getStorageSync('v2UserId')||this.expired()){
    this.raw=null;this.exportPath=null;this.sendResult=null;this.sharing=null;
    this.setData({loaded:false,canPoster:false,polylines:[],markers:[],players:[],fileName:'',notice:''});
  }
 },
 onUnload(){this.sharing=null;this.onHide();this.raw=null;for(const p of this.files||[])try{wx.getFileSystemManager().unlinkSync(p);}catch{}this.files?.clear();},
 onResize(e){this.setData(presentation.resize(e));},
 async load(){if(!this.active||this.data.loading)return;if(!this.data.matchId){this.setData({error:'缺少对局参数，请从房间或历史记录打开'});return;}const run=this.serial;this.setData({loading:true,error:''});try{await api.session();if(!this.viewer&&typeof wx!=='undefined'&&'getStorageSync' in wx){try{this.viewer=wx.getStorageSync('v2UserId');}catch{}}const r=await api.tracks(this.data.matchId,this.data.scope);if(!this.active||run!==this.serial)return;if(!this.viewer||this.viewer!==wx.getStorageSync('v2UserId'))throw Error('当前账号已更换，请重新进入');
  if(r?.matchId!==this.data.matchId||r.scope!==this.data.scope||r.schema!=='tracks-v1'||r.coordinateSystem!=='gcj02'||!Array.isArray(r.players)||r.players.some(p=>!p||!Array.isArray(p.points)))throw Error('轨迹响应不匹配');
  if(r.scope==='all'&&r.canExportAll!==true)throw Error('无权查看全员轨迹');
  const mine=r.players.find(p=>p.id===this.viewer);
  if(r.scope==='self'&&(!mine||r.players.length!==1))throw Error('本人轨迹响应不匹配');
  this.raw=r;const polylines=[],markers=[];let count=0,first;
  for(const p of r.players){count+=p.points.length;first=first||p.points[0];for(const part of exporter.segments(p.points)){if(part.length>1)polylines.push({points:part.map(q=>({latitude:q.lat,longitude:q.lng})),color:p.role==='cat'?'#e27b20':'#3f8634',width:4});}if(p.points.length){const start=p.points[0],end=p.points[p.points.length-1],tone=p.role==='cat'?'trackCat':'trackMouse';markers.push({id:markers.length+1,latitude:start.lat,longitude:start.lng,title:p.nickname+' · 起点',...mapMarkers.sprite(tone),callout:mapMarkers.callout(p.role==='cat'?'vertexSelected':'ally',(p.nickname||'成员').slice(0,6)+' · 起点',{display:'BYCLICK'})});if(p.points.length>=2&&(end.lat!==start.lat||end.lng!==start.lng))markers.push({id:markers.length+1,latitude:end.lat,longitude:end.lng,title:p.nickname+' · 终点',...mapMarkers.sprite('trackEnd'),callout:mapMarkers.callout('venue',(p.nickname||'成员').slice(0,6)+' · 终点',{display:'BYCLICK'})});}}
  this.setData({canPoster:!!mine&&exporter.usableSegments(mine.points).length>0,loaded:true,settlementLabel:r.outcome==='cancelled'?'已取消 · 已归档':'已结束 · 已归档',pointCount:count,playerCount:r.players.length,players:r.players.map(p=>({id:p.id,nickname:p.nickname,role:p.role,points:p.points.length,metricText:playerMetrics(p)})),polylines,markers,latitude:first?.lat??r.venue?.lat??this.data.latitude,longitude:first?.lng??r.venue?.lng??this.data.longitude,notice:count?'绿色路线为鼠队，橙色路线为猫队；断线与暂停处不连线':'当前范围无可用轨迹点，暂不能导出'});
 }catch(e){if(this.active&&run===this.serial){this.raw=null;this.setData({loaded:false,canPoster:false,polylines:[],markers:[],players:[],pointCount:0,playerCount:0,error:e.message});}}finally{if(this.active&&run===this.serial)this.setData({loading:false});}},
 openPoster(){if(this.validTrack()&&this.data.canPoster)wx.navigateTo({url:'/room-tools/pages/share/share?matchId='+encodeURIComponent(this.data.matchId)});},
 openExportSheet(){if(!this.validTrack()||!this.data.loaded||!this.data.pointCount||this.data.exporting)return;this.setData({exportSheetOpen:true});},
 closeExportSheet(){this.setData({exportSheetOpen:false});},
 onSelectExport(e){const id=e.detail?.id;this.closeExportSheet();if(id==='csv'||id==='geojson')this.exportFile({currentTarget:{dataset:{format:id}}});},
 async exportFile(e){if(!this.validTrack()||this.data.loading||this.data.exporting||!this.data.pointCount)return;const format=e.currentTarget.dataset.format;if(!['csv','geojson'].includes(format))return;this.setData({exporting:true,error:''});try{const f=exporter.file(this.raw,format),path=wx.env.USER_DATA_PATH+'/'+f.name;wx.getFileSystemManager().writeFileSync(path,f.content,'utf8');this.files.add(path);this.exportPath=path;this.setData({fileName:f.name,notice:'文件已生成，可点击发送导出文件'});}catch(e){if(this.active)this.setData({error:/cancel/i.test(e.errMsg||e.message)?'已取消发送，仍可再次导出':e.message||e.errMsg||'导出失败，请重试'});}finally{if(this.active)this.setData({exporting:false});}},
 async sendFile(){
  if(!this.validTrack()||!this.exportPath||this.data.exporting)return;
  if(typeof wx.shareFileMessage!=='function'){this.setData({error:'当前环境不支持发送文件，请在手机微信中导出'});return;}
  const action=this.sharing={path:this.exportPath,viewer:this.viewer};
  this.setData({exporting:true,error:''});
  let error='';
  try{await new Promise((resolve,reject)=>wx.shareFileMessage({filePath:action.path,fileName:this.data.fileName,success:resolve,fail:reject}));}
  catch(e){error=/cancel/i.test(e.errMsg||e.message)?'已取消发送，文件仍保留，可再次发送':e.message||e.errMsg||'发送失败，请重试';}
  if(this.sharing!==action||action.viewer!==wx.getStorageSync('v2UserId'))return;
  this.sharing=null;
  if(this.active)this.setData({exporting:false,error});else this.sendResult={error};
 }
});
