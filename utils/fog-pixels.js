// Grid coordinates belong to the map, so a stationary landmark keeps its texture
// when the camera moves. Any cell touched by a sight polygon stays free of grain.
// Native maps use a single smooth fill to keep updates over the map bridge small.
// Art and model layers build comparable opacity with a veil and a map-anchored grain.
const palettes = {
  day:   {native:'#20334b77', veil:'#23384d57', deep:'#19273d31', ink:'#14243d46', glint:'#cedce452'},
  dusk:  {native:'#272d497f', veil:'#2e304e67', deep:'#1a254334', ink:'#171f3c4a', glint:'#d5cae34a'},
  night: {native:'#121f3b9a', veil:'#1322407f', deep:'#0d193333', ink:'#09122860', glint:'#afc9ee42'}
};
const palette = mode => mode==='dusk'||mode==='night' ? palettes[mode] : palettes.day;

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
module.exports={colors:palettes.day,palette,clearRows,shadowRects,motifs,speckles,rgba};
