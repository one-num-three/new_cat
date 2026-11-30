// Grid coordinates belong to the map, so a stationary landmark keeps its texture
// when the camera moves. Any cell touched by a sight polygon stays free of grain.
const colors = {
  veil: '#24344838', deep: '#29324b38', ink: '#192d4840', glint: '#c0cddd43'
};

function clearRows(rings, bounds) {
  const rows = new Map();
  for (const ring of rings) {
    if (ring.length < 3) continue;
    const ys = ring.map(p => p[1]);
    const top = Math.max(bounds.top, Math.floor(Math.min(...ys)));
    const bottom = Math.min(bounds.bottom, Math.ceil(Math.max(...ys)));
    for (let y = top; y < bottom; y++) {
      let left = Infinity, right = -Infinity;
      for (let i = 0; i < ring.length; i++) {
        const [x1,y1] = ring[i], [x2,y2] = ring[(i+1)%ring.length];
        if (Math.max(y1,y2) < y || Math.min(y1,y2) > y+1) continue;
        const dy = y2-y1;
        const xAt = line => dy ? x1+(x2-x1)*Math.min(1,Math.max(0,(line-y1)/dy)) : x1;
        const a = xAt(y), b = dy ? xAt(y+1) : x2;
        left = Math.min(left,a,b);
        right = Math.max(right,a,b);
      }
      left = Math.max(bounds.left, Math.floor(left));
      right = Math.min(bounds.right, Math.ceil(right));
      if (left >= right) continue;
      if (!rows.has(y)) rows.set(y, []);
      rows.get(y).push([left,right]);
    }
  }
  for (const [y, ranges] of rows) {
    const merged = [];
    for (const range of ranges.sort((a,b) => a[0]-b[0])) {
      const last = merged[merged.length-1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1],range[1]);
      else merged.push(range);
    }
    rows.set(y, merged);
  }
  return rows;
}

// Coalesce adjacent runs before handing polygons across the native map bridge.
function shadowRects(rows, bounds) {
  const result = [];
  let previous = new Map();
  for (let y = bounds.top; y < bounds.bottom; y++) {
    let x = bounds.left;
    const next = new Map();
    const add = right => {
      if (right <= x) return;
      const key = x+','+right, continuing = previous.get(key);
      const rect = continuing || [x,y,right,y];
      if (!continuing) result.push(rect);
      rect[3] = y+1;
      next.set(key, rect);
    };
    for (const [left,right] of rows.get(y) || []) { add(left); x=right; }
    add(bounds.right);
    previous=next;
  }
  return result;
}

// Each motif fits inside one cell. Small pairs of offset pixels leave labels legible.
const motifs = [
  {tone:'ink', x:1, y:2, shape:[[0,0],[.36,0],[.36,.18],[.62,.18],[.62,.4],[.20,.4],[.20,.22],[0,.22]]},
  {tone:'glint', x:5, y:6, shape:[[0,.16],[.27,.16],[.27,0],[.52,0],[.52,.25],[.27,.25],[.27,.36],[0,.36]]}
];
function speckles(rows, bounds) {
  let stride=8;
  while (2 * (Math.ceil((bounds.right-bounds.left)/stride)+1) *
             (Math.ceil((bounds.bottom-bounds.top)/stride)+1) > 160) stride*=2;
  const result=[];
  for(const motif of motifs) {
    const start=(v,phase) => Math.ceil((v-phase)/stride)*stride+phase;
    for(let y=start(bounds.top,motif.y); y<bounds.bottom; y+=stride) {
      const clear=rows.get(y)||[];
      for(let x=start(bounds.left,motif.x); x<bounds.right; x+=stride) {
        if(!clear.some(([left,right])=>x>=left && x<right)) result.push({x,y,motif});
      }
    }
  }
  return result;
}

function rgba(hex) {
  const bytes=hex.slice(1).match(/../g).map(n=>parseInt(n,16));
  return 'rgba('+bytes.slice(0,3).join(',')+','+bytes[3]/255+')';
}
module.exports={colors,clearRows,shadowRects,motifs,speckles,rgba};
