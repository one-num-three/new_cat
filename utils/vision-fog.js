// All positions are GCJ-02. The server has already removed unauthorized players.
const RAD = Math.PI / 180;
const METRES = 6371000 * RAD;
const STEPS = 64;
const pixels = require('./fog-pixels');
const valid = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) < 85 && Math.abs(p.lng) <= 180;

function coverage(snapshot, viewerId) {
  const m = snapshot?.match, rules = m?.vision;
  if (!rules || m.myStatus !== 'active' || !['cat', 'mouse'].includes(m.myRole) || !['HIDING', 'CHASING'].includes(m.phase)) return null;
  const radiusM = m.myRole === 'cat' ? rules.catM : rules.mouseM;
  if (!Number.isFinite(radiusM) || radiusM <= 0 || radiusM > 5000) return null;
  const centers = [];
  if (m.myRole === 'cat' && m.phase === 'HIDING') return {radiusM, centers};
  const eligible = new Set([viewerId]);
  const share = m.myRole === 'cat'
    ? (rules.catTeamShare !== undefined ? !!rules.catTeamShare : !!rules.teamShare)
    : (rules.mouseTeamShare !== undefined ? !!rules.mouseTeamShare : !!rules.teamShare);
  if (share) {
    for (const p of snapshot.roster || []) if (p.role === m.myRole && p.status === 'active') eligible.add(p.id);
  }
  const seen = new Set();
  for (const p of snapshot.visiblePositions || []) {
    if (!p.id || !eligible.has(p.id) || p.relation === 'enemy' || !valid(p)) continue;
    const key = p.lat + ',' + (p.lng === 180 ? -180 : p.lng);
    if (!seen.has(key)) centers.push({lat:p.lat, lng:p.lng});
    seen.add(key);
  }
  return {radiusM, centers};
}

function circle(center, radius) {
  const lat = center.lat * RAD, delta = radius / 6371000;
  return Array.from({length:STEPS}, (_, i) => {
    const bearing = 2 * Math.PI * i / STEPS;
    const phi = Math.asin(Math.sin(lat)*Math.cos(delta) + Math.cos(lat)*Math.sin(delta)*Math.cos(bearing));
    const lambda = Math.atan2(Math.sin(bearing)*Math.sin(delta)*Math.cos(lat), Math.cos(delta)-Math.sin(lat)*Math.sin(phi));
    return {lat:phi/RAD, lng:(center.lng + lambda/RAD + 540)%360 - 180};
  });
}

// Keep the half-plane where side(point) is nonnegative. Handles either winding.
function clip(poly, side) {
  const out = [];
  for (let i=0; i<poly.length; i++) {
    const a = poly[i], b = poly[(i+1)%poly.length], da = side(a), db = side(b);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const t = da/(da-db);
      out.push([a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1])]);
    }
  }
  return out;
}
const area = poly => poly.reduce((sum, a, i) => {
  const b = poly[(i+1)%poly.length];
  return sum + a[0]*b[1]-b[0]*a[1];
}, 0);
function intersection(poly, boundary) {
  const winding = Math.sign(area(boundary));
  if (!winding) return [];
  for (let i=0; i<boundary.length && poly.length; i++) {
    const a=boundary[i], b=boundary[(i+1)%boundary.length];
    poly=clip(poly,p=>winding*((b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0])));
  }
  return poly;
}

// One filled path (nonzero winding) punches out the union, including overlaps.
function artMask(polygons, width, height, appearance) {
  const paths = polygons.filter(p=>p.length>=3).map(poly=>{
    const points = area(poly)<0 ? poly.slice().reverse() : poly;
    return 'M'+points.map(p=>p.map(v=>Math.round(v*10000)/10).join(' ')).join('L')+'Z';
  }).join('');
  const longest=Math.max(width||1,height||1);
  const columns=Math.max(1,Math.round(96*(width||1)/longest)), rows=Math.max(1,Math.round(96*(height||1)/longest));
  const bounds={left:0,top:0,right:columns,bottom:rows};
  const lit=pixels.clearRows(polygons.map(r=>r.map(([u,v])=>[u*columns,v*rows])),bounds);
  const deep=pixels.shadowRects(lit,bounds).map(([l,t,r,b])=>'M'+l+' '+t+'H'+r+'V'+b+'H'+l+'Z').join('');
  const colors=pixels.palette(appearance);
  const paint=tone=>'fill="'+colors[tone].slice(0,7)+'" fill-opacity="'+(parseInt(colors[tone].slice(7),16)/255).toFixed(3)+'"';
  const marks=pixels.motifs.map(({tone,x,y,shape})=>'<path '+paint(tone)+' transform="translate('+x+' '+y+')" d="M'+shape.map(p=>p.join(' ')).join('L')+'Z"/>').join('');
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" preserveAspectRatio="none"><defs>'+
    '<mask id="v" maskUnits="userSpaceOnUse" x="0" y="0" width="1000" height="1000"><rect width="1000" height="1000" fill="white"/><path fill="black" d="'+paths+'"/></mask>'+
    '<pattern id="grain" patternUnits="userSpaceOnUse" width="8" height="8">'+marks+'</pattern></defs>'+
    '<rect width="1000" height="1000" '+paint('veil')+' mask="url(#v)"/>'+
    '<g transform="scale('+(1000/columns)+' '+(1000/rows)+')"><path d="'+deep+'" '+paint('deep')+'/><path d="'+deep+'" fill="url(#grain)"/></g></svg>';
  return 'data:image/svg+xml,'+encodeURIComponent(svg);
}

