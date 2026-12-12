const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const WebSocket = require('ws');
const { createServer } = require('./server');

async function setupServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catmouse-referee-'));
  let now = Date.now();
  const ctx = await createServer({
    env: { NODE_ENV: 'test', ENABLE_LOCAL_TEST_IDENTITIES: 'true', HOST: '127.0.0.1', DATA_DIR: dir },
    now: () => now
  });
  ctx.server.listen(0, '127.0.0.1');
  await new Promise(r => ctx.server.once('listening', r));
  const port = ctx.server.address().port;
  const call = async (method, url, body, token) => {
    const r = await fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: r.status, data: await r.json() };
  };
  const sockets = [];
  const connectWs = (roomId, token) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v2/live?room=${roomId}`, {
      headers: { Authorization: 'Bearer ' + token }
    });
    ws.snapshots = [];
    ws.on('message', raw => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'SNAPSHOT') ws.snapshots.push(msg.payload);
      } catch {}
    });
    ws.once('open', () => { sockets.push(ws); resolve(ws); });
    ws.once('error', reject);
  });
  const waitForSnapshot = (ws, pred, timeoutMs = 2500) => new Promise((resolve, reject) => {
    const existing = ws.snapshots.find(pred);
    if (existing) return resolve(existing);
    const timer = setTimeout(() => reject(new Error('WS snapshot timeout')), timeoutMs);
    const onMsg = raw => {
      try {
        const msg = JSON.parse(raw);
        if (msg.type === 'SNAPSHOT' && pred(msg.payload)) {
          clearTimeout(timer);
          ws.off('message', onMsg);
          resolve(msg.payload);
        }
      } catch {}
    };
    ws.on('message', onMsg);
  });
  return {
    ctx,
    call,
    connectWs,
    waitForSnapshot,
    getNow: () => now,
    advanceNow: ms => { now += ms; },
    cleanup: async () => {
      for (const ws of sockets) ws.terminate();
      await ctx.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('referee mode: slots, hidden lobbyRoles, lobby-swap, start honoring roles, god-view, rulings, and 4 broadcasts with immediate WS push', async () => {
  const env = await setupServer();
  try {
    const ver = await env.call('GET', '/api/version');
    assert.equal(ver.status, 200);
    assert.equal(ver.data.capabilities.refereeConsole, true);

    const users = [];
    for (let i = 0; i < 6; i++) users.push((await env.call('POST', '/api/v2/session/test', {})).data);
    const [ref, p1, p2, p3, p4, p5] = users;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };

    // Reject invalid hostMode
    const badCreate = await env.call('POST', '/api/v2/rooms', { total: 4, cats: 1, mice: 3, hostMode: 'spectator', nickname: 'Ref', venue }, ref.token);
    assert.equal(badCreate.status, 400);
    assert.equal(badCreate.data.error, 'INVALID_CONFIG');

    // Create referee room with 4 player slots (referee does not occupy a slot)
    const created = await env.call('POST', '/api/v2/rooms', { total: 4, cats: 1, mice: 3, hostMode: 'referee', nickname: '裁判老王', venue }, ref.token);
    assert.equal(created.status, 200);
    const roomId = created.data.roomId;
    const url = `/api/v2/rooms/${roomId}`;

    // Invite shows 4 available slots even though referee is in room
    const inv0 = await env.call('GET', url + '/invite', undefined, ref.token);
    assert.equal(inv0.data.availableSlots, 4);

    // 4 participants join
    for (const [idx, u] of [p1, p2, p3, p4].entries()) {
      const j = await env.call('POST', url + '/join', { nickname: `玩家${idx + 1}` }, u.token);
      assert.equal(j.status, 200);
    }
    // 5th participant rejected because 4 player slots are full
    const j5 = await env.call('POST', url + '/join', { nickname: '溢出' }, p5.token);
    assert.equal(j5.status, 400);
    assert.equal(j5.data.error, 'ROOM_FULL');

    // Referee sees lobbyRoles; players NEVER see lobbyRoles
    const refSnap = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(refSnap.hostMode, 'referee');
    assert.equal(refSnap.isReferee, true);
    assert.equal(refSnap.refereeId, ref.id);
    assert.equal(refSnap.godView, false);
    assert.equal(Object.keys(refSnap.lobbyRoles).length, 4);
    assert.equal(Object.values(refSnap.lobbyRoles).filter(r => r === 'cat').length, 1);
    assert.equal(Object.values(refSnap.lobbyRoles).filter(r => r === 'mouse').length, 3);
    assert.equal(refSnap.roster.find(r => r.id === ref.id).isReferee, true);

    const p1Snap = (await env.call('GET', url, undefined, p1.token)).data;
    assert.equal(p1Snap.hostMode, 'referee');
    assert.equal(p1Snap.isReferee, false);
    assert.equal(p1Snap.lobbyRoles, undefined);
    assert.equal(p1Snap.allPositions, undefined);
    assert.equal(p1Snap.godView, false);

    // Non-referee cannot call lobby-swap
    const badSwap = await env.call('POST', url + '/lobby-swap', { playerId: p1.id, targetRole: 'cat' }, p1.token);
    assert.equal(badSwap.status, 403);

    // Find current cat and mice
    const initCatId = Object.keys(refSnap.lobbyRoles).find(id => refSnap.lobbyRoles[id] === 'cat');
    const initMiceIds = Object.keys(refSnap.lobbyRoles).filter(id => refSnap.lobbyRoles[id] === 'mouse');

    // Cannot move the only cat to mouse (cats would become 0)
    const zeroCatSwap = await env.call('POST', url + '/lobby-swap', { playerId: initCatId, targetRole: 'mouse' }, ref.token);
    assert.equal(zeroCatSwap.status, 400);
    assert.equal(zeroCatSwap.data.error, 'INVALID_TEAMS');

    // Swap playerA and playerB
    const swappedPair = await env.call('POST', url + '/lobby-swap', { playerA: initCatId, playerB: initMiceIds[0] }, ref.token);
    assert.equal(swappedPair.status, 200);
    assert.equal(swappedPair.data.lobbyRoles[initCatId], 'mouse');
    assert.equal(swappedPair.data.lobbyRoles[initMiceIds[0]], 'cat');

    // Move another mouse to cat -> rules.cats becomes 2, rules.mice becomes 2
    const movedRole = await env.call('POST', url + '/lobby-swap', { playerId: initMiceIds[1], targetRole: 'cat' }, ref.token);
    assert.equal(movedRole.status, 200);
    assert.equal(movedRole.data.rules.cats, 2);
    assert.equal(movedRole.data.rules.mice, 2);
    assert.equal(movedRole.data.lobbyRoles[initMiceIds[1]], 'cat');
    const finalLobbyRoles = { ...movedRole.data.lobbyRoles };

    // Readiness gate: fails until all 4 non-referee players have location + ready
    const notReadyStart = await env.call('POST', url + '/start', {}, ref.token);
    assert.equal(notReadyStart.status, 400);
    assert.equal(notReadyStart.data.error, 'NOT_READY');

    let seq = 0;
    const locate = (u, lat = 32, lng = 118) => env.call('POST', url + '/location', {
      lat, lng, accuracy: 5, sampledAt: env.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02'
    }, u.token);

    for (const [idx, u] of [p1, p2, p3, p4].entries()) {
      assert.equal((await locate(u, 32 + idx * 0.0001, 118 + idx * 0.0001)).status, 200);
      assert.equal((await env.call('POST', url + '/ready', { ready: true }, u.token)).status, 200);
    }

    // Referee has NOT sent location and is NOT ready, yet start succeeds and honors lobbyRoles!
    const started = await env.call('POST', url + '/start', {}, ref.token);
    assert.equal(started.status, 200);
    assert.equal(started.data.match.phase, 'HIDING');
    const finalTwo=()=>env.call('POST',url+'/broadcast',{matchId:started.data.match.id,commandId:crypto.randomUUID(),preset:'last_2min'},ref.token);
    assert.equal((await finalTwo()).data.error,'NOT_CHASING');
    assert.equal(started.data.godView, true);
    assert.equal(started.data.totalParticipants, 4);
    assert.equal(started.data.allPositions.length, 4);
    for (const pos of started.data.allPositions) {
      assert.equal(pos.role, finalLobbyRoles[pos.id]);
      assert.equal(typeof pos.lat, 'number');
      assert.equal(typeof pos.lng, 'number');
      assert.equal(pos.stale, false);
    }

    // Non-referee does NOT get godView or allPositions during match
    const p1Match = (await env.call('GET', url, undefined, p1.token)).data;
    assert.equal(p1Match.godView, false);
    assert.equal(p1Match.allPositions, undefined);
    assert.equal(p1Match.lobbyRoles, undefined);

    // Connect WebSocket for a player to verify immediate WS broadcast on broadcast & ruling
    const wsP1 = await env.connectWs(roomId, p1.token);

    // Advance to CHASING (pilot-0.5 hidingMs is 60000; refresh locations mid-way so lost_position doesn't trigger)
    env.advanceNow(30000);
    for (const u of [p1, p2, p3, p4]) await locate(u);
    env.advanceNow(30000);
    for (const u of [p1, p2, p3, p4]) await locate(u);
    const chasingSnap = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(chasingSnap.match.phase, 'CHASING');
    assert.equal(chasingSnap.supply, null);
    assert.equal(chasingSnap.allPositions.every(p => p.masked === false && p.maskKind === null), true);

    // Broadcast presets: gather, last_2min, safety_boundary, pause_hold
    const presets = [
      ['gather', '裁判通知：请全体成员立即返回集合点'],
      ['last_2min', '距离本场结束还有 2 分钟'],
      ['safety_boundary', '裁判通知：请注意安全与活动边界，切勿越界'],
      ['pause_hold', '裁判通知：游戏已暂停，请原地等待']
    ];
    // Non-referee cannot broadcast
    const badBcast = await env.call('POST', url + '/broadcast', { commandId: crypto.randomUUID(), preset: 'gather' }, p1.token);
    assert.equal(badBcast.status, 403);

    for (const [preset, expectedText] of presets) {
      const cmdId = crypto.randomUUID();
      const bRes = await env.call('POST', url + '/broadcast', { commandId: cmdId, preset }, ref.token);
      assert.equal(bRes.status, 200);
      const lastNotice = bRes.data.notices[bRes.data.notices.length - 1];
      assert.equal(lastNotice.text, expectedText);
      assert.equal(lastNotice.kind, preset);
      if (preset==='last_2min') assert.equal(bRes.data.match.remainingMs,120000);
      // Immediate WS push received by player
      const pushed = await env.waitForSnapshot(wsP1, s => s.notices?.some(n => n.seq === lastNotice.seq));
      assert.ok(pushed.notices.some(n => n.text === expectedText));
      if (preset==='last_2min') assert.equal(pushed.match.endsAt,bRes.data.match.endsAt);
      // Idempotency
      const dup = await env.call('POST', url + '/broadcast', { commandId: cmdId, preset }, ref.token);
      assert.equal(dup.status, 200);
      assert.equal(dup.data.notices.length, bRes.data.notices.length);
    }

    // pause_hold paused the match with pauseReason 'referee'
    const pausedSnap = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(pausedSnap.match.phase, 'PAUSED');
    assert.equal(pausedSnap.match.pauseReason, 'referee');

    // Referee pause does not auto-cancel after pauseBudgetMs (60s)
    env.advanceNow(70000);
    const stillPaused = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(stillPaused.match.phase, 'PAUSED');

    const adjust=minutes=>env.call('POST',url+'/extend',{matchId:started.data.match.id,minutes,commandId:crypto.randomUUID()},ref.token);
    assert.equal((await adjust(-2)).data.match.remainingMs,10000);
    const tenSeconds=(await finalTwo()).data;
    assert.equal(tenSeconds.match.remainingMs,10000);
    assert.match(tenSeconds.notices.at(-1).text,/还有 10 秒.*暂停/);
    assert.equal((await adjust(2)).data.match.remainingMs,130000);
    const capped=(await finalTwo()).data;
    assert.equal(capped.match.phase,'PAUSED');
    assert.equal(capped.match.remainingMs,120000);
    // Refresh locations and resume
    for (const u of [p1, p2, p3, p4]) await locate(u);
    const resumed = await env.call('POST', url + '/resume', {}, ref.token);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.data.match.phase, 'CHASING');

    // Capture one mouse, then referee revives them!
    const catUser = [p1, p2, p3, p4].find(u => finalLobbyRoles[u.id] === 'cat');
    const mouseUser = [p1, p2, p3, p4].find(u => finalLobbyRoles[u.id] === 'mouse');
    const tok = (await env.call('POST', url + '/token', {}, mouseUser.token)).data;
    const cap = await env.call('POST', url + '/capture', { commandId: crypto.randomUUID(), matchId: tok.matchId, token: tok.token }, catUser.token);
    assert.equal(cap.status, 200);
    assert.equal(cap.data.captured, 1);

    // Non-referee cannot issue ruling
    const badRuling = await env.call('POST', url + '/ruling', { commandId: crypto.randomUUID(), playerId: mouseUser.id, action: 'revive' }, p1.token);
    assert.equal(badRuling.status, 403);

    // Referee revives captured mouse -> captured decrements back to 0, status becomes active mouse
    const reviveRes = await env.call('POST', url + '/ruling', { commandId: crypto.randomUUID(), playerId: mouseUser.id, action: 'revive' }, ref.token);
    assert.equal(reviveRes.status, 200);
    assert.equal(reviveRes.data.match.captured, 0);
    assert.equal(reviveRes.data.allPositions.find(p => p.id === mouseUser.id).status, 'active');
    assert.equal(reviveRes.data.allPositions.find(p => p.id === mouseUser.id).role, 'mouse');

    // Referee switches a cat to mouse, then back to cat
    const toMouseRes = await env.call('POST', url + '/ruling', { commandId: crypto.randomUUID(), playerId: catUser.id, action: 'to_mouse' }, ref.token);
    assert.equal(toMouseRes.status, 200);
    assert.equal(toMouseRes.data.allPositions.find(p => p.id === catUser.id).role, 'mouse');
    assert.equal(toMouseRes.data.rules.cats, 1);
    assert.equal(toMouseRes.data.rules.mice, 3);

    const toCatCmd = crypto.randomUUID();
    const toCatRes = await env.call('POST', url + '/ruling', { commandId: toCatCmd, playerId: catUser.id, action: 'to_cat' }, ref.token);
    assert.equal(toCatRes.status, 200);
    assert.equal(toCatRes.data.allPositions.find(p => p.id === catUser.id).role, 'cat');
    const lastRulingNotice = toCatRes.data.notices[toCatRes.data.notices.length - 1];
    assert.equal(lastRulingNotice.kind, 'ruling');
    await env.waitForSnapshot(wsP1, s => s.notices?.some(n => n.seq === lastRulingNotice.seq));
  } finally {
    await env.cleanup();
  }
});

test('player mode: no pre-assigned role leak, emergency become-referee withdraws host and grants god-view', async () => {
  const env = await setupServer();
  try {
    const users = [];
    for (let i = 0; i < 4; i++) users.push((await env.call('POST', '/api/v2/session/test', {})).data);
    const [host, p1, p2, p3] = users;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };

    // Default hostMode is 'player'
    const created = await env.call('POST', '/api/v2/rooms', { total: 4, cats: 2, mice: 2, nickname: '房主参战', venue }, host.token);
    assert.equal(created.status, 200);
    const roomId = created.data.roomId;
    const url = `/api/v2/rooms/${roomId}`;

    for (const [idx, u] of [p1, p2, p3].entries()) {
      assert.equal((await env.call('POST', url + '/join', { nickname: `队员${idx + 1}` }, u.token)).status, 200);
    }

    // Host in player mode is NOT referee, sees lobbyRoles, and can pre-assign roles; non-host players NEVER see lobbyRoles
    const hostLobby = (await env.call('GET', url, undefined, host.token)).data;
    assert.equal(hostLobby.hostMode, 'player');
    assert.equal(hostLobby.isReferee, false);
    assert.equal(Object.keys(hostLobby.lobbyRoles).length, 4);
    const p1Lobby = (await env.call('GET', url, undefined, p1.token)).data;
    assert.equal(p1Lobby.lobbyRoles, undefined);
    const hostInitRole = hostLobby.lobbyRoles[host.id];
    const oppositeRole = hostInitRole === 'cat' ? 'mouse' : 'cat';
    const partnerId = Object.keys(hostLobby.lobbyRoles).find(id => id !== host.id && hostLobby.lobbyRoles[id] === oppositeRole);
    const swappedSelf = await env.call('POST', url + '/lobby-swap', { playerA: host.id, playerB: partnerId }, host.token);
    assert.equal(swappedSelf.status, 200);
    assert.equal(swappedSelf.data.lobbyRoles[host.id], oppositeRole);

    // Ready all 4 (including host) and start
    let seq = 0;
    const locate = u => env.call('POST', url + '/location', {
      lat: 32, lng: 118, accuracy: 5, sampledAt: env.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02'
    }, u.token);
    for (const u of users) {
      assert.equal((await locate(u)).status, 200);
      assert.equal((await env.call('POST', url + '/ready', { ready: true }, u.token)).status, 200);
    }
    const started = await env.call('POST', url + '/start', {}, host.token);
    assert.equal(started.status, 200);
    assert.equal(started.data.godView, false);
    assert.equal(started.data.allPositions, undefined);

    // Non-owner cannot call become-referee
    const nonOwnerRef = await env.call('POST', url + '/become-referee', {}, p1.token);
    assert.equal(nonOwnerRef.status, 403);

    // Connect WS for p1
    const wsP1 = await env.connectWs(roomId, p1.token);

    // Host calls become-referee during active match
    const switched = await env.call('POST', url + '/become-referee', {}, host.token);
    assert.equal(switched.status, 200);
    assert.equal(switched.data.hostMode, 'referee');
    assert.equal(switched.data.isReferee, true);
    assert.equal(switched.data.refereeId, host.id);
    assert.equal(switched.data.godView, true);
    assert.equal(switched.data.totalParticipants, 3);
    assert.equal(switched.data.allPositions.length, 3);
    assert.equal(switched.data.match.myRole, 'referee');
    assert.equal(switched.data.match.myStatus, 'left');
    assert.ok(switched.data.notices.some(n => n.text === '房主已退赛并转为裁判控场'));

    // Player immediately receives notice via WS
    const pushed = await env.waitForSnapshot(wsP1, s => s.notices?.some(n => n.text === '房主已退赛并转为裁判控场'));
    assert.equal(pushed.hostMode, 'referee');
    assert.equal(pushed.godView, false);
    assert.equal(pushed.allPositions, undefined);

    // Calling become-referee again fails with ALREADY_REFEREE
    const again = await env.call('POST', url + '/become-referee', {}, host.token);
    assert.equal(again.status, 400);
    assert.equal(again.data.error, 'ALREADY_REFEREE');

    // Host can now send referee broadcast
    const bcast = await env.call('POST', url + '/broadcast', { commandId: crypto.randomUUID(), preset: 'gather' }, host.token);
    assert.equal(bcast.status, 200);
    assert.ok(bcast.data.notices.some(n => n.text === '裁判通知：请全体成员立即返回集合点'));
  } finally {
    await env.cleanup();
  }
});

test('god-view always shows masked supply players with masked/maskKind flags while referee gets supply: null and cannot use items', async () => {
  const env = await setupServer();
  try {
    const users = [];
    for (let i = 0; i < 3; i++) users.push((await env.call('POST', '/api/v2/session/test', {})).data);
    const [ref, p1, p2] = users;
    const venue = { mapId:'seu-sipailou-v1',lat:32.0583889,lng:118.7960004,radiusM:250, confirmed: true };
    const created = await env.call('POST', '/api/v2/rooms', { total: 2, cats: 1, mice: 1, hostMode: 'referee', nickname: '裁判', venue }, ref.token);
    const roomId = created.data.roomId, url = `/api/v2/rooms/${roomId}`;

    // Referee registers a walkable supply site and enables supply
    let seq = 0;
    const locate = (u, lat = venue.lat, lng = venue.lng, matchId) => env.call('POST', url + '/location', {
      lat, lng, accuracy: 5, sampledAt: env.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02', ...(matchId ? { matchId } : {})
    }, u.token);
    assert.equal((await locate(ref)).status, 200);
    let snap = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal((await env.call('PUT', url + '/supply', { commandId: crypto.randomUUID(), expectedVersion: snap.version, action: 'addHere', walkableConfirmed: true }, ref.token)).status, 200);
    snap = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal((await env.call('PUT', url + '/supply', { commandId: crypto.randomUUID(), expectedVersion: snap.version, action: 'enable' }, ref.token)).status, 200);

    for (const [idx, u] of [p1, p2].entries()) {
      assert.equal((await env.call('POST', url + '/join', { nickname: `P${idx + 1}` }, u.token)).status, 200);
      assert.equal((await locate(u)).status, 200);
      assert.equal((await env.call('POST', url + '/ready', { ready: true }, u.token)).status, 200);
    }
    const started = (await env.call('POST', url + '/start', {}, ref.token)).data;
    const matchId = started.match.id;
    const catUser = [p1, p2].find(u => started.allPositions.find(p => p.id === u.id).role === 'cat');
    const mouseUser = [p1, p2].find(u => started.allPositions.find(p => p.id === u.id).role === 'mouse');

    // Enter CHASING (60s in two 30s steps so lost_position does not trigger)
    env.advanceNow(30000);
    assert.equal((await locate(catUser, venue.lat+.0005, venue.lng, matchId)).status, 200);
    assert.equal((await locate(mouseUser, venue.lat, venue.lng, matchId)).status, 200);
    env.advanceNow(30000);
    assert.equal((await locate(catUser, venue.lat+.0005, venue.lng, matchId)).status, 200);
    assert.equal((await locate(mouseUser, venue.lat, venue.lng, matchId)).status, 200);

    // Mouse dwells 10s in supply zone (at venue.lat, venue.lng) to earn cloak
    for (let i = 0; i < 4; i++) {
      env.advanceNow(3500);
      assert.equal((await locate(catUser, venue.lat+.0005, venue.lng, matchId)).status, 200);
      assert.equal((await locate(mouseUser, venue.lat, venue.lng, matchId)).status, 200);
    }
    const mouseSnap = (await env.call('GET', url, undefined, mouseUser.token)).data;
    assert.equal(mouseSnap.supply.held, true);
    assert.equal(mouseSnap.supply.kind, 'cloak');

    // Mouse activates cloak level 1
    const useRes = await env.call('POST', url + '/items/use', {
      matchId, commandId: crypto.randomUUID(), level: 1, chargeWindow: mouseSnap.supply.chargeWindow
    }, mouseUser.token);
    assert.equal(useRes.status, 200);

    // Cat cannot see masked mouse via rangeSight
    const catSnap = (await env.call('GET', url, undefined, catUser.token)).data;
    assert.equal(catSnap.visiblePositions.some(p => p.id === mouseUser.id), false);

    // Referee STILL sees masked mouse in allPositions with masked: true, maskKind: 'cloak', and referee supply is null
    const refSnap = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(refSnap.godView, true);
    assert.equal(refSnap.supply, null);
    const refMouse = refSnap.allPositions.find(p => p.id === mouseUser.id);
    assert.ok(refMouse);
    assert.equal(refMouse.masked, true);
    assert.equal(refMouse.maskKind, 'cloak');
    assert.equal(typeof refMouse.lat, 'number');

    // Referee cannot use supply items
    const refUse = await env.call('POST', url + '/items/use', {
      matchId, commandId: crypto.randomUUID(), level: 1, chargeWindow: 0
    }, ref.token);
    assert.equal(refUse.status, 403);
  } finally {
    await env.cleanup();
  }
});

test('referee can extend chasing time during chasing/paused and hits 30m cap', async () => {
  const env = await setupServer();
  try {
    const newSession = async () => (await env.call('POST', '/api/v2/session/test', {})).data;
    const ref = await newSession();
    const p1 = await newSession();
    const p2 = await newSession();
    const venue = {
      lat: 32, lng: 118, confirmed: true,
      boundary: [
        { lat: 31.998, lng: 117.998 },
        { lat: 31.998, lng: 118.002 },
        { lat: 32.002, lng: 118.002 },
        { lat: 32.002, lng: 117.998 }
      ]
    };
    const created = await env.call('POST', '/api/v2/rooms', {
      total: 2, cats: 1, mice: 1, hostMode: 'referee',
      venue, venueFormat: 'polygon-v1', nickname: '裁判'
    }, ref.token);
    assert.equal(created.status, 200);
    const { roomId, code } = created.data;
    const url = `/api/v2/rooms/${roomId}`;

    for (const [u, name] of [[p1, '玩家1'], [p2, '玩家2']]) {
      await env.call('POST', `/api/v2/rooms/${code}/join`, { nickname: name }, u.token);
      await env.call('POST', url + '/location', {
        lat: 32.0002, lng: 118.0002, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 1, coordinateSystem: 'gcj02'
      }, u.token);
      await env.call('POST', url + '/ready', { ready: true }, u.token);
    }

    await env.call('POST', url + '/start', {}, ref.token);

    // Rejects during HIDING (60s hiding phase locked)
    const hidingExtend = await env.call('POST', url + '/extend', { commandId: crypto.randomUUID(), minutes: 2 }, ref.token);
    assert.equal(hidingExtend.status, 400);
    assert.equal(hidingExtend.data.error, 'NOT_CHASING');

    // Advance to CHASING
    env.advanceNow(30000);
    for (const u of [p1, p2]) await env.call('POST', url + '/location', { lat: 32.0003, lng: 118.0003, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 2, coordinateSystem: 'gcj02' }, u.token);
    env.advanceNow(30000);
    for (const u of [p1, p2]) await env.call('POST', url + '/location', { lat: 32.0003, lng: 118.0003, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 3, coordinateSystem: 'gcj02' }, u.token);

    // Non-referee rejected
    const p1Extend = await env.call('POST', url + '/extend', { commandId: crypto.randomUUID(), minutes: 2 }, p1.token);
    assert.equal(p1Extend.status, 403);

    // Referee extends +2 min during CHASING
    const before = (await env.call('GET', url, undefined, ref.token)).data;
    const cmd1 = crypto.randomUUID();
    const ext1 = await env.call('POST', url + '/extend', { commandId: cmd1, minutes: 2 }, ref.token);
    assert.equal(ext1.status, 200);
    assert.equal(ext1.data.match.remainingMs, before.match.remainingMs + 120000);
    assert.equal(ext1.data.notices[ext1.data.notices.length - 1].kind, 'extend');

    // Idempotent replay does not double add
    const extDup = await env.call('POST', url + '/extend', { commandId: cmd1, minutes: 2 }, ref.token);
    assert.equal(extDup.status, 200);
    assert.equal(extDup.data.match.remainingMs, ext1.data.match.remainingMs);

    // Pause by referee and extend +5 min while paused
    await env.call('POST', url + '/broadcast', { commandId: crypto.randomUUID(), preset: 'pause_hold' }, ref.token);
    const paused = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(paused.match.phase, 'PAUSED');
    assert.equal(paused.match.resumePhase, 'CHASING');
    const extPaused = await env.call('POST', url + '/extend', { commandId: crypto.randomUUID(), minutes: 5 }, ref.token);
    assert.equal(extPaused.status, 200);
    assert.equal(extPaused.data.match.remainingMs, paused.match.remainingMs + 300000);

    // Cap at 30 minutes total (currently 7m added; add 5m x4 = 27m, then 5m fails EXTEND_LIMIT_REACHED)
    for (let i = 0; i < 4; i++) {
      const ok = await env.call('POST', url + '/extend', { commandId: crypto.randomUUID(), minutes: 5 }, ref.token);
      assert.equal(ok.status, 200);
    }
    const overCap = await env.call('POST', url + '/extend', { commandId: crypto.randomUUID(), minutes: 5 }, ref.token);
    assert.equal(overCap.status, 400);
    assert.equal(overCap.data.error, 'EXTEND_LIMIT_REACHED');
  } finally {
    await env.cleanup();
  }
});

test('participating owner can manage controls without god-view and receives private host safety alerts', async () => {
  const env = await setupServer();
  try {
    const newSession = async () => (await env.call('POST', '/api/v2/session/test', {})).data;
    const host = await newSession();
    const p1 = await newSession();
    const venue = {
      lat: 32, lng: 118, confirmed: true,
      boundary: [
        { lat: 31.998, lng: 117.998 },
        { lat: 31.998, lng: 118.002 },
        { lat: 32.002, lng: 118.002 },
        { lat: 32.002, lng: 117.998 }
      ]
    };
    const created = await env.call('POST', '/api/v2/rooms', {
      total: 2, cats: 1, mice: 1, hostMode: 'player',
      venue, venueFormat: 'polygon-v1', nickname: '参战房主'
    }, host.token);
    assert.equal(created.status, 200);
    const { roomId, code } = created.data;
    const url = `/api/v2/rooms/${roomId}`;

    await env.call('POST', `/api/v2/rooms/${code}/join`, { nickname: '越界测试鼠' }, p1.token);
    await env.call('POST', url + '/location', { lat: 32.0002, lng: 118.0002, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 1, coordinateSystem: 'gcj02' }, host.token);
    await env.call('POST', url + '/location', { lat: 32.0002, lng: 118.0002, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 1, coordinateSystem: 'gcj02' }, p1.token);
    await env.call('POST', url + '/ready', { ready: true }, host.token);
    await env.call('POST', url + '/ready', { ready: true }, p1.token);
    await env.call('POST', url + '/start', {}, host.token);

    // Advance to CHASING
    env.advanceNow(30000);
    await env.call('POST', url + '/location', { lat: 32.0003, lng: 118.0003, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 2, coordinateSystem: 'gcj02' }, host.token);
    await env.call('POST', url + '/location', { lat: 32.0003, lng: 118.0003, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 2, coordinateSystem: 'gcj02' }, p1.token);
    env.advanceNow(30000);
    await env.call('POST', url + '/location', { lat: 32.0003, lng: 118.0003, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 3, coordinateSystem: 'gcj02' }, host.token);
    await env.call('POST', url + '/location', { lat: 32.0003, lng: 118.0003, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 3, coordinateSystem: 'gcj02' }, p1.token);

    // Participating owner can broadcast and extend time while godView remains false
    const ext = await env.call('POST', url + '/extend', { commandId: crypto.randomUUID(), minutes: 2 }, host.token);
    assert.equal(ext.status, 200);
    assert.equal(ext.data.godView, false);
    assert.equal(ext.data.allPositions, undefined);

    const bcast = await env.call('POST', url + '/broadcast', { commandId: crypto.randomUUID(), preset: 'safety_boundary' }, host.token);
    assert.equal(bcast.status, 200);

    // Non-owner still blocked (403)
    const p1Ext = await env.call('POST', url + '/extend', { commandId: crypto.randomUUID(), minutes: 2 }, p1.token);
    assert.equal(p1Ext.status, 403);
    const p1Rul = await env.call('POST', url + '/ruling', { commandId: crypto.randomUUID(), playerId: p1.id, action: 'to_cat' }, p1.token);
    assert.equal(p1Rul.status, 403);

    // Player goes out of bounds (> 50m outside polygon): host receives private host_boundary notice, player does NOT
    env.advanceNow(15000);
    await env.call('POST', url + '/location', { lat: 32.0003, lng: 118.0003, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 4, coordinateSystem: 'gcj02' }, host.token);
    const outRes = await env.call('POST', url + '/location', { lat: 32.0028, lng: 118.0003, accuracy: 8, sampledAt: env.getNow(), sampleSeq: 4, coordinateSystem: 'gcj02' }, p1.token);
    assert.equal(outRes.data.warning, 'OUTSIDE_VENUE');
    const hostSnapOut = (await env.call('GET', url, undefined, host.token)).data;
    const p1SnapOut = (await env.call('GET', url, undefined, p1.token)).data;
    assert.ok(hostSnapOut.notices.some(n => n.kind === 'host_boundary' && n.text.includes('越界测试鼠')));
    assert.equal(p1SnapOut.notices.some(n => n.kind === 'host_boundary'), false);
  } finally {
    await env.cleanup();
  }
});

test('utils/v2.js exposes referee and supply client methods', () => {
  const v2 = require('../../utils/v2');
  for (const fn of ['lobbySwap', 'becomeReferee', 'ruling', 'broadcast', 'extendTime', 'supplySettings', 'supply', 'useSupply']) {
    assert.equal(typeof v2[fn], 'function', `utils/v2.js must export ${fn}`);
  }
});

test('custom duration/vision settings persist and revive grants 30s location grace without lost_position pause', async () => {
  const env = await setupServer();
  try {
    const host = (await env.call('POST', '/api/v2/session/test', {})).data;
    const p1 = (await env.call('POST', '/api/v2/session/test', {})).data;
    const venue = { lat: 32, lng: 118, radiusM: 400, confirmed: true };
    const created = await env.call('POST', '/api/v2/rooms', { total: 2, cats: 1, mice: 1, hostMode: 'player', nickname: '房主猫', venue }, host.token);
    const roomId = created.data.roomId;
    const url = `/api/v2/rooms/${roomId}`;
    assert.equal((await env.call('POST', url + '/join', { nickname: '测试鼠' }, p1.token)).status, 200);

    const lobby = (await env.call('GET', url, undefined, host.token)).data;
    const saved = await env.call('PUT', url + '/settings', {
      commandId: crypto.randomUUID(),
      expectedVersion: lobby.version,
      hidingSeconds: 90,
      chaseMinutes: 10,
      catVisionM: 450,
      mouseVisionM: 250
    }, host.token);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.rules.hidingMs, 90000);
    assert.equal(saved.data.rules.chasingMs, 600000);
    assert.equal(saved.data.rules.vision.catM, 450);
    assert.equal(saved.data.rules.vision.mouseM, 250);

    let seq = 0;
    const locate = u => env.call('POST', url + '/location', {
      lat: 32, lng: 118, accuracy: 5, sampledAt: env.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02'
    }, u.token);
    await env.call('POST', url + '/lobby-swap', { playerId: host.id, targetRole: 'cat' }, host.token);
    await env.call('POST', url + '/lobby-swap', { playerId: p1.id, targetRole: 'mouse' }, host.token);
    assert.equal((await locate(host)).status, 200);
    assert.equal((await locate(p1)).status, 200);
    assert.equal((await env.call('POST', url + '/ready', { ready: true }, host.token)).status, 200);
    assert.equal((await env.call('POST', url + '/ready', { ready: true }, p1.token)).status, 200);

    const started = await env.call('POST', url + '/start', {}, host.token);
    assert.equal(started.status, 200);
    assert.equal(started.data.match.hidingMs, 90000);
    assert.equal(started.data.match.vision.catM, 450);
    assert.equal(started.data.match.vision.mouseM, 250);

    for (let step = 0; step < 5; step++) {
      env.advanceNow(18500);
      assert.equal((await locate(host)).status, 200);
      assert.equal((await locate(p1)).status, 200);
    }
    const chasing = (await env.call('GET', url, undefined, host.token)).data;
    assert.equal(chasing.match.phase, 'CHASING');
    assert.ok(chasing.match.remainingMs > 500000 && chasing.match.remainingMs <= 600000);
  } finally {
    await env.cleanup();
  }
});

test('revive in active match grants 30s location grace without lost_position pause', async () => {
  const env = await setupServer();
  try {
    const users = [];
    for (let i = 0; i < 4; i++) users.push((await env.call('POST', '/api/v2/session/test', {})).data);
    const [ref, p1, p2, p3] = users;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const created = await env.call('POST', '/api/v2/rooms', { total: 3, cats: 1, mice: 2, hostMode: 'referee', nickname: '裁判', venue }, ref.token);
    const url = `/api/v2/rooms/${created.data.roomId}`;
    for (const [idx, u] of [p1, p2, p3].entries()) {
      await env.call('POST', url + '/join', { nickname: `队员${idx + 1}` }, u.token);
    }
    let seq = 0;
    const locate = u => env.call('POST', url + '/location', {
      lat: 32, lng: 118, accuracy: 5, sampledAt: env.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02'
    }, u.token);
    const lobby = (await env.call('GET', url, undefined, ref.token)).data;
    const catId = Object.keys(lobby.lobbyRoles).find(id => lobby.lobbyRoles[id] === 'cat');
    const mouseId = Object.keys(lobby.lobbyRoles).find(id => lobby.lobbyRoles[id] === 'mouse');
    const catU = users.find(u => u.id === catId);
    const mouseU = users.find(u => u.id === mouseId);
    for (const u of [p1, p2, p3]) {
      assert.equal((await locate(u)).status, 200);
      assert.equal((await env.call('POST', url + '/ready', { ready: true }, u.token)).status, 200);
    }
    await env.call('POST', url + '/start', {}, ref.token);
    for (let step = 0; step < 3; step++) {
      env.advanceNow(21000);
      for (const u of [p1, p2, p3]) assert.equal((await locate(u)).status, 200);
    }
    const chasing = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(chasing.match.phase, 'CHASING');

    const tok = (await env.call('POST', url + '/token', {}, mouseU.token)).data.token;
    assert.equal((await env.call('POST', url + '/capture', { matchId: chasing.match.id, token: tok, commandId: crypto.randomUUID() }, catU.token)).status, 200);
    // Advance 36s with remaining active players locating; captured mouseU has stopped locating
    for (let i = 0; i < 2; i++) {
      env.advanceNow(18000);
      for (const u of [p1, p2, p3]) if (u.id !== mouseId) assert.equal((await locate(u)).status, 200);
    }
    const revived = await env.call('POST', url + '/ruling', { commandId: crypto.randomUUID(), playerId: mouseId, action: 'revive' }, ref.token);
    assert.equal(revived.status, 200);
    assert.equal(revived.data.match.phase, 'CHASING');

    // Read snapshot immediately after revive -> must NOT trigger lost_position pause
    env.advanceNow(5000);
    const afterRevive = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(afterRevive.match.phase, 'CHASING');
    assert.equal(afterRevive.match.pauseReason, null);
    assert.equal((await locate(mouseU)).status, 200);
  } finally {
    await env.cleanup();
  }
});

test('negative extendTime, finishNow, and capturedSpectate default vs enabled behavior', async () => {
  const env = await setupServer();
  try {
    const users = [];
    for (let i = 0; i < 4; i++) users.push((await env.call('POST', '/api/v2/session/test', {})).data);
    const [ref, p1, p2, p3] = users;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    // 1 cat, 2 mice, target 2
    const created = await env.call('POST', '/api/v2/rooms', { total: 3, cats: 1, mice: 2, target: 2, hostMode: 'referee', nickname: '裁判', venue }, ref.token);
    const url = `/api/v2/rooms/${created.data.roomId}`;
    for (const [idx, u] of [p1, p2, p3].entries()) {
      await env.call('POST', url + '/join', { nickname: `队员${idx + 1}` }, u.token);
    }
    let seq = 0;
    const locate = u => env.call('POST', url + '/location', {
      lat: 32, lng: 118, accuracy: 5, sampledAt: env.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02'
    }, u.token);
    const lobby = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(lobby.rules.capturedSpectate, undefined);
    const catId = Object.keys(lobby.lobbyRoles).find(id => lobby.lobbyRoles[id] === 'cat');
    const mouseIds = Object.keys(lobby.lobbyRoles).filter(id => lobby.lobbyRoles[id] === 'mouse');
    const catU = users.find(u => u.id === catId);
    const [m1, m2] = mouseIds.map(id => users.find(u => u.id === id));

    for (const u of [p1, p2, p3]) {
      assert.equal((await locate(u)).status, 200);
      assert.equal((await env.call('POST', url + '/ready', { ready: true }, u.token)).status, 200);
    }
    await env.call('POST', url + '/start', {}, ref.token);
    for (let step = 0; step < 3; step++) {
      env.advanceNow(21000);
      for (const u of [p1, p2, p3]) assert.equal((await locate(u)).status, 200);
    }
    const chasing = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(chasing.match.phase, 'CHASING');
    assert.equal(chasing.match.capturedSpectate, false);

    // Negative extendTime -2m and -5m (clamped to >=10s remaining)
    const beforeMs = chasing.match.remainingMs;
    const sub2 = await env.call('POST', url + '/extend', { matchId: chasing.match.id, commandId: crypto.randomUUID(), minutes: -2 }, ref.token);
    assert.equal(sub2.status, 200);
    assert.ok(sub2.data.match.remainingMs <= beforeMs - 110000);
    assert.ok(sub2.data.notices.at(-1).text.includes('缩短 2 分钟'));

    const sub5 = await env.call('POST', url + '/extend', { matchId: chasing.match.id, commandId: crypto.randomUUID(), minutes: -5 }, ref.token);
    assert.equal(sub5.status, 200);
    assert.ok(sub5.data.match.remainingMs >= 9000);

    // Capture m1 when capturedSpectate=false -> m1 has godView=false, sees self in visiblePositions only
    const tok1 = (await env.call('POST', url + '/token', {}, m1.token)).data.token;
    assert.equal((await env.call('POST', url + '/capture', { matchId: chasing.match.id, token: tok1, commandId: crypto.randomUUID() }, catU.token)).status, 200);
    const m1View = (await env.call('GET', url, undefined, m1.token)).data;
    assert.equal(m1View.godView, false);
    assert.equal(m1View.allPositions, undefined);
    assert.deepEqual(m1View.visiblePositions.map(x => x.id), [m1.id]);

    // Immediate finish while captured (1) < target (2) -> mouse_win, idempotent
    const finishCmd = crypto.randomUUID();
    const fin = await env.call('POST', url + '/finish', { matchId: chasing.match.id, commandId: finishCmd }, ref.token);
    assert.equal(fin.status, 200);
    assert.equal(fin.data.match.phase, 'FINISHED');
    assert.equal(fin.data.match.outcome, 'mouse_win');
    assert.equal(fin.data.match.reason, 'host_finish');
    const finDup = await env.call('POST', url + '/finish', { matchId: chasing.match.id, commandId: finishCmd }, ref.token);
    assert.equal(finDup.status, 200);
    assert.equal(finDup.data.match.outcome, 'mouse_win');

    // Enable capturedSpectate=true -> captured mouse receives godView=true & allPositions
    const cur = (await env.call('GET', url, undefined, ref.token)).data;
    const savedSet = await env.call('PUT', url + '/settings', { commandId: crypto.randomUUID(), expectedVersion: cur.version, capturedSpectate: true }, ref.token);
    assert.equal(savedSet.status, 200);
    assert.equal(savedSet.data.rules.capturedSpectate, true);

    for (const u of [p1, p2, p3]) {
      assert.equal((await locate(u)).status, 200);
      assert.equal((await env.call('POST', url + '/ready', { ready: true }, u.token)).status, 200);
    }
    const r2Start = await env.call('POST', url + '/start', {}, ref.token);
    assert.equal(r2Start.status, 200);
    assert.equal(r2Start.data.match.capturedSpectate, true);
    for (let step = 0; step < 3; step++) {
      env.advanceNow(21000);
      for (const u of [p1, p2, p3]) assert.equal((await locate(u)).status, 200);
    }
    const r2Chasing = (await env.call('GET', url, undefined, ref.token)).data;
    const tok2 = (await env.call('POST', url + '/token', {}, m2.token)).data.token;
    assert.equal((await env.call('POST', url + '/capture', { matchId: r2Chasing.match.id, token: tok2, commandId: crypto.randomUUID() }, catU.token)).status, 200);
    const m2Spectate = (await env.call('GET', url, undefined, m2.token)).data;
    assert.equal(m2Spectate.godView, true);
    assert.equal(m2Spectate.allPositions.length, 3);
    assert.ok(m2Spectate.allPositions.some(p => p.id === catU.id && p.lat !== null));
  } finally {
    await env.cleanup();
  }
});

test('workspace referee pause avoids 60s budget, judge note persists, extendTime clamps actual delta, and referee leave clears pointer', async () => {
  const env = await setupServer();
  try {
    const users = [];
    for (let i = 0; i < 4; i++) users.push((await env.call('POST', '/api/v2/session/test', {})).data);
    const [ref, p1, p2, p3] = users;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const created = await env.call('POST', '/api/v2/rooms', { total: 3, cats: 1, mice: 2, target: 1, hostMode: 'referee', nickname: '裁判', venue }, ref.token);
    const roomId = created.data.roomId;
    const url = `/api/v2/rooms/${roomId}`;
    for (const [idx, u] of [p1, p2, p3].entries()) {
      await env.call('POST', url + '/join', { nickname: `队员${idx + 1}` }, u.token);
    }
    let seq = 0;
    const locate = u => env.call('POST', url + '/location', {
      lat: 32, lng: 118, accuracy: 5, sampledAt: env.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02'
    }, u.token);
    for (const u of [p1, p2, p3]) {
      assert.equal((await locate(u)).status, 200);
      assert.equal((await env.call('POST', url + '/ready', { ready: true }, u.token)).status, 200);
    }
    await env.call('POST', url + '/start', {}, ref.token);
    for (let step = 0; step < 3; step++) {
      env.advanceNow(21000);
      for (const u of [p1, p2, p3]) assert.equal((await locate(u)).status, 200);
    }

    // Pair desktop workspace as host
    const pairRes = await env.call('POST', url + '/organizer/pair', {}, ref.token);
    assert.equal(pairRes.status, 200);
    const baseUrl = new URL(env.ctx.server.address().port ? `http://127.0.0.1:${env.ctx.server.address().port}` : 'http://127.0.0.1');
    const loginRes = await fetch(`${baseUrl.origin}/api/v2/organizer/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Organizer-Request': '1' },
      body: JSON.stringify({ code: pairRes.data.code })
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];
    const deskCall = async (method, path, body) => {
      const r = await fetch(`${baseUrl.origin}${path}`, {
        method,
        headers: {
          Cookie: cookie,
          ...(method !== 'GET' ? { 'Content-Type': 'application/json', 'X-Organizer-Request': '1' } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: r.status, data: await r.json() };
    };

    const wp = `/api/v2/organizer/workspace/rooms/${roomId}`;
    const snap0 = (await deskCall('GET', wp)).data;
    // Pause with reason: 'referee' and advance 90s (> 60s pauseBudgetMs)
    const paused = await deskCall('POST', wp + '/pause', { matchId: snap0.matchId, phase: snap0.board.phase, expectedSeq: snap0.seq, commandId: crypto.randomUUID(), reason: 'referee' });
    assert.equal(paused.status, 200);
    assert.equal(paused.data.phase, 'PAUSED');
    assert.equal((await env.call('GET', url, undefined, ref.token)).data.match.pauseReason, 'referee');
    env.advanceNow(90000);
    for (const u of [p1, p2, p3]) assert.equal((await locate(u)).status, 200);
    const after90s = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(after90s.match.phase, 'PAUSED');
    assert.equal(after90s.board?.phase || after90s.match.phase, 'PAUSED');

    const snapPaused = (await deskCall('GET', wp)).data;
    assert.equal(snapPaused.resumePhase, 'CHASING');
    const resumed = await deskCall('POST', wp + '/resume', { matchId: snapPaused.matchId, phase: snapPaused.board.phase, expectedSeq: snapPaused.seq, commandId: crypto.randomUUID() });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.data.phase, 'CHASING');

    // Judge with optional note -> persisted in ledger (keep >=1 cat and >=1 mouse active)
    const mousePlayer = snapPaused.members.find(m => m.team === 'mouse');
    const judged = await deskCall('POST', wp + '/judge', { matchId: snapPaused.matchId, playerId: mousePlayer.id, action: 'to_cat', commandId: crypto.randomUUID(), note: '越界判罚转猫' });
    assert.equal(judged.status, 200);
    const events = (await deskCall('GET', wp + '/events')).data;
    const roleEvent = events.find(e => e.kind === 'ROLE_CHANGE');
    assert.equal(roleEvent.note, '越界判罚转猫');

    // extendTime clamps actual delta so -5/+10 cannot bypass 30m cap
    for (let i = 0; i < 3; i++) {
      const ex = await env.call('POST', url + '/extend', { matchId: snapPaused.matchId, commandId: crypto.randomUUID(), minutes: 5 }, ref.token);
      assert.equal(ex.status, 200);
    }
    // Current remaining ~ 20m; reduce by -5 * 5 -> clamped at 10s, then try adding +10 multiple times to hit 30m cap
    for (let i = 0; i < 4; i++) {
      await env.call('POST', url + '/extend', { matchId: snapPaused.matchId, commandId: crypto.randomUUID(), minutes: -5 }, ref.token);
    }
    // Extend +10 repeatedly until limit reached; must not allow > 30m net above initial
    let hitsLimit = false;
    for (let i = 0; i < 6; i++) {
      const res = await deskCall('POST', wp + '/extend', { matchId: snapPaused.matchId, commandId: crypto.randomUUID(), minutes: 10 });
      if (res.status === 400 && res.data.error === 'EXTEND_LIMIT_REACHED') { hitsLimit = true; break; }
    }
    assert.equal(hitsLimit, true);

    // Pure referee leaves during live match -> refereeId & hostMode cleared cleanly
    const leaveRes = await env.call('POST', url + '/leave', {}, ref.token);
    assert.equal(leaveRes.status, 200);
    const nextOwnerSnap = (await env.call('GET', url, undefined, p1.token)).data;
    assert.equal(nextOwnerSnap.hostMode, 'player');
    assert.equal(nextOwnerSnap.refereeId, null);
    assert.equal(nextOwnerSnap.roster.some(r => r.id === ref.id), false);
  } finally {
    await env.cleanup();
  }
});

test('leave recalculates target proportionally, host/referee read helpRequests+outsideIds and resolve SOS, and non-owner refereeId reads all tracks', async () => {
  const env = await setupServer();
  try {
    const users = [];
    for (let i = 0; i < 6; i++) users.push((await env.call('POST', '/api/v2/session/test', {})).data);
    const [ref, p1, p2, p3, p4, p5] = users;
    const created = await env.call('POST', '/api/v2/rooms', {
      total: 5, cats: 1, mice: 4, hostMode: 'referee', nickname: '裁判A',
      venue: { lat: 32.05551, lng: 118.79991, radiusM: 200, confirmed: true }
    }, ref.token);
    assert.equal(created.status, 200);
    const url = '/api/v2/rooms/' + created.data.roomId;
    for (const [i, u] of [p1, p2, p3, p4, p5].entries()) {
      await env.call('POST', url + '/join', { nickname: '队员' + i }, u.token);
    }
    let seq = 0;
    const loc = (u, lat = 32.05551) => env.call('POST', url + '/location', {
      lat, lng: 118.79991, accuracy: 5, sampledAt: env.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02'
    }, u.token);
    for (const u of [p1, p2, p3, p4, p5]) {
      await loc(u);
      await env.call('POST', url + '/ready', { ready: true }, u.token);
    }
    const started = await env.call('POST', url + '/start', {}, ref.token);
    assert.equal(started.status, 200);
    const matchId = started.data.match.id;
    const mice = started.data.roster.filter(r => r.role === 'mouse').map(r => users.find(u => u.id === r.id));
    assert.equal(mice.length, 4);
    assert.equal(started.data.match.target, 3); // ceil(4 * 0.6) = 3

    // 2 mice leave -> remaining 2 mice -> target proportionally recalculated to ceil(2 * 0.6) = 2, targetMouseCount = 2
    await env.call('POST', url + '/leave', {}, mice[3].token);
    await env.call('POST', url + '/leave', {}, mice[2].token);
    const afterLeave = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(afterLeave.match.targetMouseCount, 2);
    assert.equal(afterLeave.match.target, 2);

    // SOS + outsideIds exposed to referee (and not to regular player), and /sos/resolve clears it
    const sosCmd = crypto.randomUUID();
    await env.call('POST', url + '/sos', { matchId, commandId: sosCmd }, mice[0].token);
    env.advanceNow(30000);
    await loc(mice[1], 32.0579); // ~265m from center -> 65m (>50m) outside 200m radius within speed limit
    const refView = (await env.call('GET', url, undefined, ref.token)).data;
    assert.equal(refView.helpRequests[mice[0].id].id, sosCmd);
    assert.ok(refView.outsideIds.includes(mice[1].id));
    assert.equal(refView.allPositions.find(p => p.id === mice[1].id).outside, true);
    const playerView = (await env.call('GET', url, undefined, mice[0].token)).data;
    assert.equal(playerView.helpRequests, undefined);
    assert.equal(playerView.outsideIds, undefined);

    const resolveRes = await env.call('POST', url + '/sos/resolve', {
      matchId, playerId: mice[0].id, requestId: sosCmd, commandId: crypto.randomUUID()
    }, ref.token);
    assert.equal(resolveRes.status, 200);
    assert.equal((await env.call('GET', url, undefined, ref.token)).data.helpRequests[mice[0].id], undefined);

    // Finish match, then verify non-owner refereeId in match_results can read scope='all' tracks
    await env.call('POST', url + '/finish', { matchId, commandId: crypto.randomUUID() }, ref.token);
    const tracksLib = require('./tracks');
    const fakeRefId = crypto.randomUUID();
    await env.ctx.store.query(
      `UPDATE match_results SET result = jsonb_set(result, '{refereeId}', to_jsonb($2::text)) WHERE match_id=$1`,
      [matchId, fakeRefId]
    );
    const refTracks = await tracksLib.read(env.ctx.store, matchId, fakeRefId, 'all', env.getNow());
    assert.equal(refTracks.canExportAll, true);
    assert.ok(refTracks.players.length >= 3);
  } finally {
    await env.cleanup();
  }
});
