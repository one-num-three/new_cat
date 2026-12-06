const presentation = require('../../utils/presentation');
const mapCamera = require('../../utils/native-map-camera');
const catalog=require('../../utils/venue-catalog');
const foreground=require('../../utils/foreground-location'),osm=require('../../utils/osm-art-registration'),mapMarkers=require('../../utils/map-markers');
const scenarios=require('../../utils/location-scenarios');
const modelResources=require('../../utils/model-resources'),venueResources=require('../../utils/venue-resources'),modelMap=require('../../utils/model-map');

function layoutKey(metrics) {
  return [metrics.viewportWidth, metrics.viewportHeight, metrics.fontScale, metrics.navHeight, metrics.safeBottom].join(':');
}

Page({
  data: {
    navHeight:64, viewportWidth:390, viewportHeight:844, fontScale:1, safeBottom:0, themeMode:'day', nightMode:false,
    mapId:catalog.DEFAULT_ID,venueOptions:catalog.options,venueMapIndex:0,venueName:catalog.get().label,venueSheetOpen:false,venueSheetItems:[],layoutKey:'', venueSource:catalog.get().src,locationOn:false,locDenied:false,locationText:'点定位图标，查看真实本人位置',locationError:'',coordinateText:'',geoData:{points:[],regions:[]},artMode:true,modelMode:false,layerLoading:false,layerSheetOpen:false,layerOptions:[],markers:[],latitude:32.0584,longitude:118.7968,hasPosition:false,mapScale:17
  },
  onLoad(options={}) { this.selectMap(options.mapId||catalog.DEFAULT_ID);this.refreshLayout();this.simulation=scenarios.get(options.simPosition,this.data.mapId);if(options.simPosition&&!this.simulation)this.setData({locationError:'模拟定位仅限电脑开发工具；真机请点准星获取实际位置'}); },
  selectMap(id){const image=catalog.get(id);if(!image){this.setData({venueError:'未知场地地图'});return;}if(id!==this.data.mapId){this.nativeViewport=null;this.cameraRevision=(this.cameraRevision||0)+1;}if(this.simulation&&id!=='seu-jiulonghu-v1'){this.simulation=null;this.simulationStopped=true;this.stopGps();}this.setData({...(id!=='seu-jiulonghu-v1'&&this.data.modelMode?{modelMode:false,artMode:true}:{}),...(!this.position?{latitude:image.demoPoints?.[0]?.lat??32.0584,longitude:image.demoPoints?.[0]?.lng??118.7968}:{}),...(image.nativeOnly?{artMode:false,modelMode:false}:catalog.get(this.data.mapId)?.nativeOnly?{artMode:true}:{}),mapId:image.id,venueSource:image.src,venueName:image.label,venueMapIndex:catalog.options.findIndex(x=>x.id===image.id),venueError:''});if(this.position)this.displayPosition(this.position);},
  selectVenueMap(e){const item=catalog.options[Number(e.detail.value)];if(item)this.selectMap(item.id);},
  openVenueSheet(){const items=catalog.options.map(item=>({id:item.id,label:item.label,hint:item.id===this.data.mapId?'当前地图':''}));this.setData({venueSheetOpen:true,venueSheetItems:items});},
  onSelectVenue(e){const id=e.detail?.id;this.setData({venueSheetOpen:false});if(id)this.selectMap(id);},
  closeVenueSheet(){this.setData({venueSheetOpen:false});},
  onShow() { if(this._resourceHide){this._resourceHide=false;return;}this.active=true;this.refreshLayout();if(this.simulation&&!this.simulationStopped)this.startSimulation();else if(this.resumeLocationAfterResource){this.resumeLocationAfterResource=false;this.locate();} },
  onHide(){if(venueResources.isBootstrapping?.()||modelResources.isBootstrapping?.()){this._resourceHide=true;return;}this.stopGps();this.active=false;},onUnload(){this.unloaded=true;this._resourceHide=false;this.stopGps();this.active=false;},
  locate(){
    if(this.simulation){this.simulationStopped=false;this.startSimulation();this.focusPosition();return;}
    if(this.data.locationOn&&this.position){this.focusPosition();return;}
    if(this.gps?.isActive())this.gps.stop();
    this.awaitingLocate=true;this.active=true;this.setData({locationOn:true,locDenied:false,locationError:'',locationText:'正在获取真实位置…'});
    if(!this.gps)this.gps=foreground.create(p=>{if(this.active&&this.data.locationOn)this.displayPosition(p);},e=>{if(!this.active)return;this.position=null;const msg=e?.errMsg||'';if((e?.errno===104||/privacy/i.test(msg))&&typeof wx!=='undefined'&&'requirePrivacyAuthorize' in wx){this.setData({locationOn:false,locDenied:false,hasPosition:false,geoData:{points:[],regions:[]},markers:[],coordinateText:'',locationText:'等待隐私授权',locationError:'需先同意隐私保护指引后才可获取位置'});try{wx.requirePrivacyAuthorize({success:()=>{if(this.active)this.locate();},fail:()=>{}});}catch{}return;}const denied=/auth|deny|denied|permission/i.test(msg);this.setData({locationOn:!!this.gps?.isActive(),locDenied:denied,hasPosition:false,geoData:{points:[],regions:[]},markers:[],coordinateText:'',locationText:'暂无可用位置',locationError:denied?'请在微信设置中允许定位后重试':e?.message||msg||'定位未完成，请重试'});});
    this.gps.start();
  },
  openPermSettings(){
    if(typeof wx==='undefined'||typeof wx.openSetting!=='function')return;
    wx.openSetting({success:r=>{if(this.unloaded)return;const granted=!!r?.authSetting?.['scope.userLocation'];this.setData({locDenied:!granted});if(granted&&this.active)this.locate();}});
  },
  displayPosition(p){
    this.position=p;const projected=this.data.modelMode?modelMap.project(p,this.data.mapId):osm.project(p,'gcj02',this.data.mapId),first=!this.data.hasPosition,simulated=!!p.simulated;
    const notice=!osm.available(this.data.mapId)?'此地图的定位参考尚未启用，可切换实时地图':catalog.contains(this.data.mapId,p)?'当前位置超出图片参考范围；可切换实时地图':'当前位置远离所选场地，请核对场地或切换实时地图';
    const centerRequested=this.awaitingLocate||(first&&!this.cameraTouched);this.awaitingLocate=false;
    const point=mapMarkers.board.guidePoint(p,simulated?'模拟本人':'本人');
    const markers=mapMarkers.board.native([point],this.data.mapScale,Date.now()).markers;
    if(simulated)markers[0].title='模拟本人位置';
    this.setData({hasPosition:true,locDenied:false,simulated,locationText:simulated?'模拟定位 · '+p.label:'本人 · 精度约'+Math.round(p.accuracy)+'米',coordinateText:(simulated?'模拟 ':'')+'GCJ-02 '+p.lat.toFixed(6)+', '+p.lng.toFixed(6),locationError:this.data.modelMode?(projected?'3D近似参考，实地精度待核验':'位置超出模型参考，请切实时地图'):!this.data.artMode?'':projected?'OSM参考位置，实地精度待核验':notice,geoData:{points:[point],regions:[]},markers});
    if(centerRequested){
      if(!this.data.artMode&&!this.data.modelMode)mapCamera.locate(this,p,'guideMap',wx);
      else if(projected){this.needsInitialFocus=true;wx.nextTick(()=>this.onArtReady());}
    }
  },
  onArtReady(){if(this.active&&this.position&&this.needsInitialFocus&&(this.data.artMode||this.data.modelMode)&&this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt')?.focusSelf(true))this.needsInitialFocus=false;},
  focusPosition(){this.markManualCamera();if((this.data.artMode||this.data.modelMode)&&!this.selectComponent(this.data.modelMode?'.campusModel':'.venueArt')?.focusSelf())this.setData({locationError:'本人位置超出此图参考或地图未就绪，请切换实时地图'});else if(!this.data.artMode&&!this.data.modelMode&&this.position)mapCamera.locate(this,this.position,'guideMap',wx);},
  startSimulation(){if(this.gps)this.gps.stop();this.setData({locationOn:true});this.displayPosition(this.simulation);},
  stopGps(e){if(e?.currentTarget)this.simulationStopped=true;if(this.gps)this.gps.stop();this.position=null;this.needsInitialFocus=false;this.awaitingLocate=false;this.cameraRevision=(this.cameraRevision||0)+1;this.setData({locationOn:false,locDenied:false,hasPosition:false,simulated:false,locationText:'点定位图标，查看真实本人位置',locationError:'',coordinateText:'',geoData:{points:[],regions:[]},markers:[]});},
  toggleLayer(){if(this.data.layerLoading)return;if(this.data.mapId!=='seu-jiulonghu-v1'){this.selectMapLayer(this.data.artMode?'native':'art');return;}if(typeof wx!=='undefined'&&typeof wx.showActionSheet==='function'){wx.showActionSheet({itemList:['像素地图','实时地图','3D校园 · 体量示意'],success:r=>this.selectMapLayer(['art','native','model'][r.tapIndex])});return;}this.openLayerSheet();},
  openLayerSheet(){if(this.data.layerLoading)return;if(this.data.mapId!=='seu-jiulonghu-v1'){this.selectMapLayer(this.data.artMode?'native':'art');return;}this.setData({layerSheetOpen:true,layerOptions:[{id:'art',label:'像素地图',hint:'手绘风格场地导览图',active:!!this.data.artMode},{id:'native',label:'实时地图',hint:'微信标准地图与精确导航',active:!this.data.artMode&&!this.data.modelMode},{id:'model',label:'3D校园 · 体量示意',hint:'九龙湖三维建筑体量参考',active:!!this.data.modelMode}]});},
  onSelectLayer(e){const id=e.detail?.id;this.setData({layerSheetOpen:false});if(id)this.selectMapLayer(id);},
  closeLayerSheet(){this.setData({layerSheetOpen:false});},
  async selectMapLayer(layer){
    const id=this.data.mapId,previous=this.data.modelMode?'model':this.data.artMode?'art':'native';
    if(previous===layer||(catalog.get(id)?.nativeOnly&&layer!=='native'))return;
    if(!['art','native','model'].includes(layer)||this.data.layerLoading)return;
    if(layer==='model'&&!modelMap.available(id))return;
    this.setData({layerLoading:true});
    try{
      if(layer==='model'){this.resumeLocationAfterResource=this.data.locationOn&&!this.simulation;await modelResources.ensure();}
      if(this.unloaded||id!==this.data.mapId)return;
      const remembered=previous==='native'?this.nativeViewport:null;
      this.nativeViewport=null;
      this.cameraRevision=(this.cameraRevision||0)+1;
      this.setData({...remembered,artMode:layer==='art',modelMode:layer==='model'});
      if(this.position)this.displayPosition(this.position);
    }catch(e){if(this.active)this.setData({locationError:e.message});}
    finally{this.resumeLocationAfterResource=false;if(!this.unloaded)this.setData({layerLoading:false});}
  },
  useArtMap(){this.selectMapLayer('art');},
  modelZoomIn(){this.selectComponent('.campusModel')?.zoomIn();},modelZoomOut(){this.selectComponent('.campusModel')?.zoomOut();},modelReset(){this.selectComponent('.campusModel')?.reset();},tiltModel(){this.selectComponent('.campusModel')?.tilt();},
  markManualCamera(){mapCamera.manual(this);this.awaitingLocate=false;this.needsInitialFocus=false;},
  onNativeRegion(e){mapCamera.recordGesture(this,e,'guideMap',wx);if(this.cameraTouched){this.awaitingLocate=false;this.needsInitialFocus=false;}},
  onResize(event) { this.refreshLayout(event); },
  refreshLayout(event) {
    const metrics = event ? presentation.resize(event) : presentation.metrics();
    this.setData({...metrics, layoutKey:layoutKey(metrics)});
  },
  goBack() {
    wx.navigateBack({delta:1, fail() { wx.reLaunch({url:'/pages/index/index'}); }});
  }
});