const rect = (w,s,e,n) => [[w,s],[e,s],[e,n],[w,n]];
function nativePolygon(vertices,fillColor) {
  return {points:vertices.map(([longitude,latitude])=>({latitude,longitude})), strokeWidth:0, strokeColor:'#00000000', fillColor, level:'abovebuildings', zIndex:0};
}

// Split a convex cell into triangles around its observer. On each outer edge,
// only the intervals outside the disc need paint. The inner edge follows an arc.
function shadeCell(cell, center, radius) {
  const pieces=[];
  for (let i=0;i<cell.length;i++) {
    const a=cell[i], b=cell[(i+1)%cell.length], dx=b[0]-a[0], dy=b[1]-a[1];
    const x=a[0]-center[0], y=a[1]-center[1], length2=dx*dx+dy*dy;
    if(length2<1e-8) continue;
    const dot=x*dx+y*dy, det=dot*dot-length2*(x*x+y*y-radius*radius);
    const cuts=[0,1];
    if(det>0) for(const t of [(-dot-Math.sqrt(det))/length2,(-dot+Math.sqrt(det))/length2]) if(t>0 && t<1) cuts.push(t);
    cuts.sort((l,r)=>l-r);
    const at=t=>[x+dx*t,y+dy*t];
    for(let j=1;j<cuts.length;j++){
      const mid=at((cuts[j-1]+cuts[j])/2);
      if(Math.hypot(...mid)<=radius) continue;
      const first=at(cuts[j-1]), last=at(cuts[j]);
      const endAngle=Math.atan2(last[1],last[0]);
      const sweep=Math.atan2(first[0]*last[1]-first[1]*last[0],first[0]*last[0]+first[1]*last[1]);
      if(Math.abs(sweep)<1e-10) continue;
      const steps=Math.ceil(Math.abs(sweep)*STEPS/(2*Math.PI));
      const part=[first,last];
      for(let k=0;k<=steps;k++){
        const angle=endAngle-sweep*k/steps;
        part.push([radius*Math.cos(angle),radius*Math.sin(angle)]);
      }
      pieces.push(part.map(p=>[center[0]+p[0],center[1]+p[1]]));
    }
  }
  return pieces;
}

// Cover the observed viewport plus a generous pan margin. Snap the frame to map
// tiles so repeated location samples and small gestures reuse the same geometry.
// At country/world zoom split into short Mercator spans the SDK can render.
function nativeFrame(view) {
  if (!Number.isFinite(view?.latitude) || !Number.isFinite(view.longitude)) return [];
  const zoom=Math.max(3,Math.min(20,Math.floor(view.mapScale||17))), count=2**zoom;
  const width=view.viewportWidth||390,height=view.viewportHeight||844;
  const group=2**Math.ceil(Math.log2(Math.max(512,width,height)/256));
  const column=Math.round((view.longitude+180)/360*count/group)*group;
  const row=Math.round(worldY(view.latitude)*count/group)*group;
  const mx=group+Math.ceil(width/512)+1,my=group+Math.ceil(height/512)+1;
  const left=2*mx>=count?0:column-mx,right=2*mx>=count?count:column+mx;
  const top=Math.max(0,row-my),bottom=Math.min(count,row+my),step=count/8;
  const latitude=y=>Math.atan(Math.sinh(Math.PI*(1-2*y/count)))/RAD;
  const frames=[];
  for(let x=left;x<right;){
    const nextX=Math.min(right,(Math.floor(x/step)+1)*step);
    const wrap=Math.floor(x/count)*count;
    for(let y=top;y<bottom;){
      const nextY=Math.min(bottom,(Math.floor(y/step)+1)*step);
      frames.push([(x-wrap)/count*360-180,latitude(nextY),(nextX-wrap)/count*360-180,latitude(y)]);
      y=nextY;
    }
    x=nextX;
  }
  return frames;
}

