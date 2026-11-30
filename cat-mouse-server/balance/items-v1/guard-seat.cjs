'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { simulate, guardIndex, NO_ITEMS, FIXED } = require('./model.cjs');
const { metrics, paired, aggregate } = require('./study.cjs');
const twoKits = { ...FIXED, kit: 'quiet+cloak' };
function seatMetrics(game, id) {
  const p = game.players[id];
  const others = game.players.filter(q => q.role === 'mouse' && q.band === 0 && q.id !== id);
  return { holderTime: p.seconds, holderRisk: p.caught,
    otherSlowTime: others.reduce((n,q) => n + q.seconds,0) / others.length };
}
function run(scene, n, firstSeed) {
  const games = fn => Array.from({length:n},(_,i)=>simulate(firstSeed+i,scene,fn));
  const base = games(NO_ITEMS), two = games(twoKits), ref = two.map(metrics);
  const output = { base: aggregate(base,base.map(metrics),'off'), two: aggregate(two,base.map(metrics),'fixed') };
  for (const mode of ['random','slow','fast']) {
    const one = games({ ...twoKits, guard: mode });
    const pairs = one.map((g,i) => {
      const id = guardIndex(two[i].players,firstSeed+i,mode);
      if (g.players.filter(p=>p.item==='gold').length !== 1 || g.players[id].item!=='gold') throw Error('Seat mismatch');
      return [seatMetrics(g,id),seatMetrics(two[i],id)];
    });
    const seatDelta = Object.fromEntries(Object.keys(pairs[0][0]).map(k=>[k,paired(pairs,k)]));
    output[mode] = { ...aggregate(one,ref,'fixed'), seatDelta };
  }
  return output;
}
if (require.main === module) {
  const spec = { main: [2000, 41113026], confirmation: [800, 81113026] };
  const output = { comparison: 'one gold seat vs quiet + cloak at the same seed and same mouse ID', spec };
  let total = 0;
  for (const [phase,[n,seed]] of Object.entries(spec)) {
    output[phase] = {};
    for (const [key,scene] of Object.entries({ compact:{nodes:5,spacing:42}, standard:{} })) {
      const arms = run(scene,n,seed);
      output[phase][key] = arms; total += n * Object.keys(arms).length;
      console.log(phase,key,'two/slow-gold cat win',arms.two.catWin,arms.slow.catWin,'holder seconds',arms.slow.seatDelta.holderTime.delta);
    }
  }
  output.simulatedMatches = total;
  fs.writeFileSync(path.join(__dirname,'guard-results.json'),JSON.stringify(output,null,2)+'\n');
}
module.exports = { seatMetrics };
