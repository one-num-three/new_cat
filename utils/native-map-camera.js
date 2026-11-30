const validCenter = p => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude);

function manual(page) {
  page.stopMapEntry?.(true);
  page.cameraTouched = true;
  page.cameraRevision = (page.cameraRevision || 0) + 1;
}

function recordGesture(page, event, mapId, platform) {
  const detail = event.detail || {}, cause = detail.causedBy || event.causedBy;
  if (!['gesture','drag','scale'].includes(cause)) return;
  manual(page);
  if ((detail.type || event.type) !== 'end') return;
  const revision = page.cameraRevision;
  const remember = point => {
    if (!page.active || page.cameraRevision !== revision || page.data.artMode || page.data.modelMode) return;
    const patch = {};
    if (validCenter(point)) {
      if (point.latitude !== page.data.latitude) patch.latitude = point.latitude;
      if (point.longitude !== page.data.longitude) patch.longitude = point.longitude;
    }
    if (Number.isFinite(detail.scale) && detail.scale !== page.data.mapScale) patch.mapScale = detail.scale;
    if (Object.keys(patch).length) {
      page.setData(patch);
      page.refreshNativePixels?.();
    }
  };
  const center = detail.centerLocation || detail.center;
  remember(center);
  if (!validCenter(center)) platform.createMapContext?.(mapId,page)?.getCenterLocation?.({success:remember});
}

function locate(page, point, mapId, platform) {
  manual(page);
  const target = {latitude:point.lat,longitude:point.lng};
  // A native drag may not have delivered its end coordinates yet. Moving to
  // the same bound values must still move the actual native camera.
  if (page.data.latitude !== target.latitude || page.data.longitude !== target.longitude) {
    page.setData(target);
    page.refreshNativePixels?.();
    return;
  }
  const revision=page.cameraRevision;
  const refresh=()=>{
    if (!page.active || page.cameraRevision!==revision || page.data.artMode || page.data.modelMode) return;
    // Force a changed native binding after a drag whose end coordinates haven't
    // arrived. The intermediate target is one centimetre from the desired fix.
    page.setData({latitude:target.latitude + (target.latitude>0?-1:1)*1e-7},()=>{
      if(page.active && page.cameraRevision===revision) page.setData(target);
    });
  };
  const ctx=platform.createMapContext?.(mapId,page);
  if(ctx?.moveToLocation) ctx.moveToLocation({...target,fail:refresh});
  else refresh();
}

module.exports={manual,recordGesture,locate};
