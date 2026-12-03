'use strict';

const { hash, isUuid } = require('../store');
const { targetFor } = require('../rules');

const ended = m => m && ['FINISHED', 'CANCELLED'].includes(m.phase);
const points = m => m?.capturePoints ?? 1;
const score = m => ({ cat: m?.score?.cat ?? m?.captured ?? 0, mouse: m?.score?.mouse ?? 0 });
const rule = m => ({ revision: m.ruleRevision || 1, target: m.target, capturePoints: points(m) });
const fail = code => { throw Error(code); };

function deskRole(room, actor) {
  if (!room.state.members.some(p => p.id === actor))
    return room.state.officials?.some(p => p.id === actor && p.approved) ? 'referee' : null;
  if (room.owner_id === actor) return 'host';
  return room.state.referees?.includes(actor) ? 'referee' : null;
}

function requireRole(room, actor, hostOnly = false) {
  const role = deskRole(room, actor);
  if (!role || (hostOnly && role !== 'host')) fail('FORBIDDEN');
  return role;
}

function fields(input, keys) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== keys.length || keys.some(k => !Object.hasOwn(input, k))) fail('INVALID_COMMAND');
}

function comment(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120 ||
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value)) fail('INVALID_REASON');
  return value.trim();
}

// The display contract is an allowlist shared with the read-only part of the desk.
// Never build a projector response by spreading a room or a player's snapshot.
function board(state, now) {
  const m = state.match;
  const players=state.members.filter(p=>state.hostMode!=='referee'||p.id!==state.refereeId);
  const remainingMs = !m || ended(m) ? 0 : m.phase === 'PAUSED' ? m.remainingMs : m.endsAt - now;
  return {
    serverTime: now, phase: m?.phase || 'LOBBY', remainingMs: Math.max(0, remainingMs),
    joined: players.length, ready: players.filter(p => p.ready).length, capacity: state.rules.total,
    captured: m?.captured || 0, target: m?.target ?? state.rules.target ?? targetFor(state.rules.mice),
    score: score(m), capturePoints: points(m), revision: m?.ruleRevision || 1, outcome: m?.outcome || null
  };
}

// Legacy rounds used one point for every accepted capture. This fallback also
// lets an already running round adopt scoring on its first adjustment.
function awardCapture(m) {
  const total = score(m);
  m.score = { ...total, cat: total.cat + points(m) };
  return points(m);
}

async function ensurePlayerScores(db,m) {
  if (m.playerScores) return;
  const {rows}=await db.query("SELECT kind,payload FROM events WHERE match_id=$1 AND kind IN ('CAPTURE','RULING')",[m.id]);
  const scores={};
  for (const {kind,payload} of rows) {
    const id=kind==='CAPTURE'?payload.catId:payload.playerId;
    if(id&&(kind==='CAPTURE'||Number.isInteger(payload.delta)))scores[id]=(scores[id]||0)+(kind==='CAPTURE'?(payload.points??1):payload.delta);
  }
  m.playerScores=scores;
}

