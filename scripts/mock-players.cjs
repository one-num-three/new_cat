'use strict';

const { outsideDistance } = require('../cat-mouse-server/shared/venue-boundary');

const DEFAULT_NAMES = ['小橘', '小米', '阿青', '可可', '小林', '圆圆'];
const SEU_JIULONGHU_CENTER = { lat: 31.8868, lng: 118.8215 };
const METERS_PER_DEG_LAT = 111320;

function metersToDeg(lat, dxMeters, dyMeters) {
  const cos = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  return {
    dLat: dyMeters / METERS_PER_DEG_LAT,
    dLng: dxMeters / (METERS_PER_DEG_LAT * cos),
  };
}

function approxDistM(a, b) {
  const cos = Math.max(0.2, Math.cos(((a.lat + b.lat) * Math.PI) / 360));
  const dy = (b.lat - a.lat) * METERS_PER_DEG_LAT;
  const dx = (b.lng - a.lng) * METERS_PER_DEG_LAT * cos;
  return Math.hypot(dx, dy);
}

function pickRandomPointsInsideVenue(venue, count) {
  const center =
    venue && Number.isFinite(venue.lat) && Number.isFinite(venue.lng)
      ? { lat: venue.lat, lng: venue.lng }
      : SEU_JIULONGHU_CENTER;

  let minLat = center.lat;
  let maxLat = center.lat;
  let minLng = center.lng;
  let maxLng = center.lng;

  if (Array.isArray(venue?.boundary) && venue.boundary.length >= 3) {
    minLat = Math.min(...venue.boundary.map((p) => p.lat));
    maxLat = Math.max(...venue.boundary.map((p) => p.lat));
    minLng = Math.min(...venue.boundary.map((p) => p.lng));
    maxLng = Math.max(...venue.boundary.map((p) => p.lng));
  } else {
    const r = Number.isFinite(venue?.radiusM) ? venue.radiusM * 0.78 : 260;
    const { dLat, dLng } = metersToDeg(center.lat, r, r);
    minLat = center.lat - dLat;
    maxLat = center.lat + dLat;
    minLng = center.lng - dLng;
    maxLng = center.lng + dLng;
  }

  const chosen = [];
  for (let minGap = 50; minGap >= 0 && chosen.length < count; minGap -= 25) {
    for (let attempt = 0; attempt < 260 && chosen.length < count; attempt++) {
      const pt = {
        lat: minLat + Math.random() * Math.max(1e-6, maxLat - minLat),
        lng: minLng + Math.random() * Math.max(1e-6, maxLng - minLng),
      };
      if (venue && outsideDistance(venue, pt) > 0) continue;
      if (minGap > 0 && chosen.some((c) => approxDistM(c, pt) < minGap)) continue;
      chosen.push(pt);
    }
  }

  while (chosen.length < count) {
    const idx = chosen.length;
    const angle = (idx / Math.max(1, count)) * Math.PI * 2;
    const { dLat, dLng } = metersToDeg(
      center.lat,
      Math.cos(angle) * 18,
      Math.sin(angle) * 18
    );
    const candidate = { lat: center.lat + dLat, lng: center.lng + dLng };
    chosen.push(!venue || outsideDistance(venue, candidate) === 0 ? candidate : { ...center });
  }
  return chosen;
}

