'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { simulate, rule, STANDARD, FIXED, NO_ITEMS, ITEMS, PRICES, ORDERS } = require('./model.cjs');

const variants = {
  base: NO_ITEMS, fixed: FIXED, distance: { ...FIXED, economy: 'distance' },
  upfront: { ...FIXED, economy: 'upfront' },
  tier1: { ...FIXED, order: 0 }, tier2: { ...FIXED, order: 1 }, tier3: { ...FIXED, order: 2 },
};
for (const kit of ['eagle', 'quiet', 'cloak', 'listen', 'gold', 'quiet+cloak', 'eagle+listen', 'quiet+gold']) {
  variants[kit] = { ...FIXED, kit };
}
const primary = ['base', 'fixed'];
const mapArms = [...primary, 'quiet+cloak', 'eagle+listen'];
const scenarios = {
  standard: [{}, Object.keys(variants)],
  compact: [{ nodes: 5, spacing: 42 }, [...mapArms, 'distance', 'upfront', 'quiet+gold']],
  wide: [{ nodes: 9, spacing: 65 }, mapArms],
  bridges: [{ bridges: true }, primary],
  six: [{ mice: 4 }, primary], twelve: [{ cats: 3, mice: 9 }, primary],
  equal: [{ pace: 'equal' }, primary], fastCats: [{ pace: 'fastCats' }, primary],
  draw: [{ pace: 'draw' }, primary], slowUse: [{ slowUse: 0.30 }, primary],
  slowCats: [{ pace: 'slowCats' }, primary], distracted: [{ attention: 0.55 }, primary],
  lowUse: [{ useChance: 0.35 }, primary], slowScan: [{ scan: 8 }, primary],
  noisyFix: [{ error: 15, drop: 0.22 }, primary],
  target3: [{ target: 3 }, primary], compactTarget3: [{ nodes: 5, spacing: 42, target: 3 }, primary],
};
const confirm = {
  standard: [{}, primary], compact: [{ nodes: 5, spacing: 42 }, mapArms],
  slowCats: [{ pace: 'slowCats' }, primary],
};
variants.twoUpfront = { ...variants['quiet+cloak'], economy: 'upfront' };
variants.twoDistance = { ...variants['quiet+cloak'], economy: 'distance' };
const walletArms = ['base','quiet+cloak','twoUpfront','twoDistance'];
const walletScenes = { standard: [{}, walletArms], compact: [{nodes:5, spacing:42}, walletArms] };
const round = x => Math.round(x * 100000) / 100000;
const mean = (xs, key) => xs.length ? xs.reduce((s, x) => s + x[key], 0) / xs.length : null;
const ratio = (a, b) => b ? round(a / b) : null;
function wilson(w, n) {
  const z = 1.96, p = w / n, den = 1 + z*z/n;
  const mid = (p + z*z/(2*n))/den, radius = z * Math.sqrt(p*(1-p)/n + z*z/(4*n*n))/den;
  return [round(Math.max(0, mid - radius)), round(Math.min(1, mid + radius))];
}
function metrics(m) {
  const slow = m.players.filter(p => p.role === 'mouse' && p.band === 0);
  const fast = m.players.filter(p => p.role === 'mouse' && p.band === 2);
  const cats = m.players.filter(p => p.role === 'cat' && p.band === 0);
  const a = mean(slow, 'caught'), b = mean(fast, 'caught');
  return { catWin: m.win, slowRisk: a, fastRisk: b, riskGap: a === null || b === null ? null : a - b,
    slowTime: mean(slow, 'seconds'), slowCatSuccess: cats.length ? cats.filter(p => p.catches > 0).length / cats.length : null };
}
function paired(data, key) {
  const xs = data.map(pair => pair[0][key] === null || pair[1][key] === null ? null : pair[0][key] - pair[1][key])
    .filter(x => x !== null);
  if (!xs.length) return null;
  const avg = xs.reduce((a,b) => a+b, 0)/xs.length;
  const se = Math.sqrt(xs.reduce((sum,v) => sum+(v-avg)**2, 0)/(xs.length*(xs.length-1)));
  return { n: xs.length, delta: round(avg), ci95: [round(avg-1.96*se), round(avg+1.96*se)] };
}
function emptyGroup() {
  return { n: 0, caught: 0, early: 0, seconds: 0, catches: 0, caughtSomeone: 0, earned: 0, spent: 0, uses: 0 };
}
function emptyKit() { return { equipped: 0, bought: 0, uses: 0, tiers: [0, 0, 0] }; }
function deltaAgainst(matches, baselines) {
  const pairs = matches.map((m,i) => [metrics(m), baselines[i]]);
  return Object.fromEntries(Object.keys(baselines[0]).map(k => [k, paired(pairs,k)]));
}
function aggregate(matches, baselines, economy) {
  const groups = {}, kits = {}, seen = { eagle: 0, cloak: 0, quiet: 0, listen: 0 };
  let wins = 0, captures = 0, duration = 0, firstSum = 0, firstN = 0, protectedMice = 0;
  for (const m of matches) {
    wins += m.win; captures += m.captures; duration += m.end; protectedMice += m.goldContacts;
    if (m.first !== null) { firstSum += m.first; firstN++; }
    for (const k of Object.keys(seen)) seen[k] += m.effects[k];
    for (const p of m.players) {
      const name = p.role + p.band, group = groups[name] ??= emptyGroup();
      group.n++; group.caught += p.caught; group.seconds += p.seconds; group.catches += p.catches;
      group.early += Number(p.caught && p.seconds <= 90); group.caughtSomeone += Number(p.catches > 0);
      group.earned += p.earned; group.spent += p.spent; group.uses += p.uses;
      if (!p.item || economy === 'off') continue;
      const kit = kits[p.item] ??= emptyKit();
      kit.equipped++; kit.bought += Number(p.uses > 0); kit.uses += p.uses;
      for (const tier of p.tiers) kit.tiers[tier-1]++;
    }
  }
  const cohorts = Object.fromEntries(Object.entries(groups).map(([k,g]) => [k, { n: g.n,
    risk: ratio(g.caught,g.n), earlyRisk: ratio(g.early,g.n), time: ratio(g.seconds,g.n),
    catches: ratio(g.catches,g.n), caughtSomeone: ratio(g.caughtSomeone,g.n),
    income: ratio(g.earned,g.n), spend: ratio(g.spent,g.n), uses: ratio(g.uses,g.n) }]));
  for (const [item,k] of Object.entries(kits)) {
    k.useRate = ratio(k.bought,k.equipped);
    k.changedTeamTargetSeconds = seen[item] ?? null;
    k.changedTeamTargetSecondsPerCast = item === 'gold' ? null : ratio(seen[item],k.uses);
  }
  const delta = deltaAgainst(matches, baselines);
  return { n: matches.length, wins, catWin: ratio(wins,matches.length), ci95: wilson(wins,matches.length),
    meanCaptures: ratio(captures,matches.length), meanDuration: ratio(duration,matches.length),
    roundsWithCapture: firstN, meanFirstIfCaptured: ratio(firstSum,firstN), cohorts, kits, protectedMice, delta };
}
function runBatch(suite, n, firstSeed, additionalControl) {
  const output = {};
  for (const [name,[scene,arms]] of Object.entries(suite)) {
    const results = {}; let baselineMetrics, controlMetrics;
    for (const arm of arms) {
      const config = variants[arm], games = [];
      for (let i = 0; i < n; i++) games.push(simulate(firstSeed + i, scene, config));
      if (arm === 'base') baselineMetrics = games.map(metrics);
      results[arm] = aggregate(games, baselineMetrics, config.economy);
      if (arm === additionalControl) controlMetrics = games.map(metrics);
      if (controlMetrics) results[arm].vsFixedWallet = deltaAgainst(games,controlMetrics);
    }
    output[name] = { scenario: { ...STANDARD, ...scene }, results };
    const candidate = results.fixed ?? results.twoUpfront;
    console.log(name, arms.length + ' arms', n + ' seeds', 'cat win', results.base.catWin, '->', candidate.catWin);
  }
  return output;
}
function main() {
  const args = process.argv.slice(2);
  function opt(name, fallback) {
    return args.includes(name) ? args[args.indexOf(name)+1] : fallback;
  }
  const runs = Number(opt('--n', 2000)), extra = Number(opt('--confirm', 800));
  if (![runs,extra].every(n => Number.isSafeInteger(n) && n >= 2 && n <= 20000)) throw Error('2..20000 seeds per arm');
  if ((args.includes('--n') || args.includes('--confirm')) && !args.includes('--out')) throw Error('Use --out for a custom sample size');
  const baseline = { version: rule.version, hidingSeconds: rule.hidingMs/1000, chaseSeconds: rule.chasingMs/1000,
    vision: rule.vision, cluePeriodSeconds: rule.intelMs/1000, tokenSeconds: rule.tokenMs/1000 };
  const seeds = { main: 30112026, confirmation: 90112026, wallet: 51113026, walletConfirmation: 71113026 };
  const result = { model: 'items-study-1', baseline, items: ITEMS, prices: PRICES.slice(1), orders: ORDERS,
    seeds, runsPerArm: runs, confirmationRunsPerArm: extra,
    study: runBatch(scenarios, runs, seeds.main), confirmation: runBatch(confirm, extra, seeds.confirmation),
    wallet: runBatch(walletScenes, runs, seeds.wallet, 'quiet+cloak'),
    walletConfirmation: runBatch(walletScenes, extra, seeds.walletConfirmation, 'quiet+cloak') };
  result.simulatedMatches = [result.study,result.confirmation,result.wallet,result.walletConfirmation].flatMap(Object.values)
    .flatMap(s => Object.values(s.results)).reduce((n, r) => n + r.n, 0);
  const out = path.resolve(opt('--out', path.join(__dirname, 'results.json')));
  fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  console.log('Simulated matches', result.simulatedMatches, 'Output', out);
}
if (require.main === module) main();
module.exports = { metrics, paired, wilson, aggregate, variants, scenarios, confirm };