async function adjudicate(service, id, actor, kind, input, platform = false) {
  return service.mutate(id, actor, async (room, db) => {
    const role = platform && service.isWorkspaceOperator(actor) ? 'operator' : requireRole(room, actor, kind === 'RULE_CHANGE');
    const changing = kind === 'RULE_CHANGE';
    const personal = !changing && input && Object.hasOwn(input,'playerId');
    fields(input, ['matchId','commandId','expectedSeq','reason', ...(changing ? ['target','capturePoints'] : ['team','delta']),...(personal?['playerId']:[])]);
    if (!isUuid(input.commandId) || !isUuid(input.matchId) || !Number.isSafeInteger(input.expectedSeq)) fail('INVALID_COMMAND');
    const reason = comment(input.reason);
    const m = room.state.match;
    if (m?.id !== input.matchId) fail('MATCH_CHANGED');
    const scope = 'desk-decision:' + m.id;
    const digest = hash(JSON.stringify([kind, input.expectedSeq, reason, ...(changing ? [input.target,input.capturePoints] : [input.team,input.delta]),...(personal?[input.playerId]:[])]));
    const prior = await service.receipt(db, scope, actor, input.commandId, digest);
    if (prior) return prior;
    if (ended(m)) fail('MATCH_FINISHED');
    if (m.eventSeq !== input.expectedSeq) fail('VERSION_CONFLICT');
    let visible;
    if (changing) {
      const mice = m.participants.filter(p => p.role === 'mouse' && p.status !== 'left').length;
      if (!Number.isInteger(input.target) || input.target <= m.captured || input.target > mice) fail('INVALID_TARGET');
      if (![1, 2, 3].includes(input.capturePoints)) fail('INVALID_POINTS');
      const before = rule(m);
      if (before.target === input.target && before.capturePoints === input.capturePoints) fail('RULE_UNCHANGED');
      if (input.target !== m.target) m.targetRatio = input.target / mice;
      m.target = input.target;
      m.capturePoints = input.capturePoints;
      m.ruleRevision = before.revision + 1;
      visible = { before, after: rule(m) };
    } else {
      if (!['cat','mouse'].includes(input.team) || !Number.isInteger(input.delta) || Math.abs(input.delta) > 20) fail('INVALID_POINTS');
      if(personal){
        const participant=m.participants.find(p=>p.id===input.playerId);
        if(!participant || participant.role!==input.team)fail('INVALID_MEMBER');
        await ensurePlayerScores(db,m);
        m.playerScores[input.playerId]=(m.playerScores[input.playerId]||0)+input.delta;
      }
      m.score = score(m);
      m.score[input.team] += input.delta;
      visible = { team: input.team, delta: input.delta };
    }
    // Free-text reasons and the staff identity belong to the private PG ledger.
    const operator = room.state.members.find(p => p.id===actor)?.nickname || room.state.officials?.find(p => p.id===actor)?.name;
    await service.event(db, m, kind, { ...visible, ...(personal?{playerId:input.playerId}:{}), actor, operator:role==='operator'?'赛事运营':operator, role, reason }, visible);
    room.state.version++;
    const result = { seq: m.eventSeq, score: score(m), rule: rule(m) };
    await service.saveReceipt(db, scope, actor, input.commandId, digest, result);
    return result;
  }, undefined, platform?'operator':true);
}

async function setReferee(service, id, actor, input) {
  return service.mutate(id, actor, async (room, db) => {
    requireRole(room, actor, true);
    fields(input, ['playerId','enabled','expectedVersion','commandId']);
    if (!isUuid(input.playerId) || !isUuid(input.commandId) || typeof input.enabled !== 'boolean' ||
        !Number.isSafeInteger(input.expectedVersion)) fail('INVALID_COMMAND');
    const scope = 'referees:' + room.id;
    const digest = hash(JSON.stringify([input.playerId, input.enabled, input.expectedVersion]));
    const prior = await service.receipt(db, scope, actor, input.commandId, digest);
    if (prior) return prior;
    if (room.state.version !== input.expectedVersion) fail('VERSION_CONFLICT');
    const official = room.state.officials?.find(p => p.id === input.playerId);
    if (input.enabled && official && !official.approved && official.requestedAt+900000<=service.now()) fail('INVALID_MEMBER');
    if (input.enabled && room.state.members.some(p => p.id===input.playerId && p.simulationDriver==='server')) fail('INVALID_MEMBER');
    if (room.owner_id === input.playerId || (!official && !room.state.members.some(p => p.id === input.playerId)) ||
        (input.enabled && room.state.match?.participants.some(p => p.id === input.playerId && p.status === 'left') && !ended(room.state.match))) fail('INVALID_MEMBER');
    const ids = new Set(room.state.referees || []);
    if (input.enabled) {
      if (official) official.approved = true;
      else ids.add(input.playerId);
    }
    else {
      ids.delete(input.playerId);
      if (official) room.state.officials = room.state.officials.filter(p => p !== official);
      await db.query('DELETE FROM organizer_access WHERE room_id=$1 AND actor_id=$2', [room.id, input.playerId]);
    }
    room.state.referees = [...ids];
    const result = { version: ++room.state.version };
    await service.saveReceipt(db, scope, actor, input.commandId, digest, result);
    return result;
  });
}

module.exports = { deskRole, requireRole, board, rule, score, points, awardCapture, ensurePlayerScores, adjudicate, setReferee, ended, fields };