async function api(baseUrl, method, path, token, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP_${res.status}`);
    err.code = data.error || `HTTP_${res.status}`;
    err.status = res.status;
    throw err;
  }
  return data;
}

function stepBotPosition(bot, venue) {
  const speedM = 6 + Math.random() * 8;
  bot.heading += (Math.random() - 0.5) * 0.9;
  const { dLat, dLng } = metersToDeg(
    bot.lat,
    Math.cos(bot.heading) * speedM,
    Math.sin(bot.heading) * speedM
  );
  const next = { lat: bot.lat + dLat, lng: bot.lng + dLng };
  if (!venue || outsideDistance(venue, next) === 0) {
    bot.lat = next.lat;
    bot.lng = next.lng;
    return;
  }
  // Turn back toward venue center if stepping outside the electronic fence
  const center =
    venue && Number.isFinite(venue.lat) && Number.isFinite(venue.lng)
      ? venue
      : SEU_JIULONGHU_CENTER;
  bot.heading = Math.atan2(center.lat - bot.lat, center.lng - bot.lng);
  const pull = metersToDeg(
    bot.lat,
    Math.cos(bot.heading) * 10,
    Math.sin(bot.heading) * 10
  );
  const pulled = { lat: bot.lat + pull.dLat, lng: bot.lng + pull.dLng };
  if (outsideDistance(venue, pulled) <= outsideDistance(venue, { lat: bot.lat, lng: bot.lng })) {
    bot.lat = pulled.lat;
    bot.lng = pulled.lng;
  }
}

async function main() {
  const roomCode = (process.argv[2] || '').trim().toUpperCase();
  const count = Math.max(1, Math.min(60, Number(process.argv[3] || 6)));
  const baseUrl = (process.argv[4] || 'http://127.0.0.1:4000').replace(/\/+$/, '');

  if (!roomCode) {
    console.error('用法: node scripts/mock-players.cjs <10位房间码> [人数=6] [服务地址=http://127.0.0.1:4000]');
    process.exit(1);
  }

  console.log(`正在连接 ${baseUrl} 并让 ${count} 名模拟成员加入房间 ${roomCode} ...`);

  const bots = [];
  let roomId = '';
  let venue = null;

  for (let i = 0; i < count; i++) {
    const nickname = DEFAULT_NAMES[i] || `测试成员${i + 1}`;
    const sess = await api(baseUrl, 'POST', '/api/v2/session/test', null, {});
    const joined = await api(baseUrl, 'POST', `/api/v2/rooms/${encodeURIComponent(roomCode)}/join`, sess.token, { nickname });
    roomId = joined.roomId;
    bots.push({
      index: i,
      id: sess.id,
      token: sess.token,
      nickname,
      seq: 0,
      lat: SEU_JIULONGHU_CENTER.lat,
      lng: SEU_JIULONGHU_CENTER.lng,
      heading: Math.random() * Math.PI * 2,
      ready: false,
      status: 'active',
    });
  }

  const snap0 = await api(baseUrl, 'GET', `/api/v2/rooms/${encodeURIComponent(roomId)}`, bots[0].token);
  venue = snap0.venue || null;
  const spawns = pickRandomPointsInsideVenue(venue, count);

  for (let i = 0; i < bots.length; i++) {
    const bot = bots[i];
    bot.lat = spawns[i].lat;
    bot.lng = spawns[i].lng;
    bot.seq += 1;
    await api(baseUrl, 'POST', `/api/v2/rooms/${encodeURIComponent(roomId)}/location`, bot.token, {
      lat: bot.lat,
      lng: bot.lng,
      accuracy: 6 + (i % 5),
      sampledAt: Date.now(),
      sampleSeq: bot.seq,
      coordinateSystem: 'gcj02',
    });
    await api(baseUrl, 'POST', `/api/v2/rooms/${encodeURIComponent(roomId)}/ready`, bot.token, { ready: true });
    bot.ready = true;
    console.log(`[就绪] ${bot.nickname} @ (${bot.lat.toFixed(5)}, ${bot.lng.toFixed(5)})`);
  }

  console.log(`\n全部 ${bots.length} 名模拟成员已定位并准备就绪！请按 Ctrl+C 停止脚本。`);

  let running = true;
  let lastEventSeq = (snap0.events || []).reduce((m, e) => Math.max(m, Number(e.seq) || 0), 0);
  const stop = () => {
    running = false;
    console.log('\n模拟成员已停止。');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  while (running) {
    await new Promise((r) => setTimeout(r, 2500));
    if (!running) break;
    try {
      const snap = await api(baseUrl, 'GET', `/api/v2/rooms/${encodeURIComponent(roomId)}`, bots[0].token);
      venue = snap.venue || venue;
      const match = snap.match;
      const liveMatchId = match && !['FINISHED', 'CANCELLED'].includes(match.phase) ? match.id : undefined;

      for (const ev of snap.events || []) {
        if ((Number(ev.seq) || 0) > lastEventSeq) {
          lastEventSeq = Number(ev.seq);
          if (['BROADCAST', 'RULING', 'REFEREE', 'START', 'CHASING', 'PAUSE', 'RESUME', 'CAPTURE'].includes(ev.kind)) {
            console.log(`[战况] ${ev.kind}${ev.text ? `: ${ev.text}` : ''}`);
          }
        }
      }

      const rosterMap = new Map((snap.roster || []).map((p) => [p.id, p]));
      for (const bot of bots) {
        const entry = rosterMap.get(bot.id);
        if (!entry) continue;
        if (entry.status === 'captured' || entry.status === 'left') continue;
        stepBotPosition(bot, venue);
        bot.seq += 1;
        try {
          await api(baseUrl, 'POST', `/api/v2/rooms/${encodeURIComponent(roomId)}/location`, bot.token, {
            lat: bot.lat,
            lng: bot.lng,
            accuracy: 6 + (bot.index % 5),
            sampledAt: Date.now(),
            sampleSeq: bot.seq,
            coordinateSystem: 'gcj02',
            ...(liveMatchId ? { matchId: liveMatchId } : {}),
          });
          if (!liveMatchId && !entry.ready) {
            await api(baseUrl, 'POST', `/api/v2/rooms/${encodeURIComponent(roomId)}/ready`, bot.token, { ready: true });
          }
        } catch (err) {
          if (!['CAPTURED', 'LEFT_MATCH', 'IN_PROGRESS', 'STALE_LOCATION'].includes(err.code)) {
            console.warn(`[${bot.nickname}] 位置同步提示: ${err.code || err.message}`);
          }
        }
      }
    } catch (err) {
      if (err.code === 'ROOM_NOT_FOUND' || err.status === 404) {
        console.log('房间已关闭，模拟脚本退出。');
        break;
      }
      console.warn('轮询提示:', err.code || err.message);
    }
  }
}

main().catch((err) => {
  console.error('运行失败:', err.code || err.message);
  process.exit(1);
});
