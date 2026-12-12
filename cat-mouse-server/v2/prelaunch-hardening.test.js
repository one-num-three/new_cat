const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const WebSocket = require('ws');
const { createServer } = require('./server');
const { Store } = require('./store');
const { Service } = require('./service');
const venueImages = require('../shared/venue-images').concat([require('../shared/native-venue')]);
const qr = require('../shared/qr-protocol');

const ROOT = path.resolve(__dirname, '../..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitUntil(pred, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await pred())) {
    if (Date.now() >= deadline) throw new Error('WAIT_UNTIL_TIMEOUT');
    await sleep(40);
  }
}

async function bootServer(options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catmouse-harden-'));
  let now = options.nowStart || Date.now();
  const env = {
    NODE_ENV: 'test',
    ENABLE_LOCAL_TEST_IDENTITIES: 'true',
    DATA_DIR: dataDir,
    ...options.env
  };
  const ctx = await createServer({ env, now: () => now });
  ctx.server.listen(0, '127.0.0.1');
  await new Promise(resolve => ctx.server.once('listening', resolve));
  const port = ctx.server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;
  return {
    ctx,
    port,
    baseUrl,
    wsUrl,
    getNow: () => now,
    advance: ms => { now += ms; return now; },
    async close() {
      await ctx.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  };
}

async function httpJson(baseUrl, method, urlPath, body, token, extraHeaders = {}) {
  const r = await fetch(baseUrl + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders
    },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { rawText: text }; }
  return { status: r.status, headers: r.headers, data };
}

test('1. Anti-crash & anti-stall: oversized WS frame, aborted upgrade, corrupted room in clock, and half-open frontend WS', async () => {
  const srv = await bootServer({ env: { ALLOWED_ORIGIN: 'https://zxxv26wd7t-4000.cnb.run' } });
  try {
    const host = (await httpJson(srv.baseUrl, 'POST', '/api/v2/session/test', {})).data;
    const p2 = (await httpJson(srv.baseUrl, 'POST', '/api/v2/session/test', {})).data;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const rNormal = (await httpJson(srv.baseUrl, 'POST', '/api/v2/rooms', { total: 2, venue, nickname: '正常房主' }, host.token)).data;
    await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${rNormal.roomId}/join`, { nickname: '正常鼠' }, p2.token);

    let seq = 0;
    for (const u of [host, p2]) {
      await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${rNormal.roomId}/location`, { lat: 32, lng: 118, accuracy: 5, sampledAt: srv.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02' }, u.token);
      await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${rNormal.roomId}/ready`, { ready: true }, u.token);
    }
    const started = await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${rNormal.roomId}/start`, {}, host.token);
    assert.equal(started.status, 200);

    // 1a) Connected WebSocket sends >1024B text payload + invalid binary; process must stay alive!
    const badWs = new WebSocket(`${srv.wsUrl}/api/v2/live?room=${rNormal.roomId}`, {
      headers: { Authorization: `Bearer ${host.token}`, Origin: 'https://zxxv26wd7t-4000.cnb.run' }
    });
    await new Promise((resolve, reject) => { badWs.once('open', resolve); badWs.once('error', reject); });
    const wsClosed = new Promise(resolve => badWs.once('close', resolve));
    badWs.on('error', () => {});
    badWs.send('X'.repeat(4096));
    await wsClosed;

    // 1b) Raw TCP socket opens upgrade and destroys mid-flight (ECONNRESET simulation).
    await new Promise(resolve => {
      const sock = net.connect(srv.port, '127.0.0.1', () => {
        sock.write(`GET /api/v2/live?room=${rNormal.roomId} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nAuthorization: Bearer ${host.token}\r\n\r\n`);
        setTimeout(() => { sock.destroy(); resolve(); }, 10);
      });
      sock.on('error', () => resolve());
    });

    // Server must still serve health and HTTP normally.
    assert.equal((await httpJson(srv.baseUrl, 'GET', '/health')).status, 200);

    // 1c) Corrupt another active room in DB so owner_id is missing/empty members, then advance clock!
    const badRoomId = crypto.randomUUID();
    const corruptState = {
      version: 1,
      rules: { version: 'pilot-0.2', total: 2, cats: 1, mice: 1, hidingMs: 30000, chasingMs: 360000, intelMs: 30000, tokenMs: 15000, pauseBudgetMs: 60000 },
      venue,
      members: [],
      match: { id: crypto.randomUUID(), phase: 'HIDING', endsAt: srv.getNow() + 30000, lastTickAt: srv.getNow(), participants: [{ id: crypto.randomUUID(), role: 'cat', status: 'active' }, { id: crypto.randomUUID(), role: 'mouse', status: 'active' }], target: 1, captured: 0, eventSeq: 0, publicEvents: [], tokens: {}, usedTokens: {}, pauseUsedMs: 0 }
    };
    await srv.ctx.store.query('INSERT INTO rooms VALUES ($1,$2,$3,$4)', [badRoomId, 'DEAD000001', crypto.randomUUID(), JSON.stringify(corruptState)]);

    // Keep players' locations fresh and advance virtual time past hidingMs -> wait real 1.25s so global `clock` runs.
    for (let step = 0; step < 2; step++) {
      srv.advance(30000);
      for (const u of [host, p2]) {
        await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${rNormal.roomId}/location`, { lat: 32, lng: 118, accuracy: 5, sampledAt: srv.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02', matchId: started.data.match.id }, u.token);
      }
    }
    // Wait for `clock` interval (runs every 1000ms) and ensure corrupted room didn't stall normal room.
    await sleep(1250);
    const afterClock = (await httpJson(srv.baseUrl, 'GET', `/api/v2/rooms/${rNormal.roomId}`, undefined, host.token)).data;
    assert.equal(afterClock.match.phase, 'CHASING');

    // 1d) Concurrency race on capture: 2 concurrent requests with different commandIds -> exactly 1 succeeds (match finishes) and 1 fails (NOT_CHASING/ALREADY_CAPTURED).
    const catTok = afterClock.match.myRole === 'cat' ? host.token : p2.token;
    const mouseTok = afterClock.match.myRole === 'cat' ? p2.token : host.token;
    const mProof = (await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${rNormal.roomId}/token`, {}, mouseTok)).data;
    const race = await Promise.all([
      httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${rNormal.roomId}/capture`, { commandId: crypto.randomUUID(), matchId: started.data.match.id, token: mProof.token }, catTok),
      httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${rNormal.roomId}/capture`, { commandId: crypto.randomUUID(), matchId: started.data.match.id, token: mProof.token }, catTok)
    ]);
    assert.equal(race.filter(r => r.status === 200).length, 1);
    assert.equal(race.filter(r => r.status === 400 && ['ALREADY_CAPTURED', 'NOT_CHASING'].includes(r.data.error)).length, 1);

    // 1e) Frontend room-live.js half-open connectTimer watchdog & cleanup.
    let nextTimer = 1, polls = 0, dropped = 0;
    const intervals = new Map(), timeouts = new Map();
    const fakeTask = { onOpen() {}, onMessage() {}, onClose() {}, onError() {}, closeCalled: false, close() { this.closeCalled = true; } };
    const fakeWx = { getStorageSync: () => 'u1', connectSocket: () => fakeTask };
    const live = require('../../utils/room-live').create({ config: { baseUrl: 'https://zxxv26wd7t-4000.cnb.run', wsUrl: 'wss://zxxv26wd7t-4000.cnb.run' } }, fakeWx, {
      setInterval: fn => { const id = nextTimer++; intervals.set(id, fn); return id; },
      clearInterval: id => intervals.delete(id),
      setTimeout: fn => { const id = nextTimer++; timeouts.set(id, () => { timeouts.delete(id); fn(); }); return id; },
      clearTimeout: id => timeouts.delete(id)
    });
    const hostCtx = {
      ...live, active: true, data: { roomId: 'r1' },
      setData() {}, startPolling() {}, poll() { polls++; }, receiveSnapshot() {},
      socketDropped(t) { dropped++; return live.socketDropped.call(this, t); }
    };
    hostCtx.startSocket();
    assert.equal(timeouts.size, 1); // connectTimer active
    const fireConnectTimeout = [...timeouts.values()][0];
    fireConnectTimeout();
    assert.equal(dropped, 1);
    assert.equal(fakeTask.closeCalled, true);
    assert.equal(polls, 1);
    assert.equal(timeouts.size, 1); // reconnectTimer scheduled
    clearTimeout([...timeouts.keys()][0]);
  } finally {
    await srv.close();
  }
});

