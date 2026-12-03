const validCenter = p => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude);
const validScale = value => Number.isFinite(value) && value > 0;

// The native map already moved itself. Its observed view is kept off the bound
// properties so a rounded SDK gesture event cannot start a second camera move.
function view(page) {
  const {latitude,longitude,mapScale}=page.data;
  return {latitude,longitude,mapScale,...page.nativeViewport};
}

function manual(page) {
  page.stopMapEntry?.(true);
  page.cameraTouched = true;
  page.onManualBrowse?.();
  page.cameraRevision = (page.cameraRevision || 0) + 1;
}

function recordGesture(page, event, mapId, platform) {
  const detail = event.detail || {}, cause = detail.causedBy || event.causedBy;
  if (!page.active || page.data.artMode || page.data.modelMode || !['gesture','drag','scale'].includes(cause)) return;
  manual(page);
  if ((detail.type || event.type) !== 'end') return;
  const revision = page.cameraRevision;
  const remember = (point,scale) => {
    if (!page.active || page.cameraRevision !== revision || page.data.artMode || page.data.modelMode) return;
    const actual=view(page);
    if (validCenter(point)) {
      actual.latitude=point.latitude;
      actual.longitude=point.longitude;
    }
    const scaleChanged=validScale(scale)&&scale!==actual.mapScale;
    if(validScale(scale))actual.mapScale=scale;
    page.nativeViewport=actual;
    if(scaleChanged)page.refreshNativePixels?.();
  };
  const center = detail.centerLocation || detail.center;
  remember(center,detail.scale);
  if(!validCenter(center)||!validScale(detail.scale)){
    const context=platform.createMapContext?.(mapId,page);
    if(!validCenter(center))context?.getCenterLocation?.({success:p=>remember(p)});
    if(!validScale(detail.scale))context?.getScale?.({success:r=>remember(null,r.scale)});
  }
}

function setView(page,changes) {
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

module.exports={manual,recordGesture,locate,view,zoom,setView};
