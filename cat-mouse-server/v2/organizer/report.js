'use strict';

const { isUuid } = require('../store');

const ascendingEvents = 'SELECT seq,kind,payload,created_at FROM events WHERE match_id=$1 ORDER BY seq';

function ledgerRow(row, names) {
  const p = row.payload;
  const result = { seq: row.seq, at: Number(row.created_at), kind: row.kind };
  const who = id => names.get(id) || '已离场成员';
  switch (row.kind) {
    case 'START': return { ...result, rule: p.rule || null };
    case 'BROADCAST': return {...result,text:p.text};
    case 'EXTEND': return {...result,minutes:p.minutes};
    case 'BECOME_REFEREE': return {...result,member:who(p.playerId)};
    case 'SOS': case 'SOS_RESOLVED': return {...result,member:who(p.playerId)};
    case 'CAPTURE': return { ...result, cat: who(p.catId), mouse: who(p.mouseId), points: p.points ?? 1, revision: p.revision || 1 };
    case 'RULE_CHANGE':
    case 'RULING': {
      if(row.kind==='RULING' && p.action) return {...result,kind:'ROLE_CHANGE',action:p.action,member:who(p.playerId),team:p.role,status:p.status,...(p.note?{note:p.note}:{}),...(p.actor?{actorId:p.actor,by:who(p.actor)}:{})};
      const staff = { actorId: p.actor, operator: p.operator || who(p.actor), role: p.role, reason: p.reason };
      return row.kind === 'RULE_CHANGE' ? { ...result, ...staff, before:p.before, after:p.after }
        : { ...result, ...staff, team:p.team, delta:p.delta, ...(p.playerId?{playerId:p.playerId,member:who(p.playerId)}:{}) };
    }
    case 'JOIN': return { ...result, member:who(p.playerId), ...(p.simulated?{simulated:true}:{}), team:p.role, beforeTarget:p.previousTarget, target:p.target };
    case 'JOIN_READY': case 'JOIN_EXPIRED': return { ...result, member:who(p.playerId) };
    case 'LEAVE': return { ...result, member:who(p.playerId), ...(p.reason?{reason:p.reason}:{}) };
    case 'PAUSE': case 'RESULT': return { ...result, reason:p.reason, ...(p.outcome ? {outcome:p.outcome} : {}), ...(p.actor?{actorId:p.actor,role:p.role}:{}) };
    default: return result;
  }
}

async function recentLedger(db, match, members) {
  if (!match) return [];
  const rows = (await db.query('SELECT seq,kind,payload,created_at FROM events WHERE match_id=$1 AND seq<=$2 ORDER BY seq DESC LIMIT 24', [match.id, match.eventSeq])).rows;
  const names = new Map(members.map(p => [p.id,p.nickname]));
  return rows.map(row => ledgerRow(row, names));
}

async function history(db, roomId, actor, platform=false) {
  const {rows} = await db.query(`SELECT match_id, result->>'endedAt' AS ended, result->>'outcome' AS outcome
    FROM match_results WHERE room_id=$1 AND (result->>'ownerId'=$2 OR $3::boolean) ORDER BY (result->>'endedAt')::bigint DESC, match_id LIMIT 50`, [roomId, actor,platform]);
  return rows.map(r => ({matchId:r.match_id, endedAt:Number(r.ended), outcome:r.outcome}));
}

async function report(db, roomId, actor, matchId, platform=false) {
  if (!isUuid(matchId)) throw Error('RESULT_NOT_FOUND');
  const result = (await db.query('SELECT result FROM match_results WHERE match_id=$1 AND ($2::uuid IS NULL OR room_id=$2)', [matchId, roomId])).rows[0]?.result;
  if (!result) throw Error('RESULT_NOT_FOUND');
  if (result.ownerId !== actor && !platform) throw Error('FORBIDDEN');
  const {rows} = await db.query(ascendingEvents, [matchId]);
  const people = new Map(result.participants.map(p => [p.id, {playerId:p.id, name:p.nickname, simulated:p.simulated===true, team:p.role, status:p.status, captures:0,points:0}]));
  const names = new Map(result.participants.map(p => [p.id,p.nickname]));
  const score = {cat:0, mouse:0}, adjustments = {cat:0, mouse:0};
  let captured = 0, currentCaptured = 0, capturePoints = 0, lateJoins = 0, pauses = 0, pausedMs = 0, pauseAt = null;
  const timeline = rows.map(row => {
    const p = row.payload, time = Number(row.created_at);
    if (row.kind === 'CAPTURE') {
      captured++;currentCaptured++;
      capturePoints += p.points ?? 1;
      score.cat += p.points ?? 1;
      const cat = people.get(p.catId);
      if (cat) {cat.captures++;cat.points+=p.points??1;}
    } else if(((row.kind==='RULING' && p.action) || row.kind==='BECOME_REFEREE') && Number.isInteger(p.captured)){
      currentCaptured=p.captured;
    } else if (row.kind === 'RULING' && ['cat','mouse'].includes(p.team) && Number.isInteger(p.delta)) {
      score[p.team] += p.delta;
      adjustments[p.team] += p.delta;
      const player=people.get(p.playerId);if(player)player.points+=p.delta;
    } else if (row.kind === 'JOIN') lateJoins++;
    else if (row.kind === 'PAUSE' && pauseAt === null) {
      // Recovery freezes the match at its last persisted tick, including downtime.
      pauseAt = p.reason === 'server_restart' && Number.isFinite(p.interruptedAt)
        ? Math.min(time,Math.max(result.startedAt ?? 0,p.interruptedAt)) : time;
      pauses++;
    }
    else if ((row.kind === 'RESUME' || row.kind === 'RESULT') && pauseAt !== null) {
      pausedMs += Math.max(0,time - pauseAt);
      pauseAt = null;
    }
    return ledgerRow(row, names);
  });
  const startedAt = result.startedAt ?? timeline.find(e => e.kind === 'START')?.at ?? null;
  const elapsedMs = startedAt === null ? null : Math.max(0,result.endedAt - startedAt);
  return {
    matchId, outcome:result.outcome, reason:result.reason, startedAt, endedAt:result.endedAt,
    elapsedMs, pausedMs, activeMs:elapsedMs === null ? null : Math.max(0,elapsedMs - pausedMs),
    participants:[...people.values()], captured, target:result.target, capturePoints, adjustments, score,
    pauses, lateJoins, rulesVersion:result.rulesVersion, finalRule:result.rule || {revision:1,target:result.target,capturePoints:1},
    currentCaptured, reconciled:currentCaptured === result.captured && (!result.score || (score.cat === result.score.cat && score.mouse === result.score.mouse)),
    timeline
  };
}

module.exports = { recentLedger, history, report };
