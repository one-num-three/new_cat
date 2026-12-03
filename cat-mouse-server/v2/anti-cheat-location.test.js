const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Store } = require('./store');
const { Service } = require('./service');

test('old, backwards and invalid location samples cannot renew match position freshness', async () => {
  const store = new Store({ dataDir: 'memory://' });
  await store.init();
  let now = Date.now();
  const service = new Service(store, { localTest: true, now: () => now });
  try {
    const actor = crypto.randomUUID();
    const { roomId } = await service.create(actor, { total: 2, venue: { lat: 32, lng: 118, radiusM: 200, confirmed: true }, nickname: 'host' });
    const sample = (sampledAt, sampleSeq) => ({ lat: 32, lng: 118, accuracy: 5, sampledAt, sampleSeq, coordinateSystem: 'gcj02' });
    await assert.rejects(service.location(roomId, actor, sample(now - 5001, 1)), /INVALID_LOCATION/);
    await assert.rejects(service.location(roomId, actor, sample(now, Number.MAX_SAFE_INTEGER + 1)), /INVALID_LOCATION/);
    await service.location(roomId, actor, sample(now - 4999, 1));
    assert.ok(service.fresh(actor, roomId));
    now += 2;
    assert.equal(service.fresh(actor, roomId), null, 'recent receipt must not refresh an old observation');
    await assert.rejects(service.ready(roomId, actor, true), /LOCATION_REQUIRED/);
    await service.location(roomId, actor, sample(now, 2));
    await assert.rejects(service.location(roomId, actor, sample(now - 1, 3)), /STALE_LOCATION/);
    assert.equal(service.positions.get(roomId + ':' + actor).sampleSeq, 2);
  } finally {
    await store.close();
  }
});

test('an expired observation cannot authorize a capture or alter its score', async () => {
  const store = new Store({ dataDir: 'memory://' });
  await store.init();
  let now = Date.now(), seq = 0;
  const service = new Service(store, { localTest: true, now: () => now });
  try {
    const a = crypto.randomUUID(), b = crypto.randomUUID();
    const { roomId } = await service.create(a, { total: 2, venue: { lat: 32, lng: 118, radiusM: 200, confirmed: true }, nickname: 'host' });
    await service.join(roomId, b, 'other');
    const locate = (id, sampledAt = now) => service.location(roomId, id, { lat: 32, lng: 118, accuracy: 5, sampledAt, sampleSeq: ++seq, coordinateSystem: 'gcj02' });
    for (const id of [a, b]) { await locate(id); await service.ready(roomId, id, true); }
    await service.start(roomId, a);
    for (let i = 0; i < 2; i++) { now += 30000; await locate(a); await locate(b); }
    const view = await service.read(roomId, a);
    const cat = view.match.myRole === 'cat' ? a : b, mouse = cat === a ? b : a;
    const proof = await service.token(roomId, mouse);
    const command = { commandId: crypto.randomUUID(), matchId: proof.matchId, token: proof.token };
    const previous = now;
    now += 20001;
    await locate(cat);
    await assert.rejects(locate(mouse, previous), /INVALID_LOCATION/);
    await assert.rejects(service.capture(roomId, cat, command), /LOCATION_REQUIRED/);
    assert.equal((await service.read(roomId, cat)).match.captured, 0);
    await locate(mouse);
    assert.equal((await service.capture(roomId, cat, command)).accepted, true);
    assert.equal((await service.capture(roomId, cat, command)).accepted, true, 'retry must return the original receipt');
  } finally {
    await store.close();
  }
});