test('2. Security guardrails: JSON parse/size errors, injection/prototype fields, privilege abuse, WS Origin & rate limits', async () => {
  const srv = await bootServer({ env: { ALLOWED_ORIGIN: 'https://zxxv26wd7t-4000.cnb.run' } });
  try {
    // 2a) Malformed JSON -> 400 INVALID_JSON; >16KB -> 413 PAYLOAD_TOO_LARGE (no HTML leak)
    const badJson = await httpJson(srv.baseUrl, 'POST', '/api/v2/session/test', '{invalid-json');
    assert.equal(badJson.status, 400);
    assert.equal(badJson.data.error, 'INVALID_JSON');

    const huge = await httpJson(srv.baseUrl, 'POST', '/api/v2/session/test', JSON.stringify({ pad: 'a'.repeat(20000) }));
    assert.equal(huge.status, 413);
    assert.equal(huge.data.error, 'PAYLOAD_TOO_LARGE');

    // 2b) Campus NAT Wi-Fi: 60 users behind one X-Forwarded-For IP must NOT trigger 429 on /session/wechat (limit 120)
    const natIp = '202.119.24.88';
    for (let i = 0; i < 65; i++) {
      const r = await httpJson(srv.baseUrl, 'POST', '/api/v2/session/wechat', { code: 'testcode_' + i }, undefined, { 'X-Forwarded-For': natIp });
      assert.equal(r.status, 400);
      assert.equal(r.data.error, 'LOGIN_UNAVAILABLE');
    }

    // 2c) Brute-force /capture or /join rate limited past 60 calls
    const host = (await httpJson(srv.baseUrl, 'POST', '/api/v2/session/test', {})).data;
    const outsider = (await httpJson(srv.baseUrl, 'POST', '/api/v2/session/test', {})).data;
    const cat = (await httpJson(srv.baseUrl, 'POST', '/api/v2/session/test', {})).data;
    const venue = { lat: 32, lng: 118, radiusM: 200, confirmed: true };
    const room = (await httpJson(srv.baseUrl, 'POST', '/api/v2/rooms', { total: 2, venue, nickname: 'A\u0000\u202E' }, host.token)).data;
    assert.ok(room.roomId);
    // Empty/bidi-only nickname rejected
    const badNick = await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/join`, { nickname: '\u200B\u202E   ' }, cat.token);
    assert.equal(badNick.status, 400);
    assert.equal(badNick.data.error, 'INVALID_NAME');
    const longNick = await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/join`, { nickname: 'x'.repeat(21) }, cat.token);
    assert.equal(longNick.data.error, 'INVALID_NAME');

    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/join`, { nickname: '成员B' }, cat.token)).status, 200);

    // Array & invalid object payloads
    assert.equal((await httpJson(srv.baseUrl, 'POST', '/api/v2/rooms', [], host.token)).data.error, 'INVALID_CONFIG');
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/location`, [], host.token)).data.error, 'INVALID_LOCATION');
    assert.equal((await httpJson(srv.baseUrl, 'PUT', `/api/v2/rooms/${room.roomId}/settings`, [], host.token)).data.error, 'INVALID_CONFIG');
    assert.equal((await httpJson(srv.baseUrl, 'PUT', `/api/v2/rooms/${room.roomId}/venue`, [], host.token)).data.error, 'INVALID_COMMAND');

    // Non-member blocked everywhere
    assert.equal((await httpJson(srv.baseUrl, 'GET', `/api/v2/rooms/${room.roomId}`, undefined, outsider.token)).status, 403);
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/kick`, { playerId: cat.id }, cat.token)).status, 403);

    // Prepare & start match
    let seq = 0;
    for (const u of [host, cat]) {
      assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/location`, { lat: 32, lng: 118, accuracy: 5, sampledAt: srv.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02' }, u.token)).status, 200);
      assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/ready`, { ready: true }, u.token)).status, 200);
    }
    const started = (await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/start`, {}, host.token)).data;
    for (let step = 0; step < 2; step++) {
      srv.advance(30000);
      for (const u of [host, cat]) {
        await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/location`, { lat: 32, lng: 118, accuracy: 5, sampledAt: srv.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02', matchId: started.match.id }, u.token);
      }
    }
    const view = (await httpJson(srv.baseUrl, 'GET', `/api/v2/rooms/${room.roomId}`, undefined, host.token)).data;
    const catUser = view.match.myRole === 'cat' ? host : cat;
    const mouseUser = view.match.myRole === 'cat' ? cat : host;

    // Cross-role privilege isolation
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/token`, {}, catUser.token)).data.error, 'TOKEN_UNAVAILABLE');
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/capture`, { commandId: crypto.randomUUID(), matchId: started.match.id, token: 'abc' }, mouseUser.token)).status, 403);
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/capture`, { commandId: crypto.randomUUID(), matchId: started.match.id, token: 'z'.repeat(200) }, catUser.token)).data.error, 'INVALID_TOKEN');

    // Non-host cannot pause with 'host', cannot kick/cancel/resume, and cannot trigger emergency pause twice!
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/pause`, { reason: 'host' }, cat.token)).status, 403);
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/pause`, { reason: 'emergency' }, cat.token)).status, 200);
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/resume`, {}, cat.token)).status, 403);
    for (const u of [host, cat]) await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/location`, { lat: 32, lng: 118, accuracy: 5, sampledAt: srv.getNow(), sampleSeq: ++seq, coordinateSystem: 'gcj02', matchId: started.match.id }, u.token);
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/resume`, {}, host.token)).status, 200);
    assert.equal((await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/pause`, { reason: 'emergency' }, cat.token)).data.error, 'PAUSE_LIMIT_REACHED');

    // WebSocket Origin check rejects rogue domains, accepts servicewechat & ALLOWED_ORIGIN
    await new Promise(resolve => {
      const ws = new WebSocket(`${srv.wsUrl}/api/v2/live?room=${room.roomId}`, { headers: { Authorization: `Bearer ${host.token}`, Origin: 'https://evil.attacker.com' } });
      ws.on('unexpected-response', () => resolve());
      ws.on('error', () => resolve());
      ws.on('close', () => resolve());
    });
    const okWs = new WebSocket(`${srv.wsUrl}/api/v2/live?room=${room.roomId}`, { headers: { Authorization: `Bearer ${host.token}`, Origin: 'https://servicewechat.com/wx6971da11f7bcc70f/0/page-frame.html' } });
    await new Promise((resolve, reject) => { okWs.once('open', resolve); okWs.once('error', reject); });
    okWs.close();

    // Brute-force /capture past 60 calls triggers 429 RATE_LIMITED
    let hit429 = false;
    for (let i = 0; i < 65; i++) {
      const r = await httpJson(srv.baseUrl, 'POST', `/api/v2/rooms/${room.roomId}/capture`, { commandId: crypto.randomUUID(), matchId: started.match.id, token: 'bad_' + i }, catUser.token);
      if (r.status === 429 && r.data.error === 'RATE_LIMITED') { hit429 = true; break; }
    }
    assert.equal(hit429, true);
  } finally {
    await srv.close();
  }
});

