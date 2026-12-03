const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { createServer } = require('./server');

test('long-match location-v2 extends maxUntil from endsAt while keeping 15m default', async () => {
  let now = 100000, change = null, timers = new Map(), serial = 0;
  const wx = {
    getStorageSync: k => ({ v2UserId: 'me', v2Token: 'tok', v2SampleSeq: 0 })[k],
    setStorageSync: () => {},
    onLocationChange: f => { change = f; },
    offLocationChange: () => { change = null; },
    stopLocationUpdate: () => {},
    startLocationUpdate: () => {},
    startLocationUpdateBackground: o => o.success?.({ errMsg: 'ok' }),
    getLocation: () => {}
  };
  const api = { location: async () => ({ accepted: true }), room: async () => ({}) };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../utils/location-v2.js'), 'utf8'), {
    module: mod,
    require: k => k === './config' ? {} : api,
    wx,
    Date: { now: () => now },
    Number,
    Promise,
    Error,
    setInterval: f => { const id = ++serial; timers.set(id, f); return id; },
    clearInterval: id => timers.delete(id),
    setTimeout: () => 1,
    clearTimeout: () => {}
  });
  const endsAt = now + 45 * 60 * 1000;
  mod.exports.start('r1', () => {}, { matchId: 'm1', match: { id: 'm1', phase: 'CHASING', myStatus: 'active', endsAt }, background: true, isLiveConnected: () => true });
  now += 20 * 60 * 1000;
  [...timers.values()].forEach(f => f());
  assert.equal(mod.exports.status().running, true, 'must keep tracking at minute 20 during a 45m match');
  mod.exports.syncMatch({ roomId: 'r1', viewerId: 'me', version: 2, match: { id: 'm1', phase: 'CHASING', myStatus: 'active', endsAt: endsAt + 10 * 60 * 1000 } });
  now = endsAt + 60 * 1000;
  [...timers.values()].forEach(f => f());
  assert.equal(mod.exports.status().running, true, 'extended endsAt must also extend tracking window');
  mod.exports.stop();
});

test('room-live accepts pure referee match snapshots without dropping socket', () => {
  const roomLive = require('../../utils/room-live');
  let socketObj, dropped = 0, received = 0;
  const wx = {
    getStorageSync: k => k === 'v2UserId' ? 'ref-1' : 'tok',
    connectSocket: () => {
      socketObj = {
        onOpen: () => {},
        onMessage: fn => { socketObj._onMessage = fn; },
        onClose: () => {},
        onError: () => {},
        close: () => {}
      };
      return socketObj;
    }
  };
  const page = {
    ...roomLive.create({ config: { mode: 'local', baseUrl: 'http://127.0.0.1:4000' } }, wx),
    active: true,
    data: { roomId: 'room-1' },
    setData: () => {},
    receiveSnapshot: () => { received++; },
    startPolling: () => {},
    poll: () => {}
  };
  const origDrop = page.socketDropped.bind(page);
  page.socketDropped = task => { dropped++; return origDrop(task); };
  page.startSocket();
  socketObj._onMessage({
    data: JSON.stringify({
      type: 'SNAPSHOT',
      payload: {
        viewerId: 'ref-1',
        roster: [{ id: 'ref-1', isReferee: true, role: 'referee', status: 'left' }],
        match: { id: 'm1', phase: 'CHASING', myRole: 'referee', myStatus: 'left' }
      }
    })
  });
  assert.equal(dropped, 0);
  assert.equal(received, 1);
});

