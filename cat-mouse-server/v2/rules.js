const RULES = Object.freeze({ version: 'pilot-0.2', hidingMs: 30000, chasingMs: 360000, intelMs: 30000, tokenMs: 45000, pauseBudgetMs: 600000 });
const RANGE_RULE_VERSION = 'pilot-0.4';
const MAX_ACCURACY_M = 150;
const acceptsAccuracy = value => Number.isFinite(value) && value >= 0 && value <= MAX_ACCURACY_M;
const RANGE_VISION = Object.freeze({ version:'range-v1', catM:300, mouseM:200, clueBufferM:200, clueRadiusM:80 });
const TEAM_VISION_RULE_VERSION = 'pilot-0.5';
const TEAM_RANGE_VISION = Object.freeze({ ...RANGE_VISION, version:'range-team-v1', teamShare:true });
const visionFor = version => version === TEAM_VISION_RULE_VERSION ? TEAM_RANGE_VISION : version === RANGE_RULE_VERSION ? RANGE_VISION : null;
const nextRoundRules = rules => {
  const vision = { ...TEAM_RANGE_VISION, ...(rules.customVision || {}) };
  const catShare = vision.catTeamShare ?? !!vision.teamShare;
  const mouseShare = vision.mouseTeamShare ?? !!vision.teamShare;
  vision.teamShare = !!(catShare || mouseShare);
  return {
    ...rules,
    version: TEAM_VISION_RULE_VERSION,
    hidingMs: Number.isInteger(rules.customHidingMs) ? rules.customHidingMs : 60000,
    vision
  };
};
const catsFor = n => n <= 8 ? 2 : 3;
const targetFor = mice => Math.ceil(mice * .6);
function preset(n, localTest = false, teams) {
  if (teams !== undefined) {
    if (!Number.isInteger(n) || n < 2 || n > 60) throw new Error('INVALID_PRESET');
    const { cats, mice, target: customTarget } = teams;
    if (!Number.isInteger(cats) || !Number.isInteger(mice) || cats < 1 || mice < 1 || cats + mice !== n) throw new Error('INVALID_TEAMS');
    if (customTarget !== undefined && (!Number.isInteger(customTarget) || customTarget < 1 || customTarget > mice)) throw new Error('INVALID_TARGET');
    const target = customTarget !== undefined ? customTarget : targetFor(mice);
    return { ...RULES, version:'pilot-0.3', total:n, cats, mice, target };
  }
  if (!Number.isInteger(n) || !(n >= 6 && n <= 12 || localTest && n === 2)) throw new Error('INVALID_PRESET');
  return { total: n, cats: n === 2 ? 1 : catsFor(n), mice: n - (n === 2 ? 1 : catsFor(n)), ...RULES };
}
function distance(a, b) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
module.exports = { RULES, MAX_ACCURACY_M, acceptsAccuracy, RANGE_RULE_VERSION, RANGE_VISION, TEAM_VISION_RULE_VERSION, TEAM_RANGE_VISION, visionFor, nextRoundRules, preset, targetFor, distance };