function nativeFog(vision, appearance, frames) {
  if (!vision || !frames?.length) return [];
  const tint=pixels.palette(appearance).native;
  const {centers,radiusM}=vision, tiles=[];
  for(const [w,s,e,n] of frames){
    const mid=(w+e)/2;
    const observers=[];
    for(const c of centers){
      const lng=mid+((c.lng-mid+540)%360)-180;
      const latPad=radiusM/METRES, lngPad=latPad/Math.cos(Math.min(89,Math.abs(c.lat)+latPad)*RAD);
      if(c.lat+latPad>=s && c.lat-latPad<=n && lng+lngPad>=w && lng-lngPad<=e)
        observers.push({lat:c.lat,lng});
    }
    if(!observers.length){tiles.push(nativePolygon(rect(w,s,e,n),tint));continue;}
    const origin=observers[0], east=METRES*Math.cos(origin.lat*RAD);
    const xy=observers.map(p=>[(p.lng-origin.lng)*east,(p.lat-origin.lat)*METRES]);
    const left=(w-origin.lng)*east,right=(e-origin.lng)*east;
    const low=(s-origin.lat)*METRES,high=(n-origin.lat)*METRES;
    const window=rect(left,low,right,high);
    // shadeCell requires each observer in its own cell even when the circle
    // reaches the viewport from just outside it. Clip back to the SDK frame.
    const xs=xy.map(p=>p[0]),ys=xy.map(p=>p[1]);
    const box=rect(Math.min(left,...xs),Math.min(low,...ys),Math.max(right,...xs),Math.max(high,...ys));
    for(const center of xy){
      let cell=box;
      for(const other of xy){
        if(other===center)continue;
        const dx=other[0]-center[0],dy=other[1]-center[1];
        const mx=(other[0]+center[0])/2,my=(other[1]+center[1])/2;
        cell=clip(cell,p=>(mx-p[0])*dx+(my-p[1])*dy);
      }
      for(const piece of shadeCell(cell,center,radiusM)){
        const part=intersection(piece,window);
        if(part.length<3||Math.abs(area(part))<.000001)continue;
        const geo=part.map(([x,y])=>[Math.max(w,Math.min(e,origin.lng+x/east)),Math.max(s,Math.min(n,origin.lat+y/METRES))]);
        tiles.push(nativePolygon(geo,tint));
      }
    }
  }
  return tiles;
}

// The native SDK draws geographic polygons. A world-aligned, padded slippy-map
// grid keeps the decoration attached through gestures without repainting per finger move.
const worldY=lat => (1-Math.asinh(Math.tan(Math.max(-85,Math.min(85,lat))*RAD))/Math.PI)/2;
function nativeWindow(view) {
  const {latitude,longitude,mapScale,viewportWidth,viewportHeight}=view;
  if(!Number.isFinite(latitude)||!Number.isFinite(longitude))return null;
  const zoom=Math.max(3,Math.min(20,Math.round(mapScale||17))), count=2**(zoom+5);
  const x=(longitude+180)/360*count,y=worldY(latitude)*count;
  const extent=(length,defaultSize)=>Math.min(180,Math.max(12,(length||defaultSize)/16))+8;
  const cx=16*Math.round(x/16),cy=16*Math.round(y/16);
  const halfW=16*Math.ceil((extent(viewportWidth,390)+8)/16),halfH=16*Math.ceil((extent(viewportHeight,844)+8)/16);
  return {count,left:cx-halfW,right:cx+halfW,top:Math.max(0,cy-halfH),bottom:Math.min(count,cy+halfH)};
}

function nativePixels(vision,window,appearance) {
  if(!vision||!window)return [];
  const colors=pixels.palette(appearance);
  const {count,left,right}=window, centerX=(left+right)/2;
  const rings=vision.centers.map(c=>{
    let anchor=(c.lng+180)/360*count;
    anchor+=count*Math.round((centerX-anchor)/count);
    return circle(c,vision.radiusM).map(p=>[anchor+(((p.lng-c.lng+540)%360)-180)/360*count,worldY(p.lat)*count]);
  });
  const rows=pixels.clearRows(rings,window);
  const tiles=[];
  const push=(poly,tone)=>{
    const xs=poly.map(p=>p[0]),start=Math.floor(Math.min(...xs)/count),end=Math.ceil(Math.max(...xs)/count);
    for(let wrap=start;wrap<end;wrap++){
      const seg=start+1===end?poly:clip(clip(poly,p=>p[0]-wrap*count),p=>(wrap+1)*count-p[0]);
      if(seg.length<3)continue;
      const geo=seg.map(([x,y])=>[(x/count-wrap)*360-180,Math.atan(Math.sinh(Math.PI*(1-2*y/count)))/RAD]);
      tiles.push(nativePolygon(geo,colors[tone]));
    }
  };
  // At low zoom only the native veil is useful beyond the active field.
  // Split broad rectangles so no native SDK wraps a long edge the wrong way.
  for(const [l,t,r,b] of pixels.shadowRects(rows,window)){
    for(let x=l;x<r;){const end=Math.min(r,x+count/4);push(rect(x,t,end,b),'deep');x=end;}
  }
  for(const {x,y,motif} of pixels.speckles(rows,window)) push(motif.shape.map(([u,v])=>[x+u,y+v]),motif.tone);
  return tiles;
}

module.exports={coverage,circle,intersection,artMask,nativeFog,nativeFrame,nativeWindow,nativePixels};
