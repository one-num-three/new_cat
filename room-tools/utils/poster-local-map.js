const areas = require('./street-map-areas');
const {segments} = require('./track-export');

function usableSegments(points) {
  // An unusable fix splits the route. Removing it first would join across a gap.
  return segments((points || []).map(p => p && Number.isFinite(p.accuracy) &&
    p.accuracy >= 0 && p.accuracy <= 50 ? p : null));
}

const wrap = degrees => ((degrees + 540) % 360) - 180;

function layerFor(points) {
  const fixes = usableSegments(points).flat();
  if (!fixes.length) throw Error('本场没有有效 GPS 定位，无法生成个人轨迹海报');
  const origin = fixes[0].lng;
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const p of fixes) {
    const lng = wrap(p.lng - origin);
    west = Math.min(west,lng); east = Math.max(east,lng);
    south = Math.min(south,p.lat); north = Math.max(north,p.lat);
  }
  const center = {lat:(south+north)/2, lng:wrap(origin+(west+east)/2)};
  const lonMeters = 111320 * Math.cos(center.lat*Math.PI/180);
  const span = Math.max(140, (east-west)*lonMeters*1.4, (north-south)*111320*1.4);
  const field = Object.keys(areas).find(id => {
    const [w,s,e,n] = areas[id];
    return fixes.every(p => p.lng>=w && p.lng<=e && p.lat>=s && p.lat<=n);
  });
  return {kind:field?'streets':'trace', center, span, lonMeters,
    ...(field?{field,bounds:areas[field],path:'/room-tools/assets/poster-streets/'+field+'.png'}:{})};
}

function project(p, layer) {
  return {u:.5+wrap(p.lng-layer.center.lng)*layer.lonMeters/layer.span,
    v:.5-(p.lat-layer.center.lat)*111320/layer.span};
}

function paint(ctx, map, rect, layer) {
  ctx.save();
  ctx.beginPath(); ctx.rect(rect.x,rect.y,rect.width,rect.height); ctx.clip();
  ctx.fillStyle = '#f4f1e4'; ctx.fillRect(rect.x,rect.y,rect.width,rect.height);
  if (layer.kind === 'streets') {
    const [west,south,east,north] = layer.bounds;
    const a = project({lng:west,lat:north},layer), b = project({lng:east,lat:south},layer);
    ctx.drawImage(map,rect.x+a.u*rect.width,rect.y+a.v*rect.height,(b.u-a.u)*rect.width,(b.v-a.v)*rect.height);
  } else {
    ctx.strokeStyle = '#dfdfca'; ctx.lineWidth = 2; ctx.beginPath();
    for (let i=1;i<8;i++) {
      const x=rect.x+rect.width*i/8, y=rect.y+rect.height*i/8;
      ctx.moveTo(x,rect.y);ctx.lineTo(x,rect.y+rect.height);
      ctx.moveTo(rect.x,y);ctx.lineTo(rect.x+rect.width,y);
    }
    ctx.stroke();
  }
  ctx.restore();
}

module.exports = {usableSegments,layerFor,project,paint};
