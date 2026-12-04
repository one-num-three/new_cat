const playFit=require('../../utils/play-camera-fit');
const playBoundary=require('../../utils/play-boundary');
const geometry=require('../../utils/venue-camera');
const art=require('../../utils/venue-art-config');
const geo=require('../../utils/geo-registration');
const osm=require('../../utils/osm-art-registration');
const markers=require('../../utils/map-markers');
const boundary=require('../../utils/venue-boundary');
const catalog=require('../../utils/venue-catalog'),resources=require('../../utils/venue-resources');
const TOUR_ZOOM=1.28, TOUR_LEG_MS=7500;
Component({
 properties:{appearance:{type:String,value:'day'},imageId:{type:String,value:catalog.DEFAULT_ID},scrollTop:{type:Number,value:0},registration:{type:Object,value:null},osmReference:{type:Boolean,value:false},geoData:{type:Object,value:null},calibrationMode:{type:Boolean,value:false},pins:{type:Array,value:[]},src:{type:String,value:art.src},sourceWidth:{type:Number,value:art.width},sourceHeight:{type:Number,value:art.height},layoutKey:{type:String,value:''},compact:{type:Boolean,value:false},autoTour:{type:Boolean,value:true}},
 data:{boundaryLines:[],overlayPoints:[],overlayRegions:[],overlayPins:[],showSelf:false,inverseScale:1,fitReady:false,imageState:'loading',imageNodes:[],fitWidth:0,fitHeight:0,x:0,y:0,scaleValue:1,zoomLabel:'1.00×',canZoomOut:false,canZoomIn:true,mode:'auto',showControls:false,imageAnimation:{}},
 observers:{'registration,geoData,pins,osmReference,calibrationMode,appearance'(){if(this._alive)this._overlays();},'imageId,src'(){if(this._alive&&(this.data.imageId!==this._loadedImageId||this.data.src!==this._loadedSrc)){this._fit=null;this._userInterrupted=false;this._reloadImage();this._scheduleFit();}},'layoutKey,compact,sourceWidth,sourceHeight'(){if(this._alive)this._scheduleFit(true);},autoTour(value){if(!this._alive)return;if(value&&!this._userInterrupted)this._startTour();else this._stopTour(true);}},
 lifetimes:{attached(){this._alive=true;this._visible=true;this._measureSerial=0;this._imageSerial=0;this._tourSerial=0;this._camera={x:0,y:0,scale:1};this._reloadImage();this._scheduleFit();},detached(){this._alive=false;this._visible=false;this._measureSerial++;this._imageSerial++;this._stopTour(false);this._gesture=null;}},
 pageLifetimes:{hide(){this._resumeAfterShow=this.data.mode==='auto';this._visible=false;this._stopTour(false);this._gesture=null;this._tapStart=null;},show(){this._visible=true;if(this._resumeAfterShow&&!this._userInterrupted)this._startTour();}},
 methods:{
  _overlays(){if(!this._alive||!this._fit)return;const image=catalog.get(this.data.imageId),validArt=!!image&&this.data.src===image.src&&this.data.sourceWidth===image.width&&this.data.sourceHeight===image.height;const f=!validArt?{points:[],regions:[]}:this.data.osmReference&&!this.data.calibrationMode?osm.overlay(this.data.geoData,this.data.registration,this._fit.width,this._fit.height,this.data.imageId):geo.frame(this.data.geoData,this.data.registration,this._fit.width,this._fit.height,this.data.imageId);const sampled=validArt?boundary.sample(this.data.geoData?.boundary):[];
   const lineSegments=points=>{const ring=points.map(p=>this.data.registration?geo.project(p,this.data.registration,this.data.imageId):this.data.osmReference?osm.project(p,'gcj02',this.data.imageId):null);return ring.length&&ring.every(Boolean)?ring.slice(1).map((q,i)=>{const p=ring[i],x=p.u*this._fit.width,y=p.v*this._fit.height,dx=(q.u-p.u)*this._fit.width,dy=(q.v-p.v)*this._fit.height;return {id:i,x,y,width:Math.hypot(dx,dy),angle:Math.atan2(dy,dx)*180/Math.PI};}):[];};
   const mapUV=p=>this.data.registration?geo.project(p,this.data.registration,this.data.imageId):this.data.osmReference?osm.project(p,'gcj02',this.data.imageId):null;
   const screen=p=>p&&{x:p.u*this._fit.width,y:p.v*this._fit.height};
   const data=this.data.geoData;
   const tip=data?.headingTip&&validArt?screen(mapUV(data.headingTip)):null;
   this._boardPoints=[];
   const legacy=[];
   for(const projected of f.points){
     const source=data?.points?.[projected.id];
     if(source?.piece){
       this._boardPoints.push({...projected,id:source.id,piece:source.piece,...(projected.tone==='self'?{headingTip:tip}:{})});
     }else{const pin=markers.overlay(projected);if(pin)legacy.push(pin);}
   }
   const accuracyLines=[];
   if(validArt && data?.accuracyRing?.length){
     const ring=data.accuracyRing.map(p=>screen(mapUV(p)));
     for(let i=0;i<ring.length;i+=2){
       const a=ring[i],b=ring[(i+1)%ring.length];
       if(a&&b)accuracyLines.push({id:i,x:a.x,y:a.y,width:Math.hypot(b.x-a.x,b.y-a.y),angle:Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI});
     }
   }
   const itemTrail=markers.items.projectTrail(validArt && data?.itemEffect,p=>screen(mapUV(p)));
   const lines=lineSegments(sampled),zone=this.data.geoData?.supplyZone;
   const supplyLines=validArt&&zone?lineSegments(boundary.sample(boundary.outline(zone))):[];
   this._supplyCenter=supplyLines.length?screen(mapUV(zone)):null;
   const vision=validArt&&!this.data.calibrationMode?this.data.geoData?.vision:null;
   const fogKey=vision?JSON.stringify([vision,this.data.imageId,this.data.registration,this.data.appearance]):'';
   if(fogKey!==this._fogKey){this._fogKey=fogKey;this.setData({visionMask:vision?osm.visionMask(vision,this.data.registration,this.data.imageId,this.data.appearance):''});}
   const maskKey=data?.playMap?JSON.stringify([lines,this._fit.width,this._fit.height]):'';
   const maskPatch=maskKey===this._outsideKey?{}:{outsideMask:data?.playMap?playBoundary.artMask(lines,this._fit.width,this._fit.height):''};
   this._outsideKey=maskKey;
   this.setData({...maskPatch,itemTrail,boundaryLines:lines,supplyLines,showSelf:f.points.some(p=>p.tone==='self'),accuracyLines,boardPins:markers.board.layout(this._boardPoints,this._camera?.scale||1),overlayPoints:legacy,overlayRegions:f.regions,overlayPins:(this.data.pins||[]).slice(0,16).filter(p=>p&&Number.isFinite(p.u)&&Number.isFinite(p.v)).map((p,i)=>({id:i,x:p.u*this._fit.width,y:p.v*this._fit.height,label:i+1}))});if(this.data.osmReference&&!this.data.calibrationMode)this.triggerEvent('projection',{omittedRegions:(f.omittedRegions||0)+(zone&&!supplyLines.length?1:0),omittedBoundary:sampled.length>0&&!lines.length,source:!validArt?'none':this.data.registration?'room':osm.available(this.data.imageId)?'osm':'none'});},
  onBoardPick(e){
    if(this._tapMoved||!this._alive||!this._visible)return;
    const pin=this.data.boardPins.find(p=>p.id===Number(e.currentTarget.dataset.id));
    if(pin)this.triggerEvent('piecepick',{keys:pin.hitKeys});
  },
  onGroundTap(){if(!this._tapMoved && this.data.boardPins?.length)this.triggerEvent('piececlear');},
  remeasure(){if(this._alive)this._scheduleFit(true);},
  _minScale(){return this._fit&&this._vp?Math.min(1,this._vp.width/this._fit.width,this._vp.height/this._fit.height):1;},
  _padding(){return geometry.panPadding(this._vp.width,this._vp.height);},
  _bound(c){return geometry.boundCamera(this._vp.width,this._vp.height,this._fit.width,this._fit.height,c,this._minScale(),this._padding());},
  _sample(){if(!this._segment)return {...this._camera};return geometry.interpolate(this._segment.from,this._segment.to,(Date.now()-this._segment.at)/this._segment.duration);},
  _publish(c){if(!this._alive)return;const canZoomOut=c.scale>this._minScale()+1e-6,canZoomIn=c.scale<geometry.MAX_SCALE-1e-6,changed=canZoomOut!==this.data.canZoomOut||canZoomIn!==this.data.canZoomIn;this.setData({...(this._boardPoints?.length && c.scale!==this.data.scaleValue?{boardPins:markers.board.layout(this._boardPoints,c.scale)}:{}),x:c.x,y:c.y,scaleValue:c.scale,inverseScale:1/c.scale,zoomLabel:c.scale.toFixed(2)+'×',canZoomOut,canZoomIn});if(changed&&!this.data.calibrationMode)this.triggerEvent?.('camera',{canZoomOut,canZoomIn});},
  _animate(c,duration=0){if(!this._alive)return;const a=wx.createAnimation({duration,timingFunction:'linear',transformOrigin:'0 0'});a.translate3d(c.x,c.y,0).scale(c.scale).step();this.setData({imageAnimation:a.export()});},
  _paint(c){if(!this._alive||!this._fit)return;this._segment=null;this._camera=this._bound(c);this._publish(this._camera);this._animate(this._camera);},
  _scheduleFit(preserve=true){const serial=++this._measureSerial;wx.nextTick(()=>{if(!this._alive||serial!==this._measureSerial)return;this.createSelectorQuery().select('.venueViewport').boundingClientRect(rect=>{
   if(!this._alive||serial!==this._measureSerial)return;const fit=geometry.fitCover(rect&&rect.width,rect&&rect.height,this.data.sourceWidth,this.data.sourceHeight);
   if(!fit.valid){this._stopTour(false);this._fit=null;this.setData({fitReady:false});return;}
   if(preserve&&this._fit&&this.data.fitReady&&Math.abs(this._fit.width-fit.width)<.01&&Math.abs(this._fit.height-fit.height)<.01){const previous=this._vp,current=this._sample(),changed=previous.width!==rect.width||previous.height!==rect.height;this._vp=rect;this._vpScrollTop=this.data.scrollTop;if(changed){this._stopTour(false);this._paint({...current,x:current.x+(rect.width-previous.width)/2,y:current.y+(rect.height-previous.height)/2});if(!this._userInterrupted)this._startTour();}return;}
   const oldFit=this._fit,oldVp=this._vp,old=this._sample();this._stopTour(false);this._vp=rect;this._vpScrollTop=this.data.scrollTop;this._fit=fit;this._gesture=null;
   let c={x:fit.x,y:fit.y,scale:1};if(preserve&&oldFit&&oldVp&&this._userInterrupted){const u=(oldVp.width/2-old.x)/(oldFit.width*old.scale),v=(oldVp.height/2-old.y)/(oldFit.height*old.scale);c={x:rect.width/2-u*fit.width*old.scale,y:rect.height/2-v*fit.height*old.scale,scale:old.scale};}
   this.setData({fitReady:true,fitWidth:fit.width,fitHeight:fit.height});this._paint(c);this._overlays();if(!this._userInterrupted)this._startTour();if(this.data.imageState==='ready')this.triggerEvent('ready');
  }).exec();});},
  _reloadImage(){this._loadedImageId=this.data.imageId;this._loadedSrc=this.data.src;this._stopTour(false);const generation=++this._imageSerial;this._fogKey=null;this._outsideKey=null;this._boardPoints=[];this.setData({itemTrail:[],boardPins:[],accuracyLines:[],outsideMask:'',visionMask:'',imageState:this.data.src?'loading':'error',imageNodes:[],boundaryLines:[],supplyLines:[],overlayPoints:[],overlayRegions:[],showSelf:false,showControls:false});const mount=()=>wx.nextTick(()=>{if(this._alive&&generation===this._imageSerial&&this.data.src)this.setData({imageNodes:[generation]});});const image=catalog.get(this.data.imageId);if(image?.subpackage&&this.data.src===image.src&&!resources.ready?.(image.id))resources.ensure(image.id).then(mount,()=>{if(this._alive&&generation===this._imageSerial)this.setData({imageState:'error'});});else mount();},
  _currentImage(e){return this._alive&&e.currentTarget&&Number(e.currentTarget.dataset.generation)===this._imageSerial;},
  onImageLoad(e){if(!this._currentImage(e)||this.data.imageState==='ready')return;this.setData({imageState:'ready',...(!this.data.autoTour?{mode:'manual',showControls:true}:{})});this._startTour();if(this._fit)this.triggerEvent('ready');},
  onImageError(e){if(!this._currentImage(e))return;this._stopTour(false);this.setData({imageState:'error'});},
  retry(){if(!this._alive)return;this._userInterrupted=false;this._reloadImage();this._scheduleFit();},
  _stopTour(manual){this._tourSerial=(this._tourSerial||0)+1;if(this._tourTimer!=null)clearTimeout(this._tourTimer);this._tourTimer=null;if(this._segment&&this._fit&&this._vp)this._paint(this._sample());this._segment=null;if(manual&&this._alive){this._userInterrupted=true;this.setData({mode:'manual',showControls:true});}},
  _startTour(){if(!this._alive||!this._visible||!this._fit||this.data.imageState!=='ready'||!this.data.autoTour||this._userInterrupted)return;this._stopTour(false);this.setData({mode:'auto',showControls:false});this._paint(geometry.zoomAt(this._camera,TOUR_ZOOM,this._vp.width/2,this._vp.height/2,this._vp.width,this._vp.height,this._fit.width,this._fit.height));this._tourIndex=0;const serial=this._tourSerial;wx.nextTick(()=>{if(this._alive&&serial===this._tourSerial&&!this._userInterrupted)this._tourLeg(serial);});},
  _tourLeg(serial){if(!this._alive||!this._visible||serial!==this._tourSerial||this._userInterrupted)return;const targets=geometry.perimeter(this._vp.width,this._vp.height,this._fit.width,this._fit.height,TOUR_ZOOM),to=targets[this._tourIndex%4],from={...this._camera};this._segment={from,to,at:Date.now(),duration:TOUR_LEG_MS};this._animate(to,TOUR_LEG_MS);this._tourTimer=setTimeout(()=>{this._tourTimer=null;if(!this._alive||!this._visible||serial!==this._tourSerial)return;this._segment=null;this._camera={...to};this._publish(to);this._tourIndex++;this._tourLeg(serial);},TOUR_LEG_MS);},
  resumeTour(){if(!this._alive)return;this._gesture=null;this._userInterrupted=false;this._startTour();},
  reset(){if(!this._alive||!this._fit)return;this._stopTour(true);this._gesture=null;this._paint({x:this._fit.x,y:this._fit.y,scale:1});},
  _points(e){return (e.touches||[]).slice(0,2).map(t=>{const x=Number.isFinite(t.clientX)?t.clientX:t.pageX,y=Number.isFinite(t.clientY)?t.clientY:t.pageY;return Number.isFinite(x)&&Number.isFinite(y)?{x:x-(this._vp.left||0),y:y-(this._vp.top||0)+(this.data.scrollTop||0)-(this._vpScrollTop||0)}:null;}).filter(Boolean);},
  _begin(points){
    const [a,b]=points;
    this._gesture=!a?null:b?{count:2,x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.hypot(a.x-b.x,a.y-b.y)}:{count:1,...a};
  },
  _flushGesture(){
    const c=this._camera;
    if(c.x===this.data.x&&c.y===this.data.y&&c.scale===this.data.scaleValue)return;
    this._publish(c);
    this._animate(c);
  },
  onTouchStart(e){if(!this._alive||!this._visible||!this._fit||this.data.imageState!=='ready')return;const points=this._points(e);if(!points.length)return;this.triggerEvent?.('manualcamera');this._stopTour(true);this._tapStart=points[0];this._tapMoved=points.length>1;this._lastPaintAt=-Infinity;this._begin(points);},
  onTouchMove(e){
    if(!this._alive||!this._visible||!this._gesture||!this._fit)return;
    const points=this._points(e),previous=this._gesture;
    if(!points.length)return;
    if(this._tapStart&&(points.length>1||Math.hypot(points[0].x-this._tapStart.x,points[0].y-this._tapStart.y)>8))this._tapMoved=true;
    this._begin(points);
    const next=this._gesture,c=this._camera;
    if(next.count!==previous.count)return;
    let scale=c.scale;
    if(next.count===2){
      if(previous.distance<1||next.distance<1)return;
      scale=geometry.clampScale(c.scale*next.distance/previous.distance,this._minScale());
    }
    // Work from the previous bounded frame so reversing at an edge responds immediately.
    this._camera=this._bound({x:next.x-(previous.x-c.x)*scale/c.scale,y:next.y-(previous.y-c.y)*scale/c.scale,scale});
    if(Date.now()-this._lastPaintAt>=32){this._lastPaintAt=Date.now();this._flushGesture();}
  },
  onTouchEnd(e){if(!this._alive||!this._visible||!this._fit||!this._gesture)return;if(this.data.calibrationMode&&!this._tapMoved&&this._tapStart){const q=this._tapStart,u=(q.x-this._camera.x)/(this._fit.width*this._camera.scale),v=(q.y-this._camera.y)/(this._fit.height*this._camera.scale);if(u>=0&&u<=1&&v>=0&&v<=1)this.triggerEvent('point',{u,v});}this._tapStart=null;this._flushGesture();this._begin(this._points(e));},
  onTouchCancel(){this._tapMoved=true;this._tapStart=null;if(this._alive&&this._visible&&this._fit&&this._gesture)this._flushGesture();this._gesture=null;},
  _zoom(delta){if(!this._alive||!this._visible||!this._fit||this.data.imageState!=='ready')return;this._stopTour(true);this._gesture=null;this._paint(geometry.zoomAt(this._camera,this._camera.scale+delta,this._vp.width/2,this._vp.height/2,this._vp.width,this._vp.height,this._fit.width,this._fit.height,this._minScale(),this._padding()));},
  focusSelf(initial=false){return this.focusPoint('self',initial===true);},
  getView(){
    if(!this._vp||!this._fit||this.data.imageState!=='ready')return null;
    const {x,y,scale}=this._camera;
    return {u:(this._vp.width/2-x)/(this._fit.width*scale),v:(this._vp.height/2-y)/(this._fit.height*scale),scale};
  },
  entranceFrames(){
    const to={...this._camera},vp=this._vp,fit=this._fit;
    if(!vp||!fit)return null;
    const from=geometry.zoomAt(to,to.scale/1.7,vp.width/2,vp.height*.52,vp.width,vp.height,fit.width,fit.height,this._minScale(),this._padding());
    if(to.scale-from.scale<.02)return null;
    return progress=>{if(this._alive&&this._visible&&this._fit===fit)this._paint(geometry.interpolate(from,to,progress));};
  },
  restoreView(view){
    if(!this._vp||!this._fit||this.data.imageState!=='ready')return false;
    this._stopTour(true);
    this._paint({x:this._vp.width/2-view.u*this._fit.width*view.scale,y:this._vp.height/2-view.v*this._fit.height*view.scale,scale:view.scale});
    return true;
  },
  focusPoint(tone,initial=false,enemyKey){
    if(!this._alive||!this._visible||!this._fit||this.data.imageState!=='ready')return false;
    if(enemyKey&&!this.data.geoData?.playMap)return false;
    const points=this._boardPoints?.length?this._boardPoints:this.data.overlayPoints||[];
    const point=tone==='supply'?this._supplyCenter:points.find(p=>p.tone===tone);if(!point)return false;
    let target={...point,scale:this._camera.scale};
    if(initial&&this.data.geoData?.playMap){
      const enemy=enemyKey && points.find(p=>p.tone==='enemy'&&p.piece?.key===enemyKey);
      if(enemyKey&&!enemy)return false;
      target=playFit.fit(enemy?[point,enemy]:points,this._vp.width*.72,this._vp.height*.55,geometry.MAX_SCALE,this._minScale());
      if(enemy)target.scale=Math.max(this._camera.scale,target.scale);
    }
    this._stopTour(true);
    this._paint({scale:target.scale,x:this._vp.width/2-target.x*target.scale,y:this._vp.height*.52-target.y*target.scale});
    return true;
  },
  zoomIn(){this._zoom(.25);},zoomOut(){this._zoom(-.25);}
 }
});
