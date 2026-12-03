const validCenter = p => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude);
const validScale = value => Number.isFinite(value) && value > 0;

// A native region is one atomic observation of center and zoom. Midpoint in
// Mercator Y (and eastward longitude span) also works at the date line.
function regionView(region,width) {
  const sw=region?.southwest,ne=region?.northeast;
  if(!validCenter(sw)||!validCenter(ne)||!(width>0)||ne.latitude<=sw.latitude)return null;
  const span=(ne.longitude-sw.longitude+360)%360;
  if(!span)return null;
  const rad=Math.PI/180,merc=lat=>Math.asinh(Math.tan(lat*rad));
  return {latitude:Math.atan(Math.sinh((merc(sw.latitude)+merc(ne.latitude))/2))/rad,
    longitude:(sw.longitude+span/2+540)%360-180,scale:Math.log2(width*360/(256*span))};
}

// The native map already moved itself. Its observed view is kept off the bound
// properties so a rounded SDK gesture event cannot start a second camera move.
function view(page) {
  const {latitude,longitude,mapScale}=page.data;
  return {latitude,longitude,mapScale,...page.nativeViewport};
}

function cancelRegionRead(page){
  clearTimeout(page.nativeRegionTimer);
  page.nativeRegionTimer=null;
  page.readingNativeRegion=false;
  page.cameraRevision=(page.cameraRevision||0)+1;
}

function manual(page) {
  cancelRegionRead(page);
  page.stopMapEntry?.(true);
  page.cameraTouched = true;
  page.onManualBrowse?.();
}

function recordGesture(page, event, mapId, platform) {
  const detail = event.detail || {}, cause = detail.causedBy || event.causedBy;
  const phase=detail.type||event.type;
  if (!page.active || page.data.artMode || page.data.modelMode || !(['gesture','drag','scale'].includes(cause) || (!cause&&phase==='end'&&page.readingNativeRegion))) return;
  manual(page);
  const revision = page.cameraRevision;
  const current=()=>page.active && page.cameraRevision===revision && !page.data.artMode && !page.data.modelMode;
  const remember = (point,scale) => {
    if (!current()) return;
    const actual=view(page);
    const centerChanged=validCenter(point)&&(actual.latitude!==point.latitude||actual.longitude!==point.longitude);
    if (validCenter(point)) {
      actual.latitude=point.latitude;
      actual.longitude=point.longitude;
    }
    const scaleChanged=validScale(scale)&&scale!==actual.mapScale;
    if(validScale(scale))actual.mapScale=scale;
    page.nativeViewport=actual;
    if(scaleChanged||centerChanged)page.refreshNativePixels?.();
  };
  if(phase==='begin'){
    if(!page.refreshNativePixels || !(page.data.geoData?.vision || page.data.venuePolygons?.length))return;
    const ctx=platform.createMapContext?.(mapId,page);
    if(!ctx?.getRegion)return;
    // WeChat delivers begin/end, so a long continuous drag needs intermediate
    // samples. Only one SDK request is in flight; the endpoint wins a late reply.
    page.readingNativeRegion=true;
    let lastMovement=Date.now();
    const sample=()=>{
      if(!current()||Date.now()-lastMovement>30000)return;
      ctx.getRegion({success:r=>{
        if(!current())return;
        const v=regionView(r,page.data.viewportWidth),prev=view(page);
        if(v&&(v.latitude!==prev.latitude||v.longitude!==prev.longitude||v.scale!==prev.mapScale)){
          lastMovement=Date.now();remember(v,v.scale);
        }
      },
        complete:()=>{if(current())page.nativeRegionTimer=setTimeout(sample,180);}});
    };
    sample();return;
  }
  if(phase!=='end')return;
  const observed=regionView(detail.region,page.data.viewportWidth);
  const center = detail.centerLocation || detail.center || observed;
  const scale=validScale(detail.scale)?detail.scale:observed?.scale;
  remember(center,scale);
  if(!validCenter(center)||!validScale(scale)){
    const context=platform.createMapContext?.(mapId,page);
    if(!validCenter(center))context?.getCenterLocation?.({success:p=>remember(p)});
    if(!validScale(scale))context?.getScale?.({success:r=>remember(null,r.scale)});
  }
}

function setView(page,changes) {
  cancelRegionRead(page);
  const actual=view(page),target={...actual,...changes},revision=page.cameraRevision;
  const apply=()=>{
    if(page.cameraRevision!==revision||!page.active||page.data.artMode||page.data.modelMode)return;
    page.nativeViewport=null;
    page.setData(target);
    page.refreshNativePixels?.();
  };
  // If a requested value equals the old binding, first match that binding to
  // the view on screen so the explicit command reaches the native component.
  if(Object.keys(changes).some(k=>target[k]===page.data[k]&&target[k]!==actual[k]))page.setData(actual,apply);
  else apply();
}

function zoom(page,direction) {
  manual(page);
  const previous=view(page).mapScale,scale=Math.max(3,Math.min(20,previous+direction));
  if(scale!==previous)setView(page,{mapScale:scale});
}

function locate(page, point, mapId, platform) {
  manual(page);
  const target = {latitude:point.lat,longitude:point.lng};
  // A native drag may not have delivered its end coordinates yet. Moving to
  // the same bound values must still move the actual native camera.
  const scale=view(page).mapScale;
  if (page.data.latitude !== target.latitude || page.data.longitude !== target.longitude) {
    setView(page,target);
    return;
  }
  const revision=page.cameraRevision;
  page.nativeViewport={...target,mapScale:scale};
  page.refreshNativePixels?.();
  const refresh=()=>{
    if (!page.active || page.cameraRevision!==revision || page.data.artMode || page.data.modelMode) return;
    // Force a changed native binding after a drag whose end coordinates haven't
    // arrived. The intermediate target is one centimetre from the desired fix.
    page.setData({latitude:target.latitude + (target.latitude>0?-1:1)*1e-7,mapScale:scale},()=>{
      if(page.active && page.cameraRevision===revision) page.setData(target);
    });
  };
  const ctx=platform.createMapContext?.(mapId,page);
  if(ctx?.moveToLocation) ctx.moveToLocation({...target,fail:refresh});
  else refresh();
}

module.exports={manual,recordGesture,cancelRegionRead,locate,view,zoom,setView};