test('3. Boundary matrix: polygon limits, GPS accuracy/distance thresholds, outside pause, pause budget, late-join recovery & depleted teams', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'catmouse-bound-'));
  const store = new Store({ dataDir });
  let now = Date.now(), seq = 0;
  await store.init();
  const service = new Service(store, { localTest: false, now: () => now });
  try {
    const host = crypto.randomUUID();
    const img = venueImages.find(i => i.id === 'native-gcj02-v1');
    const c = { lat: 32.07, lng: 118.79 };

    // Polygon invalid boundaries
    const makeCreate = (boundary, meeting = c) => service.create(host, {
      total: 6, cats: 2, mice: 4, mapId: img.id, venueFormat: 'polygon-v1', nickname: '房主',
      venue: { ...meeting, mapId: img.id, confirmed: true, boundary }
    });
    await assert.rejects(makeCreate([{ lat: c.lat, lng: c.lng }, { lat: c.lat + 0.001, lng: c.lng }]), e => e.code === 'INVALID_BOUNDARY');
    await assert.rejects(makeCreate(Array.from({ length: 17 }, (_, i) => ({ lat: c.lat + 0.001 * Math.sin(i), lng: c.lng + 0.001 * Math.cos(i) }))), e => e.code === 'INVALID_BOUNDARY');
    await assert.rejects(makeCreate([{ lat: c.lat, lng: c.lng }, { lat: c.lat, lng: c.lng + 0.00001 }, { lat: c.lat + 0.001, lng: c.lng }]), e => e.code === 'BOUNDARY_POINTS_CLOSE');
    await assert.rejects(makeCreate([{ lat: c.lat, lng: c.lng }, { lat: c.lat + 0.001, lng: c.lng + 0.001 }, { lat: c.lat + 0.001, lng: c.lng }, { lat: c.lat, lng: c.lng + 0.001 }]), e => e.code === 'BOUNDARY_INTERSECTS');
    await assert.rejects(makeCreate([{ lat: c.lat, lng: c.lng }, { lat: c.lat, lng: c.lng + 0.0001 }, { lat: c.lat + 0.0001, lng: c.lng }]), e => e.code === 'BOUNDARY_TOO_SMALL');
    const validPoly = [{ lat: c.lat - 0.002, lng: c.lng - 0.002 }, { lat: c.lat - 0.002, lng: c.lng + 0.002 }, { lat: c.lat + 0.002, lng: c.lng + 0.002 }, { lat: c.lat + 0.002, lng: c.lng - 0.002 }];
    await assert.rejects(makeCreate(validPoly, { lat: c.lat + 0.005, lng: c.lng }), e => e.code === 'MEETING_OUTSIDE');

    const ids = [host, ...Array.from({ length: 5 }, () => crypto.randomUUID())];
    const room = await makeCreate(validPoly);
    for (const id of ids.slice(1)) await service.join(room.roomId, id, 'p');
    const loc = (id, lat = c.lat, lng = c.lng, accuracy = 50) => service.location(room.roomId, id, { lat, lng, accuracy, sampledAt: now, sampleSeq: ++seq, coordinateSystem: 'gcj02' });
    await assert.rejects(loc(host, c.lat, c.lng, 150.01), e => e.code === 'INVALID_LOCATION');
    for (const id of ids) { await loc(id); await service.ready(room.roomId, id, true); }
    const started = await service.start(room.roomId, host);

    // A late arrival keeps its assigned role until it gets a fix.
    const late = crypto.randomUUID();
    await service.join(room.roomId, late, '迟到者');
    for (let step = 0; step < 2; step++) {
      now += 30000;
      for (const id of ids) await loc(id);
    }
    const afterHiding = await service.read(room.roomId, host);
    assert.equal(afterHiding.match.phase, 'CHASING');
    assert.equal(afterHiding.roster.find(p => p.id === late).status, 'joining');
    await loc(late, c.lat, c.lng, 150);
    assert.equal((await service.read(room.roomId,late)).match.myStatus, 'active');

    // Capture distance threshold (>50m fails with LOCATION_REQUIRED, <=50m succeeds)
    const catId = afterHiding.roster.find(p => p.role === 'cat' && p.status === 'active').id;
    const mouseId = afterHiding.roster.find(p => p.role === 'mouse' && p.status === 'active' && p.id !== host).id;
    const proof = await service.token(room.roomId, mouseId);
    now += 2000;
    // Place mouse inside polygon 0.001 deg (~111m) away from cat -> wait: avoid LOCATION_JUMP (20m/s * 2 + 65 = 105m -> step 80m + 80m)
    await loc(mouseId, c.lat + 0.0007, c.lng, 150);
    await assert.rejects(service.capture(room.roomId, catId, { commandId: crypto.randomUUID(), matchId: started.match.id, token: proof.token }), e => e.code === 'LOCATION_REQUIRED');

    // Move cat close enough (<=50m) -> capture succeeds
    await loc(catId, c.lat + 0.0005, c.lng, 150);
    const proof2 = await service.token(room.roomId, mouseId);
    const capRes = await service.capture(room.roomId, catId, { commandId: crypto.randomUUID(), matchId: started.match.id, token: proof2.token });
    assert.equal(capRes.accepted, true);

    // Owner mid-game leave transfers ownership without pausing the match; host pause survives 60s and cancels past 600s pauseBudgetMs
    await service.leave(room.roomId, host);
    const afterHostLeave = await service.read(room.roomId, catId);
    assert.equal(afterHostLeave.match.phase, 'CHASING');
    const newOwner = afterHostLeave.roster.find(p => p.isOwner).id;
    assert.notEqual(newOwner, host);

    await service.pause(room.roomId, newOwner, 'host');
    now += 61000;
    const stillPausedAt61s = await service.read(room.roomId, newOwner);
    assert.equal(stillPausedAt61s.match.phase, 'PAUSED');

    now += 540000;
    const cancelledByBudget = await service.read(room.roomId, newOwner);
    assert.equal(cancelledByBudget.match.phase, 'CANCELLED');
    assert.equal(cancelledByBudget.match.reason, 'pause_budget');

    // Left player is automatically pruned on round end; host can still kick another member
    assert.equal(cancelledByBudget.roster.some(p => p.id === host), false);
    const kickTarget = cancelledByBudget.roster.find(p => p.id !== newOwner).id;
    await service.kick(room.roomId, newOwner, kickTarget);
    const afterKick = await service.read(room.roomId, newOwner);
    assert.equal(afterKick.roster.some(p => p.id === kickTarget), false);
  } finally {
    await store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

function createMiniClient(srv, options = {}) {
  const storage = new Map();
  const fsFiles = new Map();
  const activeTimers = { intervals: new Set(), timeouts: new Set() };
  const liveSockets = new Set();
  const navigations = [];
  let gpsHandler = null;
  let currentGps = { latitude: options.lat ?? 32.07225, longitude: options.lng ?? 118.7923, accuracy: 5 };
  let nextScanResult = null;
  const openTimers = new Set();

  const SimDate = class extends Date {
    constructor(...args) { super(...(args.length ? args : [srv.getNow()])); }
    static now() { return srv.getNow(); }
  };

  const trackSetInterval = (fn, ms) => { const id = setInterval(fn, ms); activeTimers.intervals.add(id); return id; };
  const trackClearInterval = id => { activeTimers.intervals.delete(id); clearInterval(id); };
  const trackSetTimeout = (fn, ms) => { const id = setTimeout(fn, ms); activeTimers.timeouts.add(id); return id; };
  const trackClearTimeout = id => { activeTimers.timeouts.delete(id); clearTimeout(id); };

  const wx = {
    env: { USER_DATA_PATH: '/wx-user-data' },
    getStorageSync: k => storage.get(k),
    setStorageSync: (k, v) => storage.set(k, v),
    setStorage: o => { storage.set(o.key, o.data); o.success?.(); },
    removeStorageSync: k => storage.delete(k),
    setNavigationBarTitle: () => {},
    setKeepScreenOn: () => {},
    setScreenBrightness: () => {},
    getScreenBrightness: o => o.success?.({ value: 0.5 }),
    vibrateShort: () => {},
    pageScrollTo: () => {},
    showToast: () => {},
    getPrivacySetting: o => o.success?.({ needAuthorization: false, privacyContractName: '《猫鼠行动小程序隐私保护指引》' }),
    openSetting: o => o.success?.({ authSetting: { 'scope.userLocation': true } }),
    authorize: o => o.success?.({}),
    getLocation: o => Promise.resolve().then(() => o.success?.({ ...currentGps })),
    onLocationChange: fn => { gpsHandler = fn; },
    offLocationChange: () => { gpsHandler = null; },
    startLocationUpdate: o => { o.success?.({}); },
    startLocationUpdateBackground: o => { o.success?.({}); },
    stopLocationUpdate: o => { o?.success?.({}); },
    scanCode: o => Promise.resolve().then(() => {
      if (nextScanResult) o.success?.({ result: nextScanResult });
      else o.fail?.({ errMsg: 'scanCode:fail cancel' });
      o.complete?.();
    }),
    getFileSystemManager: () => ({
      writeFileSync: (p, data) => fsFiles.set(p, data),
      unlinkSync: p => fsFiles.delete(p)
    }),
    navigateTo: o => { navigations.push({ type: 'navigateTo', url: o.url }); o.success?.({}); o.complete?.(); },
    redirectTo: o => { navigations.push({ type: 'redirectTo', url: o.url }); o.success?.({}); o.complete?.(); },
    reLaunch: o => { navigations.push({ type: 'reLaunch', url: o.url }); o.success?.({}); o.complete?.(); },
    request(o) {
      fetch(o.url, { method: o.method || 'GET', headers: o.header || {}, body: o.method && o.method !== 'GET' ? JSON.stringify(o.data || {}) : undefined })
        .then(async r => {
          const txt = await r.text();
          let data = {};
          try { data = JSON.parse(txt); } catch { data = txt; }
          o.success?.({ statusCode: r.status, data });
        })
        .catch(err => o.fail?.(err));
    },
    connectSocket(o) {
      const listeners = {};
      const ws = new WebSocket(o.url, { headers: { ...(o.header || {}), Origin: 'https://servicewechat.com' } });
      liveSockets.add(ws);
      ws.on('open', () => listeners.open?.());
      ws.on('message', raw => listeners.message?.({ data: raw.toString() }));
      ws.on('close', () => { liveSockets.delete(ws); listeners.close?.(); });
      ws.on('error', e => { liveSockets.delete(ws); listeners.error?.(e); });
      return {
        onOpen: fn => { listeners.open = fn; },
        onMessage: fn => { listeners.message = fn; },
        onClose: fn => { listeners.close = fn; },
        onError: fn => { listeners.error = fn; },
        send: msg => {
          if (ws.readyState === 1) ws.send(msg.data, err => { if (err) msg.fail?.(err); else msg.success?.(); });
          else msg.fail?.(new Error('WS_NOT_OPEN'));
        },
        close: () => { try { ws.close(); } catch {} }
      };
    }
  };

  const sandboxCache = new Map();
  function loadModule(absPath) {
    if (sandboxCache.has(absPath)) return sandboxCache.get(absPath).exports;
    const m = { exports: {} };
    sandboxCache.set(absPath, m);
    const code = fs.readFileSync(absPath, 'utf8');
    vm.runInNewContext(code, {
      module: m,
      exports: m.exports,
      wx,
      Date: SimDate,
      Math, Number, String, Boolean, Array, Object, JSON, Promise, Error, Set, Map, RegExp, URLSearchParams, encodeURIComponent, decodeURIComponent, console,
      setInterval: trackSetInterval,
      clearInterval: trackClearInterval,
      setTimeout: trackSetTimeout,
      clearTimeout: trackClearTimeout,
      require: reqPath => {
        if (reqPath.endsWith('/config') || reqPath === './config') {
          return { mode: 'local', baseUrl: srv.baseUrl, wsUrl: srv.wsUrl, localTestIdentities: true };
        }
        const resolved = path.resolve(path.dirname(absPath), reqPath + (reqPath.endsWith('.js') ? '' : '.js'));
        return loadModule(resolved);
      }
    });
    return m.exports;
  }

  function loadPage(relPagePath) {
    let def;
    const absPath = path.join(ROOT, relPagePath);
    const code = fs.readFileSync(absPath, 'utf8');
    vm.runInNewContext(code, {
      Page: obj => { def = obj; },
      getApp: () => ({ globalData: {} }),
      wx,
      Date: SimDate,
      Math, Number, String, Boolean, Array, Object, JSON, Promise, Error, Set, Map, RegExp, encodeURIComponent, decodeURIComponent, console,
      setInterval: trackSetInterval,
      clearInterval: trackClearInterval,
      setTimeout: trackSetTimeout,
      clearTimeout: trackClearTimeout,
      require: reqPath => {
        if (reqPath.endsWith('/config') || reqPath === './config') {
          return { mode: 'local', baseUrl: srv.baseUrl, wsUrl: srv.wsUrl, localTestIdentities: true };
        }
        const resolved = path.resolve(path.dirname(absPath), reqPath + (reqPath.endsWith('.js') ? '' : '.js'));
        return loadModule(resolved);
      }
    });
    const inst = {
      ...def,
      data: structuredClone(def.data),
      selectComponent: () => null,
      setData(patch, cb) {
        for (const [k, v] of Object.entries(patch)) {
          if (k.includes('.')) {
            const [head, tail] = k.split('.');
            this.data[head] = { ...(this.data[head] || {}), [tail]: v };
          } else {
            this.data[k] = v;
          }
        }
        cb?.();
      }
    };
    return inst;
  }

  return {
    storage, fsFiles, navigations,
    setGps: (lat, lng, accuracy = 5) => { currentGps = { latitude: lat, longitude: lng, accuracy }; gpsHandler?.(currentGps); },
    setScanResult: str => { nextScanResult = str; },
    loadPage,
    api: () => loadModule(path.join(ROOT, 'utils/v2.js')),
    destroy() {
      for (const id of activeTimers.intervals) clearInterval(id);
      for (const id of activeTimers.timeouts) clearTimeout(id);
      for (const ws of liveSockets) try { ws.terminate(); } catch {}
      for (const t of openTimers) clearTimeout(t);
    }
  };
}

test('4. Full E2E Frontend + Backend real scenario: 8 players, kick offline zombie, WS snapshots, late join, pause/resume, capture, tracks & round 2', async () => {
  const srv = await bootServer();
  const clients = [];
  const pages = [];
  const stopAllPages = () => {
    for (const p of pages) { try { p.cleanup?.(); p.stop?.(); p.onUnload?.(); } catch {} }
    for (const c of clients) c.destroy();
  };

  try {
    const center = { lat: 32.07225, lng: 118.7923 };
    const boundary = [
      { lat: center.lat - 0.0015, lng: center.lng - 0.0015 },
      { lat: center.lat - 0.0015, lng: center.lng + 0.0015 },
      { lat: center.lat + 0.0015, lng: center.lng + 0.0015 },
      { lat: center.lat + 0.0015, lng: center.lng - 0.0015 }
    ];

    // Create 8 isolated client contexts
    for (let i = 0; i < 8; i++) {
      clients.push(createMiniClient(srv, center));
    }

    // 1. Host accepts privacy modal on index & creates a native-gcj02-v1 room for 6 initial slots
    const hostClient = clients[0];
    const indexPage = hostClient.loadPage('pages/index/index.js');
    pages.push(indexPage);
    indexPage.onLoad({});
    await indexPage.onShow();
    indexPage.ensureConsent('create');
    assert.equal(indexPage.data.consentOpen, true);
    indexPage.confirmConsent();
    indexPage.nameInput({ detail: { value: '活动组织者' } });
    indexPage.finishEditName();

    const hostRoomPage = hostClient.loadPage('pages/room/room.js');
    pages.push(hostRoomPage);
    hostRoomPage.onLoad({ mode: 'create' });
    assert.equal(hostRoomPage.data.mapId, 'native-gcj02-v1');
    await hostRoomPage.onShow();
    hostRoomPage.applyPreset({ currentTarget: { dataset: { total: 6 } } });
    hostRoomPage.setData({ venue: { ...center, mapId: 'native-gcj02-v1', confirmed: true, boundary } });
    await hostRoomPage.create();
    assert.ok(hostRoomPage.data.roomId);
    assert.match(hostRoomPage.data.code, /^[0-9A-F]{10}$/);
    const roomId = hostRoomPage.data.roomId;
    const roomCode = hostRoomPage.data.code;

    // Wait for host WebSocket to connect & settings to settle
    await sleep(250);

    // 2. Five players join, plus one player (clients[6]) goes offline without readying; host kicks zombie and clients[5] takes slot
    const lobbyPages = [hostRoomPage];
    for (let i = 1; i <= 4; i++) {
      const idx = clients[i].loadPage('pages/index/index.js');
      pages.push(idx);
      idx.onLoad({ roomCode });
      idx.openConsent();idx.confirmConsent();
      idx.nameInput({ detail: { value: `队员${i}` } });
      await idx.join();
      const rp = clients[i].loadPage('pages/room/room.js');
      pages.push(rp);
      rp.onLoad({ roomId });
      await rp.onShow();
      lobbyPages.push(rp);
    }
    // Zombie player joins as 6th member, then stops/disconnects
    const zombieIdx = clients[6].loadPage('pages/index/index.js');
    pages.push(zombieIdx);
    zombieIdx.onLoad({ roomCode });
    zombieIdx.openConsent();zombieIdx.confirmConsent();
    zombieIdx.nameInput({ detail: { value: '掉线僵尸' } });
    await zombieIdx.join();
    await sleep(100);
    await hostRoomPage.refresh();
    const zombieId = clients[6].storage.get('v2UserId');
    assert.equal(hostRoomPage.data.roster.length, 6);

    // Host taps zombie card -> confirmKickMember -> slot freed!
    hostRoomPage.promptKickMember({ currentTarget: { dataset: { id: zombieId, name: '掉线僵尸', owner: false } } });
    assert.equal(hostRoomPage.data.kickModalOpen, true);
    await hostRoomPage.confirmKickMember();
    assert.equal(hostRoomPage.data.roster.length, 5);

    // Real 6th player joins
    const p5Idx = clients[5].loadPage('pages/index/index.js');
    pages.push(p5Idx);
    p5Idx.onLoad({ roomCode });
    p5Idx.openConsent();p5Idx.confirmConsent();
    p5Idx.nameInput({ detail: { value: '队员5' } });
    await p5Idx.join();
    const p5Room = clients[5].loadPage('pages/room/room.js');
    pages.push(p5Room);
    p5Room.onLoad({ roomId });
    await p5Room.onShow();
    lobbyPages.push(p5Room);

    // All 6 locate & ready
    for (const rp of lobbyPages) {
      await rp.toggleReady();
    }
    await hostRoomPage.refresh();
    assert.equal(hostRoomPage.data.canStart, true);

    // Host starts round 1; wait for WS snapshot push to auto-redirect lobby pages
    await hostRoomPage.start();
    await sleep(1250);
    assert.ok(lobbyPages.every(rp => rp.active === false));

    // Open map pages for the 6 initial players
    const initialClients = clients.slice(0, 6);
    const mapPages = initialClients.map(c => {
      const mp = c.loadPage('pages/map/map.js');
      pages.push(mp);
      mp.onLoad({ roomId });
      mp.onShow();
      return mp;
    });
    await waitUntil(() => mapPages.every(mp => mp.data.match?.phase === 'HIDING'));
    assert.equal(mapPages[0].data.match.phase, 'HIDING');

    // 3. Advance 60s hiding into CHASING while keeping positions fresh
    for (let step = 0; step < 2; step++) {
      srv.advance(30000);
      for (let i = 0; i < initialClients.length; i++) {
        // keep positions well inside 50m so mouse/cat proximity and capture work cleanly
        await initialClients[i].api().location(roomId, {
          lat: center.lat + i * 0.00002, lng: center.lng, accuracy: 5,
          sampledAt: srv.getNow(), sampleSeq: 100 + i + 10 * step, coordinateSystem: 'gcj02', matchId: mapPages[0].data.match.id
        });
      }
    }
    await Promise.all(mapPages.map(mp => mp.poll()));
    assert.equal(mapPages[0].data.match.phase, 'CHASING');
    const matchId = mapPages[0].data.match.id;

    // 4. Late join: player 7 joins mid-match and completes location within 30s
    const lateIdx = clients[7].loadPage('pages/index/index.js');
    pages.push(lateIdx);
    lateIdx.onLoad({ roomCode });
    lateIdx.openConsent();lateIdx.confirmConsent();
    lateIdx.nameInput({ detail: { value: '迟到队友' } });
    await lateIdx.join();
    const lateMap = clients[7].loadPage('pages/map/map.js');
    pages.push(lateMap);
    lateMap.onLoad({ roomId });
    lateMap.onShow();
    await waitUntil(() => lateMap.data.match?.id === matchId);
    assert.equal(lateMap.data.match.myStatus, 'joining');
    await clients[7].api().location(roomId, {
      lat: center.lat + 0.00001, lng: center.lng, accuracy: 5,
      sampledAt: srv.getNow(), sampleSeq: 200, coordinateSystem: 'gcj02', matchId
    });
    await lateMap.poll();
    assert.equal(lateMap.data.match.myStatus, 'active');

    // Verify dynamic target updated after mouse/cat reinforcement
    const activePlayers = [
      ...initialClients.map((c, idx) => ({ client: c, map: mapPages[idx] })),
      { client: clients[7], map: lateMap }
    ];
    await Promise.all(activePlayers.map(p => p.map.poll()));
    const cats = activePlayers.filter(p => p.map.data.match.myRole === 'cat');
    const mice = activePlayers.filter(p => p.map.data.match.myRole === 'mouse');
    assert.ok(cats.length >= 2 && mice.length >= 4);
    const target = activePlayers[0].map.data.match.target;
    assert.equal(target, Math.ceil(mice.length * 0.6));

    // Shared vision check: mouse sees nearby cat with visibility:'team'
    assert.equal(mice[0].map.data.nearbyCat, true);
    const sharedPoints = mice[0].map.data.geoData.points.filter(p => p.piece.kind === 'cat' && p.piece.shared);
    assert.ok(sharedPoints.length >= 1, 'a nearby cat appears in the authorized team-vision projection');
    // Nearby pieces can be grouped into a single marker; each stays reachable
    // through the group's keys instead of requiring one marker per player.
    assert.ok(mice[0].map.data.markers.length >= 1);
    assert.ok(mice[0].map.nativePieces.groups.some(g => sharedPoints.some(p => g.keys.includes(p.piece.key))));

    // 5. Emergency pause & host resume
    await mice[0].map.emergency();
    assert.equal(mice[0].map.data.match.phase, 'PAUSED');
    await mapPages[0].poll();
    assert.equal(mapPages[0].data.match.phase, 'PAUSED');
    assert.equal(mapPages[0].data.canResume, true);
    srv.advance(2000);
    for (let i = 0; i < activePlayers.length; i++) {
      await activePlayers[i].client.api().location(roomId, {
        lat: center.lat + i * 0.00002, lng: center.lng, accuracy: 5,
        sampledAt: srv.getNow(), sampleSeq: 300 + i, coordinateSystem: 'gcj02', matchId
      });
    }
    await mapPages[0].resume();
    assert.equal(mapPages[0].data.match.phase, 'CHASING');
    await waitUntil(async () => {
      await Promise.all(activePlayers.filter(p => p.map.data.match?.phase !== 'CHASING').map(p => p.map.poll()));
      return activePlayers.every(p => p.map.data.match?.phase === 'CHASING');
    });

    // 6. Mouse shows live dynamic token PNG & Cat scans it until cat_win
    mice[0].map.showCode();
    await waitUntil(() => mice[0].map.data.image && mice[0].map.data.seconds > 0);
    assert.equal(mice[0].map.data.codeOpen, true);
    assert.ok(mice[0].map.data.image.startsWith('/wx-user-data/capture-'));
    mice[0].map.closeCode();

    for (let m = 0; m < target; m++) {
      const targetMouse = mice[m];
      targetMouse.map.showCode();
      await waitUntil(() => targetMouse.map.data.image && targetMouse.map.data.seconds > 0);
      const tok = await targetMouse.client.api().token(roomId);
      cats[0].client.setScanResult(JSON.stringify(qr.capture(tok)));
      cats[0].map.scan();
      await waitUntil(() => (cats[0].map.data.match?.captured || 0) >= m + 1 && !cats[0].map.data.loading);
      await waitUntil(async () => {
        await targetMouse.map.poll();
        return targetMouse.map.data.match?.myStatus === 'captured';
      });
      const hunter = cats[0].map.data.captureMoments?.[0];
      const runner = targetMouse.map.data.captureMoments?.[0];
      if (m + 1 === target) {
        for(const participant of [cats[0],targetMouse]){
          assert.equal(participant.map.data.terminal,true);
          assert.equal(participant.map.data.captureMoments.length,0);
          assert.match(participant.map.data.lastCaptureText,/最后核验.*你/);
        }
      } else {
        assert.equal(hunter?.cat, true, 'confirmed scan plays for the scanning cat');
        assert.equal(runner?.cat, false, 'confirmed scan plays for the mouse that showed the code');
        assert.equal(hunter.key, runner.key);
        assert.equal(hunter.captured, m + 1);
        assert.equal(runner.finished, false);
      }
      assert.equal(targetMouse.map.data.codeOpen, false);
      assert.equal(targetMouse.map.data.image, '');
      assert.ok(!cats[1].map.data.captureMoments?.length, 'other cats never celebrate this scan');
    }

    await Promise.all(activePlayers.map(p => p.map.poll()));
    await waitUntil(() => activePlayers.every(p => p.map.data.match?.phase === 'FINISHED' && p.map.data.match?.outcome === 'cat_win'));
    assert.ok(!cats[1].map.data.captureMoments?.length);
    assert.ok(!mice[target].map.data.captureMoments?.length);
    // Match history persisted in wx storage
    const hostHistory = hostClient.storage.get('v2MatchHistory');
    assert.ok(Array.isArray(hostHistory) && hostHistory[0].matchId === matchId);
    assert.ok(Number.isFinite(mapPages[0].data.match.endedAt));
    assert.equal(hostHistory[0].endedAt,mapPages[0].data.match.endedAt);

    // 7. Tracks page loads self & all tracks and exports CSV + GeoJSON
    mapPages[0].openTracks({currentTarget:{dataset:{scope:'all'}}});
    const hostTrackRoute=new URL(hostClient.navigations.at(-1).url,'https://test.invalid');
    assert.equal(hostTrackRoute.pathname,'/room-tools/pages/tracks/tracks');
    assert.equal(hostTrackRoute.searchParams.get('matchId'),matchId);
    assert.equal(hostTrackRoute.searchParams.get('scope'),'all');
    const hostTracks = hostClient.loadPage('room-tools/pages/tracks/tracks.js');
    pages.push(hostTracks);
    hostTracks.onLoad(Object.fromEntries(hostTrackRoute.searchParams));
    hostTracks.onShow();
    await waitUntil(() => hostTracks.data.loaded === true);
    assert.equal(hostTracks.data.loaded, true);
    assert.equal(hostTracks.data.canPoster, true); // current native maps support track posters
    assert.equal(hostTracks.data.players.length, 7);
    assert.ok(hostTracks.data.pointCount >= 7);
    await hostTracks.exportFile({ currentTarget: { dataset: { format: 'csv' } } });
    assert.match(hostTracks.data.fileName, /\.csv$/);
    await hostTracks.exportFile({ currentTarget: { dataset: { format: 'geojson' } } });
    assert.match(hostTracks.data.fileName, /\.geojson$/);

    // Enter the same settled mobile result through the mouse's own stored history.
    const mouseHistory=mice[0].client.loadPage('room-tools/pages/history/history.js');
    pages.push(mouseHistory);mouseHistory.onShow();
    const saved=mouseHistory.data.records.find(record=>record.matchId===matchId);
    assert.ok(saved.trackValid&&saved.canPoster);
    const tap={currentTarget:{dataset:{id:matchId,scope:'self'}}};
    mouseHistory.openPoster(tap);
    assert.equal(mice[0].client.navigations.at(-1).url,'/room-tools/pages/share/share?matchId='+matchId);
    mouseHistory.openTracks(tap);
    const mouseTrackRoute=new URL(mice[0].client.navigations.at(-1).url,'https://test.invalid');
    assert.equal(mouseTrackRoute.searchParams.get('scope'),'self');
    // A playing host may also be randomly assigned mouse; use the authenticated self entry.
    mice[0].map.openTracks({currentTarget:{dataset:{scope:'self'}}});
    const selfRoute=new URL(mice[0].client.navigations.at(-1).url,'https://test.invalid');
    assert.equal(selfRoute.searchParams.get('scope'),'self');
    const mouseTracks = mice[0].client.loadPage('room-tools/pages/tracks/tracks.js');
    pages.push(mouseTracks);
    mouseTracks.onLoad(Object.fromEntries(selfRoute.searchParams));
    mouseTracks.onShow();
    await waitUntil(() => mouseTracks.data.loaded === true);
    assert.equal(mouseTracks.data.players.length, 1);

    // 8. Round 2 replay: all active players return to room page, re-ready & start match 2 cleanly!
    stopAllPages();
    const round2Lobby = activePlayers.map(({ client }) => {
      const rp = client.loadPage('pages/room/room.js');
      pages.push(rp);
      rp.onLoad({ roomId });
      return rp;
    });
    await Promise.all(round2Lobby.map(rp => rp.onShow()));
    await waitUntil(() => round2Lobby.every(rp => rp.data.roster.length === 7));
    for (const rp of round2Lobby) await rp.toggleReady();
    await round2Lobby[0].refresh();
    assert.equal(round2Lobby[0].data.canStart, true);
    await round2Lobby[0].start();
    await waitUntil(() => round2Lobby[0].data.match && round2Lobby[0].data.match.id !== matchId);
    assert.equal(round2Lobby[0].data.match.phase, 'HIDING');
    assert.notEqual(round2Lobby[0].data.match.id, matchId);
  } finally {
    stopAllPages();
    await srv.close();
  }
});