test('remove ruling, allowLateJoin toggle, referee roster status, session cache, and rate limits work end-to-end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catmouse-p2-'));
  let now = Date.now();
  const ctx = await createServer({
    env: { NODE_ENV: 'test', ENABLE_LOCAL_TEST_IDENTITIES: 'true', HOST: '127.0.0.1', DATA_DIR: dir, MAX_ROOMS_PER_USER: '3' },
    now: () => now
  });
  ctx.server.listen(0, '127.0.0.1');
  await new Promise(r => ctx.server.once('listening', r));
  const base = 'http://127.0.0.1:' + ctx.server.address().port;
  const call = async (method, url, body, token) => {
    const r = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: r.status, data: await r.json() };
  };
  try {
    // 1. Create sessions and test sessionCache + invalidation on logout
    const ref = (await call('POST', '/api/v2/session/test', {})).data;
    const cat = (await call('POST', '/api/v2/session/test', {})).data;
    const m1 = (await call('POST', '/api/v2/session/test', {})).data;
    const m2 = (await call('POST', '/api/v2/session/test', {})).data;
    const outsider = (await call('POST', '/api/v2/session/test', {})).data;
    const tempUser = (await call('POST', '/api/v2/session/test', {})).data;
    assert.equal(await ctx.store.session(tempUser.token), tempUser.id);
    assert.equal(await ctx.store.session(tempUser.token), tempUser.id); // cache hit
    await call('POST', '/api/v2/session/logout', {}, tempUser.token);
    assert.equal(await ctx.store.session(tempUser.token), null);

    // 2. Per-actor room cap (maxRoomsPerUser=3) + idempotent retry still succeeds
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const r1Cmd = crypto.randomUUID();
    const extraOwner = (await call('POST', '/api/v2/session/test', {})).data;
    const firstRoom = await call('POST', '/api/v2/rooms', { commandId: r1Cmd, total: 2, nickname: 'o', venue }, extraOwner.token);
    assert.equal(firstRoom.status, 200);
    // Same commandId retries even after count check happens only on new creations
    const retryFirst = await call('POST', '/api/v2/rooms', { commandId: r1Cmd, total: 2, nickname: 'o', venue }, extraOwner.token);
    assert.equal(retryFirst.status, 200);
    assert.equal(retryFirst.data.roomId, firstRoom.data.roomId);
    assert.equal((await call('POST', '/api/v2/rooms', { total: 2, nickname: 'o', venue }, extraOwner.token)).status, 200);
    assert.equal((await call('POST', '/api/v2/rooms', { total: 2, nickname: 'o', venue }, extraOwner.token)).status, 200);
    const overLimit = await call('POST', '/api/v2/rooms', { total: 2, nickname: 'o', venue }, extraOwner.token);
    assert.equal(overLimit.status, 400);
    assert.equal(overLimit.data.error, 'ROOM_LIMIT_REACHED');

    // 3. Referee mode room + allowLateJoin=false + signal loss and explicit remove ruling
    const created = (await call('POST', '/api/v2/rooms', { total: 3, cats: 1, mice: 2, nickname: '裁判长', hostMode: 'referee', venue }, ref.token)).data;
    const roomUrl = '/api/v2/rooms/' + created.roomId;
    for (const [u, nick] of [[cat, '猫'], [m1, '鼠1'], [m2, '鼠2']]) {
      assert.equal((await call('POST', roomUrl + '/join', { nickname: nick }, u.token)).status, 200);
    }
    const lobbySnap = (await call('GET', roomUrl, undefined, ref.token)).data;
    const setRes = await call('PUT', roomUrl + '/settings', { commandId: crypto.randomUUID(), expectedVersion: lobbySnap.version, allowLateJoin: false }, ref.token);
    assert.equal(setRes.status, 200);
    let seq = 0;
    const loc = u => call('POST', roomUrl + '/location', { lat: 32, lng: 118, accuracy: 5, sampledAt: now, sampleSeq: ++seq, coordinateSystem: 'gcj02' }, u.token);
    for (const u of [cat, m1, m2]) {
      await loc(u);
      await call('POST', roomUrl + '/ready', { ready: true }, u.token);
    }
    const started = (await call('POST', roomUrl + '/start', {}, ref.token)).data;
    const refEntry = started.roster.find(p => p.id === ref.id);
    assert.equal(refEntry.role, 'referee');
    assert.equal(refEntry.status, 'left');
    assert.equal(started.match.myRole, 'referee');
    assert.equal(started.match.myStatus, 'left');

    // Late join is blocked
    const lateBlocked = await call('POST', roomUrl + '/join', { nickname: '想补入' }, outsider.token);
    assert.equal(lateBlocked.status, 400);
    assert.equal(lateBlocked.data.error, 'LATE_JOIN_DISABLED');
    const inviteRes = await call('GET', roomUrl + '/invite', undefined, ref.token);
    assert.equal(inviteRes.data.canNewPlayerJoin, false);

    // Advance into CHASING, then test 3-tier disconnect handling
    const tokensById = { [cat.id]: cat, [m1.id]: m1, [m2.id]: m2 };
    const miceIds = started.roster.filter(p => p.role === 'mouse').map(p => p.id);
    const catId = started.roster.find(p => p.role === 'cat').id;
    const onlineMouse = tokensById[miceIds[0]];
    const onlineCat = tokensById[catId];
    const onlineUsers = [onlineCat, onlineMouse];
    const offlineId = miceIds[1];
    while (now < started.match.endsAt) {
      now = Math.min(started.match.endsAt, now + 25000);
      for (const u of [cat, m1, m2]) await loc(u);
    }
    assert.equal((await call('GET', roomUrl, undefined, ref.token)).data.match.phase, 'CHASING');

    // Tier 1: Only 1 of 2 mice goes silent for 36s -> match MUST stay CHASING and notify host
    for (let s = 0; s < 2; s++) {
      now += 18000;
      for (const u of onlineUsers) await loc(u);
    }
    const tier1Snap = (await call('GET', roomUrl, undefined, ref.token)).data;
    assert.equal(tier1Snap.match.phase, 'CHASING');
    assert.ok(tier1Snap.notices?.some(n => n.kind === 'host_signal'));

    // Even a whole team losing signal must not change the score or stop the clock.
    now += 36000;
    await loc(onlineCat);
    const silent = (await call('GET', roomUrl, undefined, ref.token)).data;
    assert.equal(silent.match.phase, 'CHASING');
    assert.equal(silent.match.pauseReason, null);
    for (let step = 0; step < 9; step++) {
      now += 25000;
      for (const u of onlineUsers) await loc(u);
    }
    const held = (await call('GET', roomUrl, undefined, ref.token)).data;
    assert.equal(held.match.phase, 'CHASING');
    assert.equal(held.match.endsAt, silent.match.endsAt);
    assert.equal(held.roster.find(p => p.id === offlineId).status, 'active');
    assert.equal(held.match.targetMouseCount, 2);
    assert.equal(held.match.target, silent.match.target);
    const manual = await call('POST', roomUrl + '/ruling', {
      commandId: crypto.randomUUID(), matchId: started.match.id, playerId: offlineId, action: 'remove'
    }, ref.token);
    assert.equal(manual.status, 200);
    assert.equal(manual.data.match.targetMouseCount, 1);
    assert.equal(manual.data.match.target, 1);

    // Manual remove ruling on the last mouse cleanly settles the match and prunes left mice from next-round roster
    const removed = await call('POST', roomUrl + '/ruling', { commandId: crypto.randomUUID(), matchId: started.match.id, playerId: miceIds[0], action: 'remove' }, ref.token);
    assert.equal(removed.status, 200);
    assert.equal(removed.data.match.phase, 'CANCELLED');
    assert.equal(removed.data.match.reason, 'no_active_mice');
    assert.equal(removed.data.roster.some(p => p.id === miceIds[0]), false);

    // 4. Rate limit on POST /ready or GET /rooms/:id -> 429 after threshold
    let limited = false;
    for (let i = 0; i < 35; i++) {
      const r = await call('POST', roomUrl + '/pause', { reason: 'referee' }, ref.token);
      if (r.status === 429) { limited = true; assert.equal(r.data.error, 'RATE_LIMITED'); break; }
    }
    assert.equal(limited, true, 'pause endpoint must enforce rate limit');

    // 5. purgeExpired cleans up old commands and operation_commands
    const oldTs = now - 8 * 86400000;
    await ctx.store.query('INSERT INTO operation_commands VALUES ($1,$2,$3,$4,$5,$6)', ['old-scope', cat.id, crypto.randomUUID(), 'd', '{}', oldTs]);
    await ctx.store.query('INSERT INTO commands VALUES ($1,$2,$3,$4,$5)', [started.match.id, cat.id, crypto.randomUUID(), '{}', oldTs]);
    await ctx.store.purgeExpired(now);
    const remOp = await ctx.store.query("SELECT 1 FROM operation_commands WHERE scope='old-scope'");
    const remCmd = await ctx.store.query('SELECT 1 FROM commands WHERE created_at<=$1', [oldTs]);
    assert.equal(remOp.rows.length, 0);
    assert.equal(remCmd.rows.length, 0);
  } finally {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('early start, single-player outside tolerance, 20s capture window, and emergency pause immunity work end-to-end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catmouse-ux-'));
  let now = Date.now();
  const ctx = await createServer({
    env: { NODE_ENV: 'test', ENABLE_LOCAL_TEST_IDENTITIES: 'true', DATA_DIR: dir },
    now: () => now
  });
  ctx.server.listen(0, '127.0.0.1');
  await new Promise(r => ctx.server.once('listening', r));
  const port = ctx.server.address().port;
  const call = async (method, urlPath, body, token) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    const host = (await call('POST', '/api/v2/session/test', {})).data;
    const p2 = (await call('POST', '/api/v2/session/test', {})).data;
    const p3 = (await call('POST', '/api/v2/session/test', {})).data;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const created = (await call('POST', '/api/v2/rooms', { total: 4, cats: 1, mice: 3, nickname: '房主', venue }, host.token)).data;
    const roomUrl = '/api/v2/rooms/' + created.roomId;
    await call('POST', roomUrl + '/join', { nickname: '队员2' }, p2.token);
    await call('POST', roomUrl + '/join', { nickname: '队员3' }, p3.token);

    let seq = 0;
    const loc = (u, lat = 32, lng = 118, accuracy = 10) => call('POST', roomUrl + '/location', { lat, lng, accuracy, sampledAt: now, sampleSeq: ++seq, coordinateSystem: 'gcj02' }, u.token);
    await loc(host); await call('POST', roomUrl + '/ready', { ready: true }, host.token);
    await loc(p2); await call('POST', roomUrl + '/ready', { ready: true }, p2.token);

    // Early start with 2 ready out of 3 joined (target capacity 4) -> p3 starts joining!
    const started = await call('POST', roomUrl + '/start', {}, host.token);
    assert.equal(started.status, 200);
    assert.equal(started.data.roster.find(p => p.id === p3.id).status, 'joining');
    const p3Ready = await loc(p3);
    assert.equal(p3Ready.status, 200);

    // Advance into CHASING
    while (now < started.data.match.endsAt) {
      now = Math.min(started.data.match.endsAt, now + 20000);
      for (const u of [host, p2, p3]) await loc(u);
    }
    const chasingSnap = (await call('GET', roomUrl, undefined, host.token)).data;
    assert.equal(chasingSnap.match.phase, 'CHASING');

    // One of 2 mice stepping >50m outside for 10s+ must NOT pause whole match, but alerts host
    const mice = chasingSnap.roster.filter(p => p.role === 'mouse').map(p => [host, p2, p3].find(u => u.id === p.id));
    const cat = chasingSnap.roster.filter(p => p.role === 'cat').map(p => [host, p2, p3].find(u => u.id === p.id))[0];
    const strayMouse = mice[1];
    for (const latStep of [32.001, 32.002]) {
      now += 5000;
      await loc(cat);
      await loc(mice[0]);
      await loc(strayMouse, latStep, 118);
    }
    for (let s = 0; s < 3; s++) {
      now += 5000;
      await loc(cat);
      await loc(mice[0]);
      const outRes = await loc(strayMouse, 32.0028, 118);
      assert.equal(outRes.data.warning, 'OUTSIDE_VENUE');
    }
    const afterStray = (await call('GET', roomUrl, undefined, host.token)).data;
    assert.equal(afterStray.match.phase, 'CHASING');
    assert.ok(afterStray.notices?.some(n => n.kind === 'host_boundary'));

    // A valid QR does not authorize use of a stale or distant position.
    for (const latStep of [32.0018, 32.0008, 32]) {
      now += 5000;
      await loc(cat);
      await loc(mice[0]);
      await loc(strayMouse, latStep, 118);
    }
    const tokRes = await call('POST', roomUrl + '/token', {}, mice[0].token);
    assert.equal(tokRes.status, 200);
    const tryCapture = () => call('POST', roomUrl + '/capture', {
      commandId: crypto.randomUUID(), matchId: chasingSnap.match.id, token: tokRes.data.token
    }, cat.token);
    now += 20001;
    assert.equal((await tryCapture()).data.error, 'LOCATION_REQUIRED');
    await loc(cat);
    await loc(mice[0], 32.00054, 118); // approximately 60 m
    assert.equal((await tryCapture()).data.error, 'LOCATION_REQUIRED');
    now += 1000;
    await loc(cat);
    await loc(mice[0]);
    now += 20000; // inclusive cutoff; neither rejection consumed the 45s token
    const cap = await call('POST', roomUrl + '/capture', { commandId: crypto.randomUUID(), matchId: chasingSnap.match.id, token: tokRes.data.token }, cat.token);
    assert.equal(cap.status, 200);

    await call('POST', roomUrl + '/pause', { reason: 'emergency' }, strayMouse.token);
    now += 650000;
    const afterEmergency = (await call('GET', roomUrl, undefined, host.token)).data;
    assert.equal(afterEmergency.match.phase, 'PAUSED');
    assert.equal(afterEmergency.match.pauseReason, 'emergency');
  } finally {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('revived player GPS unblock, needsTick idle silence, and lateJoin excluding left mice work cleanly', async () => {
  // 1. location-v2.js unblocks tracking when a newer eligible snapshot revives a captured player
  let now = 100000, callbacks = [];
  const wx = {
    getStorageSync: k => ({ v2UserId: 'm1', v2Token: 'tok', v2SampleSeq: 0 })[k],
    setStorageSync: () => {},
    onLocationChange: f => callbacks.push(f),
    offLocationChange: () => {},
    stopLocationUpdate: () => {},
    startLocationUpdate: () => {},
    startLocationUpdateBackground: o => o.success?.({ errMsg: 'ok' }),
    getLocation: () => {}
  };
  const api = { location: async () => ({ accepted: true }), room: async () => ({}) };
  const mod = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../utils/location-v2.js'), 'utf8'), {
    module: mod, require: k => k === './config' ? {} : api, wx,
    Date: { now: () => now }, Number, Promise, Error,
    setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {}
  });
  const mActive = { id: 'm1', phase: 'CHASING', myStatus: 'active', endsAt: now + 300000 };
  assert.equal(mod.exports.start('r1', () => {}, { matchId: 'm1', match: mActive, background: true }), true);
  mod.exports.syncMatch({ roomId: 'r1', viewerId: 'm1', version: 4, match: { ...mActive, myStatus: 'captured' } });
  assert.equal(mod.exports.status().running, false);
  // Stale start without newer eligible syncMatch still stays blocked
  assert.equal(mod.exports.start('r1', () => {}, { matchId: 'm1', match: mActive, background: true }), false);
  // Newer revived snapshot (version 5, active) clears blockedKey and lets start() resume
  mod.exports.syncMatch({ roomId: 'r1', viewerId: 'm1', version: 5, match: mActive });
  assert.equal(mod.exports.start('r1', () => {}, { matchId: 'm1', match: mActive, background: true }), true);
  mod.exports.stop();

  // 2. Backend needsTick avoids DB lock storm between 20s alert and 180s drop, and admitMember skips left mice
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catmouse-fix5-'));
  let srvNow = Math.floor(Date.now() / 10000) * 10000;
  const ctx = await createServer({
    env: { NODE_ENV: 'test', ENABLE_LOCAL_TEST_IDENTITIES: 'true', DATA_DIR: dir },
    now: () => srvNow
  });
  ctx.server.listen(0, '127.0.0.1');
  await new Promise(r => ctx.server.once('listening', r));
  const port = ctx.server.address().port;
  const call = async (method, urlPath, body, token) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
  };
  try {
    const users = [];
    for (let i = 0; i < 4; i++) users.push((await call('POST', '/api/v2/session/test', {})).data);
    const [host, p2, p3, lateUser] = users;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const created = (await call('POST', '/api/v2/rooms', { total: 3, cats: 1, mice: 2, nickname: '房主', venue }, host.token)).data;
    const roomUrl = '/api/v2/rooms/' + created.roomId;
    await call('POST', roomUrl + '/join', { nickname: '鼠A' }, p2.token);
    await call('POST', roomUrl + '/join', { nickname: '鼠B' }, p3.token);
    let seq = 0;
    const loc = u => call('POST', roomUrl + '/location', { lat: 32, lng: 118, accuracy: 5, sampledAt: srvNow, sampleSeq: ++seq, coordinateSystem: 'gcj02' }, u.token);
    for (const u of [host, p2, p3]) {
      await loc(u);
      await call('POST', roomUrl + '/ready', { ready: true }, u.token);
    }
    const started = (await call('POST', roomUrl + '/start', {}, host.token)).data;
    while (srvNow < started.match.endsAt) {
      srvNow = Math.min(started.match.endsAt, srvNow + 20000);
      for (const u of [host, p2, p3]) await loc(u);
    }
    const mice = (await call('GET', roomUrl, undefined, host.token)).data.roster.filter(p => p.role === 'mouse').map(p => [host, p2, p3].find(u => u.id === p.id));
    // Leave one mouse -> then lateUser joins -> targetMouseCount must NOT include the left mouse!
    await call('POST', roomUrl + '/leave', {}, mice[1].token);
    await call('POST', roomUrl + '/join', { nickname: '补入' }, lateUser.token);
    const snapAfterJoin = (await call('GET', roomUrl, undefined, host.token)).data;
    assert.ok(snapAfterJoin.match.targetMouseCount <= 2, 'left mouse must not inflate targetMouseCount on late join');
    // Let mice[0] go silent 21s -> tick emits host_signal -> needsTick immediately afterward must be false (no 1s lock storm)
    srvNow += 21000;
    await loc(host);
    srvNow += 2000;
    const roomRow = await ctx.store.room(created.roomId);
    assert.equal(ctx.service.needsTick(roomRow), false, 'needsTick must stay false right after host_signal cooldown');
  } finally {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('batch 4 hardening: 401 race, requesting permission hide, toggleReady cancel, delayed lobby target, referee/rule left mice, captured leave, ws canonical roomId', async () => {
  // 1. v2.js concurrent-401 returns UNAUTHENTICATED (not STALE_SESSION), while account switch still returns STALE_SESSION
  {
    const callbacks = [], storage = new Map([['v2Token', 'tok-1'], ['v2UserId', 'u-1']]);
    const wx = {
      getStorageSync: k => storage.get(k) || '',
      setStorageSync: (k, v) => storage.set(k, v),
      removeStorageSync: k => storage.delete(k),
      request: o => callbacks.push(o)
    };
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../utils/v2.js'), 'utf8'), {
      module: mod, require: () => ({ mode: 'local', baseUrl: 'http://localhost' }), wx, Promise, Error, encodeURIComponent
    });
    const req1 = mod.exports.room('r1');
    const req2 = mod.exports.room('r1');
    callbacks[0].success({ statusCode: 401, data: { error: 'UNAUTHENTICATED' } });
    await assert.rejects(req1, e => e.code === 'UNAUTHENTICATED');
    assert.equal(storage.get('v2Token'), undefined);
    // req2 arrives concurrently (even with 200 or 401) after req1 cleared storage -> UNAUTHENTICATED, not STALE_SESSION
    callbacks[1].success({ statusCode: 401, data: { error: 'UNAUTHENTICATED' } });
    await assert.rejects(req2, e => e.code === 'UNAUTHENTICATED');
    // Account switch in flight -> still STALE_SESSION
    storage.set('v2Token', 'tok-a'); storage.set('v2UserId', 'u-a');
    const req3 = mod.exports.room('r1');
    storage.set('v2Token', 'tok-b'); storage.set('v2UserId', 'u-b');
    callbacks[2].success({ statusCode: 401, data: { error: 'UNAUTHENTICATED' } });
    await assert.rejects(req3, e => e.code === 'STALE_SESSION');
    assert.equal(storage.get('v2Token'), 'tok-b');
  }

  // 2. location-v2.js mode==='requesting' survives setForeground(false) without halting
  {
    let halted = null, authCb = null;
    const wx = {
      getStorageSync: k => ({ v2UserId: 'm1', v2Token: 'tok', v2SampleSeq: 0 })[k],
      setStorageSync: () => {},
      onLocationChange: () => {},
      offLocationChange: () => {},
      stopLocationUpdate: () => {},
      startLocationUpdate: () => {},
      startLocationUpdateBackground: o => o.success?.({ errMsg: 'ok' }),
      authorize: o => { authCb = o; },
      getLocation: () => {}
    };
    const mod = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../utils/location-v2.js'), 'utf8'), {
      module: mod, require: k => k === './config' ? {} : { location: async () => ({ accepted: true }), room: async () => ({}) }, wx,
      Date: { now: () => 100000 }, Number, Promise, Error,
      setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {}
    });
    const mActive = { id: 'm1', phase: 'CHASING', myStatus: 'active', endsAt: 400000 };
    assert.equal(mod.exports.start('r1', () => {}, {
      matchId: 'm1', match: mActive, background: true,
      onStatus: s => { if (s.reason) halted = s.reason; }
    }), true);
    assert.equal(mod.exports.status().mode, 'requesting');
    mod.exports.setForeground(false);
    assert.equal(halted, null, 'permission dialog hide must not halt requesting mode');
    mod.exports.setForeground(true);
    authCb.success();
    authCb.success();
    assert.equal(mod.exports.status().backgroundReady, true);
    mod.exports.stop();
  }

  // 3. room.js toggleReady() cancels ready without requiring location
  {
    let pageDef = null, readyArgs = null, locCalled = 0;
    const apiMock = {
      config: {},
      ready: async (id, val) => { readyArgs = [id, val]; return {}; }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../pages/room/room.js'), 'utf8'), {
      Page: p => { pageDef = p; },
      require: n => {
        if (n.endsWith('/v2')) return apiMock;
        if (n.endsWith('/location-v2')) return { once: () => { locCalled++; return Promise.reject(new Error('GPS_OFF')); } };
        if (n.endsWith('/presentation')) return { metrics: () => ({}), resize: () => ({}), locationSignal: () => ({}) };
        if (n.endsWith('/teams')) return { DEFAULT_TEAM_REC: {}, recommendTeams: () => ({}), validate: () => '', validateTeamTarget: () => '' };
        if (n.endsWith('/venue-catalog')) return { DEFAULT_ID: 'native-gcj02-v1', options: [], get: () => ({ id: 'native-gcj02-v1', label: 'n', src: 's', nativeOnly: true }) };
        if (n.endsWith('/venue-resources')) return { ready: () => true, ensure: async () => {} };
        if (n.endsWith('/venue-geometry')) return { area: () => 1000 };
        if (n.endsWith('/room-live')) return { create: () => ({ startSocket: () => {}, socketDropped: () => {}, scheduleReconnect: () => {} }) };
        return {};
      },
      wx: { setStorageSync: () => {}, getStorageSync: () => '' },
      Math, Number, Date, Promise, Error, JSON, Set, Map, Array, Object, String, Boolean, encodeURIComponent
    });
    const inst = {
      ...pageDef,
      active: true,
      data: { roomId: 'room-1', ready: true, devPreview: false, readyBusy: false, loading: false },
      setData(patch) { Object.assign(this.data, patch); },
      requestLocation: async () => { locCalled++; throw new Error('NO_GPS'); },
      refresh: async () => { this.data.ready = false; }
    };
    await inst.toggleReady();
    assert.equal(locCalled, 0);
    assert.deepEqual(readyArgs, ['room-1', false]);
  }

  // 4. Backend: delayed lobby admission + becomeReferee/rule-change left mice + captured leave + ws canonical roomId
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catmouse-batch4-'));
  let now = Date.now();
  const ctx = await createServer({
    env: { NODE_ENV: 'test', ENABLE_LOCAL_TEST_IDENTITIES: 'true', DATA_DIR: dir },
    now: () => now
  });
  ctx.server.listen(0, '127.0.0.1');
  await new Promise(r => ctx.server.once('listening', r));
  const port = ctx.server.address().port;
  const call = async (method, urlPath, body, token, extraHeaders = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  try {
    const users = [];
    for (let i = 0; i < 6; i++) users.push((await call('POST', '/api/v2/session/test', {})).data);
    const [host, u2, u3, u4, u5, u6] = users;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const created = (await call('POST', '/api/v2/rooms', { total: 6, cats: 3, mice: 3, nickname: '房主', venue }, host.token)).data;
    const roomUrl = '/api/v2/rooms/' + created.roomId;
    for (let i = 1; i < 6; i++) await call('POST', roomUrl + '/join', { nickname: '队员' + i }, users[i].token);
    await call('POST', roomUrl + '/lobby-swap', { playerId: u2.id, targetRole: 'cat' }, host.token);
    await call('POST', roomUrl + '/lobby-swap', { playerId: host.id, targetRole: 'mouse' }, host.token);
    await call('POST', roomUrl + '/lobby-swap', { playerId: u3.id, targetRole: 'mouse' }, host.token);
    await call('POST', roomUrl + '/lobby-swap', { playerId: u4.id, targetRole: 'mouse' }, host.token);

    let seq = 0;
    const loc = u => call('POST', roomUrl + '/location', { lat: 32, lng: 118, accuracy: 5, sampledAt: now, sampleSeq: ++seq, coordinateSystem: 'gcj02' }, u.token);
    // Ready 4 of 6 users (keeping u5/u6 unready -> enter as fromLobby joining), ensuring at least 1 cat & 1 mouse ready
    for (const u of [host, u2, u3, u4]) { await loc(u); await call('POST', roomUrl + '/ready', { ready: true }, u.token); }
    const started = await call('POST', roomUrl + '/start', {}, host.token);
    assert.equal(started.status, 200);
    const unreadyIds = new Set(started.data.roster.filter(p => p.status === 'joining').map(p => p.id));
    assert.equal(unreadyIds.size, 2);

    // Connect WS using 10-char room code and verify canonical ws.roomId push works
    const WebSocket = require('ws');
    const wsSnap = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v2/live?room=${created.code}`, {
        headers: { Authorization: `Bearer ${host.token}` }
      });
      const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('WS timeout')); }, 4000);
      ws.on('message', buf => {
        const msg = JSON.parse(buf.toString());
        if (msg.type === 'SNAPSHOT') {
          clearTimeout(t);
          ws.close();
          resolve(msg.payload);
        }
      });
      ws.on('error', err => { clearTimeout(t); reject(err); });
    });
    assert.equal(wsSnap.roomId, created.roomId);

    // Unready members keep their places beyond the former join deadline.
    for (let s = 0; s < 5; s++) {
      now += 20000;
      for (const u of [host, u2, u3, u4]) await loc(u);
    }
    const afterWait = (await call('GET', roomUrl, undefined, host.token)).data;
    const activeMiceCount = afterWait.roster.filter(p => p.role === 'mouse' && p.status !== 'left').length;
    assert.equal(afterWait.match.targetMouseCount, activeMiceCount, 'pending players must remain counted');

    // Host becomes referee -> cats/mice counts must exclude left participants
    const refSnap = (await call('POST', roomUrl + '/become-referee', {}, host.token)).data;
    assert.equal(refSnap.isReferee, true);
    const liveCats = refSnap.roster.filter(p => p.role === 'cat' && p.status !== 'left').length;
    const liveMice = refSnap.roster.filter(p => p.role === 'mouse' && p.status !== 'left').length;
    assert.equal(refSnap.match.targetMouseCount, liveMice);
    assert.equal(refSnap.rules.cats, liveCats);

    // Pair organizer web desk and verify RULE_CHANGE rejects > liveMice (excluding 'left' mice!)
    const pairRes = (await call('POST', roomUrl + '/organizer/pair', {}, host.token)).data;
    const loginRes = await call('POST', '/api/v2/organizer/login', { code: pairRes.code }, undefined, { 'X-Organizer-Request': '1' });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];
    const orgState = (await call('GET', '/api/v2/organizer/state', undefined, undefined, { Cookie: cookie })).data;
    const invalidRule = await call('POST', '/api/v2/organizer/rule', {
      matchId: refSnap.match.id, commandId: crypto.randomUUID(), expectedSeq: orgState.seq,
      target: liveMice + 1, capturePoints: 1, reason: 'test'
    }, undefined, { 'X-Organizer-Request': '1', Cookie: cookie });
    assert.equal(invalidRule.status, 400);
    assert.equal(invalidRule.data.error, 'INVALID_TARGET');

    // Capture a mouse, have that captured mouse call leave(), confirm captured count stays >=1 and mouse is pruned at round end
    const firstCat = [u2, u3, u4].find(u => refSnap.roster.find(r => r.id === u.id)?.role === 'cat');
    const miceList = [u2, u3, u4].filter(u => refSnap.roster.find(r => r.id === u.id)?.role === 'mouse');
    const tok1 = (await call('POST', roomUrl + '/token', {}, miceList[0].token)).data;
    const cap1 = await call('POST', roomUrl + '/capture', { commandId: crypto.randomUUID(), matchId: refSnap.match.id, token: tok1.token }, firstCat.token);
    assert.equal(cap1.status, 200);
    assert.equal(cap1.data.captured, 1);
    const leftCap = await call('POST', roomUrl + '/leave', {}, miceList[0].token);
    assert.equal(leftCap.status, 200);
    const snapAfterCapLeave = (await call('GET', roomUrl, undefined, host.token)).data;
    assert.equal(snapAfterCapLeave.match.captured, 1, 'captured count preserved after captured player leaves');

    // Finish match by capturing remaining mice or deadline -> captured player who left must be pruned from roster!
    now = snapAfterCapLeave.match.endsAt + 1000;
    const endedSnap = (await call('GET', roomUrl, undefined, host.token)).data;
    assert.equal(endedSnap.match.phase, 'FINISHED');
    assert.equal(endedSnap.roster.some(p => p.id === miceList[0].id), false, 'captured player who left must be pruned on round end');
  } finally {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('batch 5 boundary hardening: antimeridian, border calibration, pilot-0.5 intel needsTick, float sampledAt, extend floor, baseRules restore, ruling access & capture flow/proof', async () => {
  const root = path.resolve(__dirname, '../..');
  assert.deepEqual(
    fs.readFileSync(path.join(root, 'utils/venue-boundary.js')),
    fs.readFileSync(path.join(root, 'cat-mouse-server/shared/venue-boundary.js'))
  );
  const boundary = require('../../utils/venue-boundary');
  const native = require('../../utils/venue-catalog').get('native-gcj02-v1');
  const dlVenue = boundary.normalize({
    lat: 10, lng: 179.9995, confirmed: true, mapId: native.id,
    boundary: [{ lat: 9.999, lng: 179.999 }, { lat: 9.999, lng: -179.999 }, { lat: 10.001, lng: -179.999 }, { lat: 10.001, lng: 179.999 }]
  }, native);
  assert.equal(boundary.outsideDistance(dlVenue, { lat: 10, lng: -179.9995 }), 0);
  const circleOutline = boundary.outline({ lat: 10, lng: 179.9995, radiusM: 500 });
  assert.ok(circleOutline.every(p => Math.abs(p.lng) <= 180));
  assert.ok(boundary.sample(circleOutline).length > 48);

  assert.deepEqual(
    fs.readFileSync(path.join(root, 'utils/geo-registration.js')),
    fs.readFileSync(path.join(root, 'cat-mouse-server/shared/geo-registration.js'))
  );
  const geo = require('../../utils/geo-registration');
  const { fixture } = require('./geo-fixture.cjs');
  const f = fixture(), m0 = geo.compile(f);
  const borderModel = geo.compile({
    ...f,
    points: f.points.map((p, i) => {
      if (p.kind !== 'control' || i !== 0) return p;
      const g = geo.pixelToGeo({ u: 0, v: p.v }, m0);
      return { ...p, u: 0, lat: g.lat, lng: g.lng };
    })
  });
  const hullU0 = borderModel.hull.find(h => h.u === 0);
  const borderGeo = geo.pixelToGeo({ u: 0, v: hullU0.v }, borderModel);
  const projectedBorder = geo.project({ lat: borderGeo.lat, lng: borderGeo.lng }, borderModel, f.imageId);
  assert.ok(projectedBorder && projectedBorder.u >= 0 && projectedBorder.u <= 1);

  {
    const proofMod = { exports: {} };
    let resolveTok;
    const tokenApi = { token: () => new Promise(r => { resolveTok = r; }) };
    const files = new Set();
    const wxMock = {
      env: { USER_DATA_PATH: '/tmp' },
      getFileSystemManager: () => ({ unlinkSync: p => files.delete(p), writeFileSync: p => files.add(p) })
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'utils/capture-proof.js'), 'utf8'), {
      module: proofMod, exports: proofMod.exports, require: () => ({}), wx: wxMock, Date, Number, Error
    });
    const proofPage = {
      ...proofMod.exports.create(tokenApi, wxMock),
      active: true, lifecycle: 1, data: { roomId: 'r1', codeOpen: true, codeError: '', error: '' },
      stopped: 0, stopProof() { this.stopped++; this.data.codeOpen = false; }, setData(p) { Object.assign(this.data, p); }
    };
    const p1 = proofPage.refresh();
    proofPage.lifecycle++;
    proofPage.stopProof();
    const err = new Error('NO_CODE'); err.code = 'TOKEN_UNAVAILABLE';
    const proofPage2 = {
      ...proofMod.exports.create({ token: async () => { throw err; } }, wxMock),
      active: true, lifecycle: 2, data: { roomId: 'r1', codeOpen: true, codeError: '', error: '' },
      stopped: 0, stopProof() { this.stopped++; this.data.codeOpen = false; }, setData(p) { Object.assign(this.data, p); }
    };
    await proofPage2.refresh();
    assert.equal(proofPage2.stopped, 1);
    assert.equal(proofPage2.data.codeError, '', 'TOKEN_UNAVAILABLE must not overwrite codeError after stopProof closes sheet');
    resolveTok({ qrPngBase64: 'AA==', expiresAt: Date.now() + 30000, serverTime: Date.now() });
    await p1;
    assert.equal(proofPage.data.image, undefined);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catmouse-batch5-'));
  let now = Math.floor(Date.now() / 10000) * 10000;
  const ctx = await createServer({
    env: { NODE_ENV: 'test', ENABLE_LOCAL_TEST_IDENTITIES: 'true', DATA_DIR: dir },
    now: () => now
  });
  ctx.server.listen(0, '127.0.0.1');
  await new Promise(r => ctx.server.once('listening', r));
  const port = ctx.server.address().port;
  const call = async (method, urlPath, body, token, extra = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  try {
    const users = [];
    for (let i = 0; i < 4; i++) users.push((await call('POST', '/api/v2/session/test', {})).data);
    const [host, u2, u3, u4] = users;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const created = (await call('POST', '/api/v2/rooms', { total: 4, cats: 1, mice: 3, chaseMinutes: 1, nickname: '房主', venue }, host.token)).data;
    const roomUrl = '/api/v2/rooms/' + created.roomId;
    await call('POST', roomUrl + '/join', { nickname: 'B' }, u2.token);
    await call('POST', roomUrl + '/join', { nickname: 'C' }, u3.token);
    const roomRowInit = (await call('GET', roomUrl, undefined, host.token)).data;
    if (roomRowInit.lobbyRoles[host.id] !== 'cat') {
      const otherCat = [u2.id, u3.id].find(id => roomRowInit.lobbyRoles[id] === 'cat');
      if (otherCat) await call('POST', roomUrl + '/lobby-swap', { playerA: host.id, playerB: otherCat }, host.token);
      else await call('POST', roomUrl + '/lobby-swap', { playerId: host.id, targetRole: 'cat' }, host.token);
    }

    const rowForPair = (await call('GET', roomUrl, undefined, host.token)).data;
    const pairHost = (await call('POST', roomUrl + '/organizer/pair', {}, host.token)).data;
    const loginHost = await call('POST', '/api/v2/organizer/login', { code: pairHost.code }, undefined, { 'X-Organizer-Request': '1' });
    const hostCookie = loginHost.headers.get('set-cookie').split(';')[0];
    await call('PUT', '/api/v2/organizer/referee', {
      playerId: u2.id, enabled: true, expectedVersion: rowForPair.version, commandId: crypto.randomUUID()
    }, undefined, { 'X-Organizer-Request': '1', Cookie: hostCookie });

    let seq = 0;
    const loc = (u, extra = {}) => call('POST', roomUrl + '/location', { lat: 32, lng: 118, accuracy: 5, sampledAt: now, sampleSeq: ++seq, coordinateSystem: 'gcj02', ...extra }, u.token);
    for (const u of [host, u2]) { await loc(u); await call('POST', roomUrl + '/ready', { ready: true }, u.token); }
    const started = (await call('POST', roomUrl + '/start', {}, host.token)).data;
    assert.equal(started.rules.total, 3);
    await loc(u3, { matchId: started.match.id });
    for (let s = 0; s < 3; s++) { now += 20000; for (const u of [host, u2, u3]) await loc(u, { matchId: started.match.id }); }

    const fracRes = await loc(host, { sampledAt: now + 0.5, matchId: started.match.id });
    assert.equal(fracRes.status, 400);
    assert.equal(fracRes.data.error, 'INVALID_LOCATION');

    now += 15000;
    for (const u of [host, u2, u3]) await loc(u, { matchId: started.match.id });
    now += 5000;
    const rAfter = await ctx.store.room(created.roomId);
    assert.equal(ctx.service.needsTick(rAfter), false, 'pilot-0.5 chasing must not trigger intelBucket needsTick DB storm');

    const WebSocket = require('ws');
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v2/live?room=${created.code}`, {
      headers: { Authorization: `Bearer ${host.token}` }
    });
    const pushedSnap = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('WS timeout')), 4000);
      ws.on('message', async buf => {
        const msg = JSON.parse(buf.toString());
        if (msg.type === 'CONNECTED') {
          await call('POST', `/api/v2/rooms/${created.code}/broadcast`, { commandId: crypto.randomUUID(), matchId: started.match.id, preset: 'gather' }, host.token);
        } else if (msg.type === 'SNAPSHOT' && msg.payload.match?.announcement) {
          clearTimeout(t);
          ws.close();
          resolve(msg.payload);
        }
      });
      ws.on('error', err => { clearTimeout(t); reject(err); });
    });
    assert.ok(pushedSnap.match.announcement);

    const remRes = await call('POST', roomUrl + '/ruling', { matchId: started.match.id, playerId: u2.id, action: 'remove', commandId: crypto.randomUUID() }, host.token);
    assert.equal(remRes.status, 200);
    const rowCheck = await ctx.store.room(created.roomId);
    assert.equal((rowCheck.state.referees || []).includes(u2.id), false);

    let curSnap = (await call('GET', roomUrl, undefined, host.token)).data;
    while (!['FINISHED', 'CANCELLED'].includes(curSnap.match.phase) && curSnap.match.endsAt - now > 4000) {
      now += Math.min(18000, curSnap.match.endsAt - now - 4000);
      for (const u of [host, u3]) await loc(u, { matchId: started.match.id });
      curSnap = (await call('GET', roomUrl, undefined, host.token)).data;
    }
    const beforeRem = curSnap.match.endsAt - now;
    assert.ok(beforeRem > 0 && beforeRem < 10000);
    const shortened = (await call('POST', roomUrl + '/extend', { commandId: crypto.randomUUID(), matchId: started.match.id, minutes: -2 }, host.token)).data;
    assert.ok(shortened.match, JSON.stringify(shortened));
    assert.ok(shortened.match.endsAt - now <= beforeRem, 'negative extendTime must never increase remaining time');
    now = shortened.match.endsAt + 1000;

    const finSnap = (await call('GET', roomUrl, undefined, host.token)).data;
    assert.ok(['FINISHED', 'CANCELLED'].includes(finSnap.match.phase));
    assert.equal(finSnap.rules.total, 4, 'baseRules capacity must restore after round ends');
    const joinU4 = await call('POST', roomUrl + '/join', { nickname: 'D' }, u4.token);
    assert.equal(joinU4.status, 200);
  } finally {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('batch 6 audit hardening: qrcode TOKEN_UNAVAILABLE, board headingTip 64-step, lobby no auto-bootstrap, owner desk preserved on drop, report becomeReferee reconciliation, already-paused quota', async () => {
  const root = path.resolve(__dirname, '../..');
  // 1. board-pieces headingTip uses 64-step circle accurately (270 deg -> West, index 48)
  {
    const bp = require('../../utils/board-pieces');
    const fog = require('../../utils/vision-fog');
    const mine = { id: 'me', lat: 32, lng: 118, accuracy: 5, receivedAt: 10000 };
    const snap = {
      serverTime: 10000, venue: { lat: 32, lng: 118 },
      roster: [{ id: 'me', nickname: '我', role: 'cat', status: 'active' }],
      visiblePositions: [mine],
      match: { id: 'm1', phase: 'CHASING', myRole: 'cat', myStatus: 'active' }
    };
    const scene = bp.scene(snap, 'me', { accuracy: 5, at: Date.now(), accepted: true, heading: 270 }, null, new Map());
    const expectedTip = fog.circle(mine, 8)[48];
    assert.ok(Math.abs(scene.headingTip.lat - expectedTip.lat) < 1e-9 && Math.abs(scene.headingTip.lng - expectedTip.lng) < 1e-9);
  }

  // 2. qrcode.js shows error instead of freezing on TOKEN_UNAVAILABLE
  {
    let def;
    const files = new Set();
    const err = new Error('NOT_CHASING'); err.code = 'TOKEN_UNAVAILABLE';
    const wxMock = {
      env: { USER_DATA_PATH: '/tmp' },
      getFileSystemManager: () => ({ unlinkSync: p => files.delete(p), writeFileSync: p => files.add(p) })
    };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/qrcode/qrcode.js'), 'utf8'), {
      Page: p => { def = p; },
      require: n => n.includes('capture-proof') ? require('../../utils/capture-proof')
        : n.includes('presentation') ? { metrics: () => ({}) }
        : n.includes('location-v2') ? { stop() {}, status: () => ({}) }
        : n.endsWith('/v2') ? { token: async () => { throw err; }, room: async () => ({}) }
        : {},
      wx: wxMock, Date, Number, Math, Error, setInterval: () => 1, clearInterval: () => {}
    });
    const qrPage = { ...def, active: true, lifecycle: 1, data: { roomId: 'r1', image: '', seconds: 0, error: '' }, setData(p) { Object.assign(this.data, p); } };
    await qrPage.refresh();
    assert.match(qrPage.data.error, /无法生成抓捕码/);
    assert.equal(qrPage.active, false);
  }

  // 3. Backend: owner desk preserved when dropped, captured host becomeReferee reconciles report, emergency pause when already paused keeps quota
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catmouse-batch6-'));
  let now = Math.floor(Date.now() / 10000) * 10000;
  const ctx = await createServer({
    env: { NODE_ENV: 'test', ENABLE_LOCAL_TEST_IDENTITIES: 'true', DATA_DIR: dir },
    now: () => now
  });
  ctx.server.listen(0, '127.0.0.1');
  await new Promise(r => ctx.server.once('listening', r));
  const port = ctx.server.address().port;
  const call = async (method, urlPath, body, token, extra = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  try {
    const users = [];
    for (let i = 0; i < 3; i++) users.push((await call('POST', '/api/v2/session/test', {})).data);
    const [host, u2, u3] = users;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const created = (await call('POST', '/api/v2/rooms', { total: 3, cats: 1, mice: 2, chaseMinutes: 1, nickname: '房主', venue }, host.token)).data;
    const roomUrl = '/api/v2/rooms/' + created.roomId;
    await call('POST', roomUrl + '/join', { nickname: 'B' }, u2.token);
    await call('POST', roomUrl + '/join', { nickname: 'C' }, u3.token);
    const rInit = (await call('GET', roomUrl, undefined, host.token)).data;
    if (rInit.lobbyRoles[host.id] !== 'mouse') {
      const mId = [u2.id, u3.id].find(id => rInit.lobbyRoles[id] === 'mouse');
      if (mId) await call('POST', roomUrl + '/lobby-swap', { playerA: host.id, playerB: mId }, host.token);
      else await call('POST', roomUrl + '/lobby-swap', { playerId: host.id, targetRole: 'mouse' }, host.token);
    }

    const pairRes = (await call('POST', roomUrl + '/organizer/pair', {}, host.token)).data;
    const loginRes = await call('POST', '/api/v2/organizer/login', { code: pairRes.code }, undefined, { 'X-Organizer-Request': '1' });
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];

    let seq = 0;
    const loc = u => call('POST', roomUrl + '/location', { lat: 32, lng: 118, accuracy: 5, sampledAt: now, sampleSeq: ++seq, coordinateSystem: 'gcj02' }, u.token);
    for (const u of [host, u2, u3]) { await loc(u); await call('POST', roomUrl + '/ready', { ready: true }, u.token); }
    const started = (await call('POST', roomUrl + '/start', {}, host.token)).data;
    for (let s = 0; s < 3; s++) { now += 20000; for (const u of [host, u2, u3]) await loc(u); }

    const snapChase = (await call('GET', roomUrl, undefined, host.token)).data;
    const catUser = [u2, u3].find(u => snapChase.roster.find(r => r.id === u.id)?.role === 'cat');
    const otherMouse = [u2, u3].find(u => u.id !== catUser.id);

    // Host gets captured, then becomes referee -> report reconciliation must stay true!
    const tokHost = (await call('POST', roomUrl + '/token', {}, host.token)).data;
    const capHost = await call('POST', roomUrl + '/capture', { commandId: crypto.randomUUID(), matchId: started.match.id, token: tokHost.token }, catUser.token);
    assert.equal(capHost.status, 200);
    const refRes = await call('POST', roomUrl + '/become-referee', {}, host.token);
    assert.equal(refRes.status, 200);

    // Host pauses, then otherMouse hits emergency pause while already PAUSED -> does NOT consume otherMouse's quota
    await call('POST', roomUrl + '/pause', { reason: 'host' }, host.token);
    const noopEmerg = await call('POST', roomUrl + '/pause', { reason: 'emergency' }, otherMouse.token);
    assert.equal(noopEmerg.status, 200);
    await loc(catUser); await loc(otherMouse);
    await call('POST', roomUrl + '/resume', {}, host.token);
    const realEmerg = await call('POST', roomUrl + '/pause', { reason: 'emergency' }, otherMouse.token);
    assert.equal(realEmerg.status, 200, 'emergency pause quota must not burn when already PAUSED');

    // Finish match & check organizer-report reconciled === true AND owner desk cookie still valid!
    await call('POST', roomUrl + '/finish', { matchId: started.match.id, commandId: crypto.randomUUID() }, host.token);
    const repRes = (await call('GET', `/api/v2/matches/${started.match.id}/organizer-report`, undefined, host.token)).data;
    assert.equal(repRes.reconciled, true);
    const orgStateAfter = await call('GET', '/api/v2/organizer/state', undefined, undefined, { Cookie: cookie });
    assert.equal(orgStateAfter.status, 200);
  } finally {
    await ctx.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
