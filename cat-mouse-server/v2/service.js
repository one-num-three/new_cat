const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const registration=require('../shared/geo-registration');
const venueImages=require('../shared/venue-images.js').concat([require('../shared/native-venue')]);
const venueGeometry=require('../shared/venue-boundary');
const visibility=require('./visibility'),tracks=require('./tracks');
const supply=require('./supply-zones');
const {roadSites}=require('./supply-roads');
const {createBasemap}=require('./organizer/basemap');
const activity = require('./organizer/activity');
const { preset, targetFor, distance, nextRoundRules, visionFor } = require('./rules');
const { hash, isUuid } = require('./store');
const fail = code => { const e = new Error(code); e.code = code; throw e; };
const positionKey=(roomId,actor)=>roomId+':'+actor;
const terminal = m => m && ['FINISHED', 'CANCELLED'].includes(m.phase);
const BROADCAST_PRESETS = Object.freeze({
  gather: '裁判通知：请全体成员立即返回集合点',
  pause_hold: '裁判通知：游戏已暂停，请原地等待',
  last_2min: '裁判通知：最后 2 分钟提醒，请注意时间',
  safety_boundary: '裁判通知：请注意安全与活动边界，切勿越界'
});
class Service {
  constructor(store, options = {}) { this.store = store; this.positions = new Map(); this.outside = new Map(); this.lastSeen = new Map(); this.localTest = !!options.localTest; this.now = options.now || Date.now;
    this.operators = new Set(options.operatorIds || []);
    this.passwordOperatorId = options.passwordOperatorId;
    this.getMapTile = options.getMapTile || createBasemap();
    this.updates = new EventEmitter();
    this.qualityReports=new Map();
    this.seenOpponents=new Map();
    this.maxRoomsPerUser = Number(options.maxRoomsPerUser ?? process.env.MAX_ROOMS_PER_USER) || 10;
    this.disconnectDropMs = Number(options.disconnectDropMs ?? process.env.DISCONNECT_DROP_MS) || 180000;
    this.updates.setMaxListeners(0);
  }
  touch(actor) { this.lastSeen.set(actor,this.now()); }
  isWorkspaceOperator(actor) { return this.operators.has(actor) || (typeof actor==='string' && actor===this.passwordOperatorId); }
  isReferee(s, actor) { return Boolean(s && s.hostMode === 'referee' && s.refereeId === actor); }
  canManage(room, actor) { return this.isReferee(room.state, actor) || room.owner_id === actor; }
  nonRefereeMembers(s) { return (s.members || []).filter(p => !this.isReferee(s, p.id)); }
  pushNotice(s, text, kind, audience = 'all') {
    s.noticeSeq = (s.noticeSeq || 0) + 1;
    const notice = { id: crypto.randomUUID(), seq: s.noticeSeq, text, kind, audience, at: this.now() };
    s.notices = [...(s.notices || []), notice].slice(-24);
    return notice;
  }
  pushHostAlert(room, key, text, kind) {
    const state = room.state, now = this.now();
    const recent = (state.hostAlertTimes || []).filter(entry => now - entry.at < 30000);
    if (recent.some(entry => entry.key === key)) return;
    state.hostAlertTimes = [...recent, { key, at: now }];
    state.version++;
    return this.pushNotice(state, text, kind, 'host');
  }
  syncLobbyRoles(s) {
    const participants = this.nonRefereeMembers(s);
    const validIds = new Set(participants.map(p => p.id));
    const roles = {};
    for (const [pid, r] of Object.entries(s.lobbyRoles || {})) {
      if (validIds.has(pid) && (r === 'cat' || r === 'mouse')) roles[pid] = r;
    }
    const catIds = Object.keys(roles).filter(id => roles[id] === 'cat');
    const mouseIds = Object.keys(roles).filter(id => roles[id] === 'mouse');
    while (catIds.length > s.rules.cats) {
      const idx = crypto.randomInt(catIds.length);
      const pid = catIds.splice(idx, 1)[0];
      roles[pid] = 'mouse'; mouseIds.push(pid);
    }
    while (mouseIds.length > s.rules.mice) {
      const idx = crypto.randomInt(mouseIds.length);
      const pid = mouseIds.splice(idx, 1)[0];
      roles[pid] = 'cat'; catIds.push(pid);
    }
    const unassigned = participants.filter(p => !roles[p.id]);
    let needCats = Math.max(0, s.rules.cats - catIds.length);
    let needMice = Math.max(0, s.rules.mice - mouseIds.length);
    for (const p of unassigned) {
      if (needCats > 0 && needMice > 0) {
        if (crypto.randomInt(needCats + needMice) < needCats) { roles[p.id] = 'cat'; needCats--; }
        else { roles[p.id] = 'mouse'; needMice--; }
      } else if (needCats > 0) { roles[p.id] = 'cat'; needCats--; }
      else { roles[p.id] = 'mouse'; needMice = Math.max(0, needMice - 1); }
    }
    s.lobbyRoles = roles;
  }
  recalcActiveTargets(s, m) {
    const cats = m.participants.filter(x => x.role === 'cat' && x.status !== 'left').length;
    const mice = m.participants.filter(x => x.role === 'mouse' && x.status !== 'left').length;
    m.targetMouseCount = mice;
    if (mice > 0) {
      const ratio = Number.isFinite(m.targetRatio) && m.targetRatio > 0 ? m.targetRatio : 0.6;
      m.target = Math.max(1, Math.min(mice, Math.ceil(mice * ratio - 1e-9)));
    }
    s.rules = { ...s.rules, total: cats + mice, cats, mice, ...(s.rules.target !== undefined ? { target: mice > 0 ? Math.max(1, Math.min(mice, s.rules.target)) : 0 } : {}) };
  }
  async recover() {
    const rooms = await this.store.query('SELECT * FROM rooms');
    for (const room of rooms.rows) if (room.state.match && !terminal(room.state.match)) {
      const s = room.state, m = s.match;
      const interruptedAt = m.phase === 'PAUSED' ? m.pausedAt : m.lastTickAt;
      m.resumePhase = m.phase === 'PAUSED' ? m.resumePhase : m.phase;
      m.remainingMs = m.phase === 'PAUSED' ? m.remainingMs : Math.max(0, m.endsAt - (m.lastTickAt || this.now()));
      m.phase = 'PAUSED'; m.pauseReason = 'server_restart'; m.pausedAt = this.now(); m.tokens = {};
      if (visionFor(m.rulesVersion)) { delete m.intel; delete m.intelBucket; }
      s.version++;
      await this.store.tx(async db => {
        await this.event(db, m, 'PAUSE', {reason:'server_restart',interruptedAt:interruptedAt ?? this.now()}, {reason:'server_restart'});
        await this.store.save(db, room);
      });
    }
  }
  async create(actor, input) {
    if(!input||typeof input!=='object'||Array.isArray(input))fail('INVALID_CONFIG');
    const keys = Object.keys(input); if (keys.some(k => !['total', 'cats', 'mice', 'target', 'venue', 'nickname', 'mapId', 'venueFormat','commandId','mapRevision','chaseMinutes','activityName','hostMode'].includes(k))) fail('INVALID_CONFIG');
    if(input.commandId!==undefined&&!validUuid(input.commandId))fail('INVALID_COMMAND');
    if(input.hostMode!==undefined&&!['referee','player'].includes(input.hostMode))fail('INVALID_CONFIG');
    const hostMode = input.hostMode || 'player';
    const refereeId = hostMode === 'referee' ? actor : null;
    const custom = keys.includes('cats') || keys.includes('mice') || keys.includes('target');
    const rules = preset(input.total, this.localTest, custom ? {cats:input.cats,mice:input.mice,...(input.target!==undefined?{target:input.target}:{})} : undefined);
    const v = input.venue;
    if(input.chaseMinutes!==undefined){
      if(!Number.isInteger(input.chaseMinutes)||input.chaseMinutes<1||input.chaseMinutes>120)fail('INVALID_CONFIG');
      rules.chasingMs=input.chaseMinutes*60000;
    }
    if (!v) fail('INVALID_VENUE');
    if(Object.prototype.hasOwnProperty.call(v,'boundary')&&input.venueFormat!=='polygon-v1'||input.venueFormat!==undefined&&input.venueFormat!=='polygon-v1')fail('INVALID_CONFIG');
    if(input.mapId!==undefined&&v.mapId!==undefined&&input.mapId!==v.mapId)fail('INVALID_VENUE_MAP');
    const mapId=input.mapId??v.mapId??'xuanwu-v4',image=venueImages.find(x=>x.id===mapId);if(!image)fail('INVALID_VENUE_MAP');
    if(input.mapRevision!==undefined&&input.mapRevision!==image.sha256)fail('MAP_REVISION_MISMATCH');
    const venue=venueGeometry.normalize(v,image);
    const state = { version: 1, createdAt:this.now(), hostMode, refereeId, lobbyRoles: {}, notices: [], noticeSeq: 0, rules, baseRules: structuredClone(rules), settings:{mouseTeamVision:false},venue,mapRevision:image.sha256, members: [{ id: actor, nickname: name(input.nickname), ready: false }], match: null, history: [] };
    this.syncLobbyRoles(state);
    if(input.activityName!==undefined)state.activityName=name(input.activityName);
    const digest=hash(JSON.stringify({rules,venue,mapRevision:image.sha256,nickname:state.members[0].nickname,hostMode,...(state.activityName?{activityName:state.activityName}:{})}));
    return this.store.tx(async db=>{
      if(input.commandId){await this.store.commandLock(db,'create-room',actor,input.commandId);const prior=await this.receipt(db,'create-room',actor,input.commandId,digest);if(prior)return prior;}
      const owned = await db.query('SELECT COUNT(*)::int AS n FROM rooms WHERE owner_id=$1', [actor]);
      if ((owned.rows[0]?.n || 0) >= this.maxRoomsPerUser) fail('ROOM_LIMIT_REACHED');
      for(let attempt=0;attempt<3;attempt++) {
        const id = crypto.randomUUID(), code = crypto.randomBytes(5).toString('hex').toUpperCase();
        const inserted=await db.query('INSERT INTO rooms VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id', [id, code, actor, JSON.stringify(state)]);
        if(!inserted.rows.length)continue;const result={roomId:id,code};
        if(input.commandId)await this.saveReceipt(db,'create-room',actor,input.commandId,digest,result);return result;
      }fail('ROOM_CODE_EXHAUSTED');
    });
  }
  async receipt(db,scope,actor,id,digest){const row=(await db.query('SELECT digest,result FROM operation_commands WHERE scope=$1 AND actor_id=$2 AND command_id=$3',[scope,actor,id])).rows[0];if(!row)return null;if(row.digest!==digest)fail('COMMAND_CONFLICT');return row.result;}
  saveReceipt(db,scope,actor,id,digest,result){return db.query('INSERT INTO operation_commands (scope, actor_id, command_id, digest, result, created_at) VALUES ($1,$2,$3,$4,$5,$6)',[scope,actor,id,digest,JSON.stringify(result),this.now()]);}
  async archiveRound(room, db, justFinished) {
    const m = room.state.match;
    if (justFinished && visionFor(m.rulesVersion)) { delete m.intel; delete m.intelBucket; }
    const result = {
      matchId:m.id, outcome:m.outcome, reason:m.reason, startedAt:m.startedAt, endedAt:m.endedAt,
      activityName:room.state.activityName||null,roomCode:room.code,
      captured:m.captured, target:m.target, score:activity.score(m), rule:activity.rule(m),
      rulesVersion:m.rulesVersion || room.state.rules.version, joinPolicy:m.joinPolicy || null,
      targetMouseCount:m.targetMouseCount || null, initialTeams:m.initialTeams || null, venue:m.venue || room.state.venue,
      mapCalibration:m.mapCalibration || null, ownerId:room.owner_id, refereeId:room.state.refereeId || null, hostMode:room.state.hostMode || 'player', settings:m.settings || {mouseTeamVision:false},
      trackVersion:m.trackVersion || null, participants:m.participants.map(p=>{
        const member=room.state.members.find(x=>x.id===p.id);
        return {...p,...(member?.simulated ? {simulated:true} : {}),nickname:member?.nickname || '玩家'};
      })
    };
    await db.query('INSERT INTO match_results VALUES ($1,$2,$3) ON CONFLICT (match_id) DO NOTHING', [m.id, room.id, JSON.stringify(result)]);
    if (justFinished) {
      const s = room.state;
      const leftIds = new Set(m.participants.filter(p => (p.status === 'left' || p.leftRoom) && p.role !== 'referee').map(p => p.id));
      if (leftIds.size) {
        for (const lid of leftIds) {
          if (lid !== room.owner_id && !this.isReferee(s, lid)) await this.clearDeskAccess(db, room, lid);
        }
        const kept = s.members.filter(p => !leftIds.has(p.id) || p.id === room.owner_id || this.isReferee(s, p.id));
        if (kept.length > 0 && kept.length !== s.members.length) {
          s.members = kept;
          if (s.lobbyRoles) for (const lid of leftIds) if (lid !== room.owner_id) delete s.lobbyRoles[lid];
        }
      }
      if (s.baseRules) {
        const count = this.nonRefereeMembers(s).length;
        if (count > s.baseRules.total) this.resizeLobby(s, count);
        else s.rules = {
          ...s.rules,
          total: s.baseRules.total,
          cats: s.baseRules.cats,
          mice: s.baseRules.mice,
          ...(s.baseRules.target !== undefined ? { target: s.baseRules.target } : s.rules.target !== undefined ? { target: targetFor(s.baseRules.mice) } : {})
        };
      } else {
        this.shrinkRulesAfterExit(s);
      }
      for (const player of s.members) player.ready = false;
      this.syncLobbyRoles(s);
      s.version++;
    }
  }
  dropPlayerKeys(keys) {
    for (const k of keys) {
      this.positions.delete(k);
      this.outside.delete(k);
      this.qualityReports.delete(k);
      this.seenOpponents.delete(k);
    }
  }
  async mutate(id, actor, fn, onCommit, allowOfficial = false) {
    let completed, changed, deleted, dropKeys = [];
    const result = await this.store.tx(async db => {
      const room = await this.store.room(id, db, true); if (!room) fail('ROOM_NOT_FOUND');
      const member = room.state.members.find(p => p.id === actor);
      if (!member && !(allowOfficial===true && activity.deskRole(room, actor)==='referee') &&
          !(allowOfficial==='operator' && this.isWorkspaceOperator(actor))) fail('NOT_MEMBER');
      const wasTerminal = terminal(room.state.match);
      dropKeys = [];
      room._dropKeys = dropKeys;
      await this.tick(room, db);
      const settled = terminal(room.state.match);
      if (settled) {
        await this.archiveRound(room, db, !wasTerminal);
        if (!wasTerminal) completed = {match:room.state.match,roomId:room.id};
      }
      const out = await fn(room, db, member);
      if (!room._deleted && !settled && terminal(room.state.match)) {
        await this.archiveRound(room, db, true);
        completed = {match:room.state.match,roomId:room.id};
      }
      delete room._dropKeys;
      if (room._deleted) deleted=room;
      else await this.store.save(db, room);
      changed={roomId:room.id,ownerId:room.owner_id};
      return completed && out?.protocolVersion===2 ? this.view(room,actor) : out;
    });
    if (dropKeys.length) this.dropPlayerKeys(dropKeys);
    if (onCommit) onCommit();
    if (completed) this.clearPositions(completed.match,completed.roomId);
    if(deleted)this.afterRoomDeleted(deleted);
    else this.updates.emit('room',changed);
    return result;
  }
  async setVenue(id,actor,input){let changed;const result=await this.mutate(id,actor,room=>{
    if(room.owner_id!==actor)fail('FORBIDDEN');
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['commandId','expectedVersion','venue','mapRevision'].includes(k))||!validUuid(input.commandId))fail('INVALID_COMMAND');
    const digest=hash(JSON.stringify({expectedVersion:input.expectedVersion,venue:input.venue,mapRevision:input.mapRevision})),prior=(room.state.venueCommands||[]).find(c=>c.id===input.commandId);
    if(prior){if(prior.digest!==digest)fail('COMMAND_CONFLICT');return prior.result;}
    if(room.state.match&&!terminal(room.state.match))fail('IN_PROGRESS');
    if(input.expectedVersion!==room.state.version)fail('VERSION_CONFLICT');
    const image=venueImages.find(x=>x.id===input.venue?.mapId);
    if(!image)fail('INVALID_VENUE_MAP');
    const mapChanged=image.id!==(room.state.venue.mapId||'xuanwu-v4');
    if(input.mapRevision!==undefined&&input.mapRevision!==image.sha256)fail('MAP_REVISION_MISMATCH');
    const venue=venueGeometry.normalize(input.venue,image);
    room.state.venue=venue;room.state.mapRevision=image.sha256;room.state.venueRevision=(room.state.venueRevision||0)+1;room.state.version++;room.state.members.forEach(p=>{p.ready=false;});
    delete room.state.supplyConfig;
    if(mapChanged||room.state.mapCalibration&&!registration.project(venue,room.state.mapCalibration,image.id))room.state.mapCalibration=null;
    const saved={version:room.state.version,venue};
    room.state.venueCommands=[...(room.state.venueCommands||[]),{id:input.commandId,digest,result:saved}].slice(-16);
    changed={id:room.id,revision:room.state.venueRevision,members:room.state.members.map(p=>p.id)};return saved;
  });if(changed)for(const member of changed.members){const key=positionKey(changed.id,member);if(this.positions.get(key)?.venueRevision!==changed.revision)this.positions.delete(key);if(this.outside.get(key)?.venueRevision!==changed.revision)this.outside.delete(key);}return result;}
  async calibrate(id,actor,input){return this.mutate(id,actor,async room=>{
    if(room.owner_id!==actor)fail('FORBIDDEN');
    if(room.state.venue.mapId==='native-gcj02-v1')fail('CALIBRATION_IMAGE_OR_CRS');
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['commandId','expectedVersion','imageId','imageSha256','crs','points'].includes(k))||!validUuid(input.commandId))fail('INVALID_CALIBRATION');
    if(input.imageId!==(room.state.venue.mapId||'xuanwu-v4'))fail('CALIBRATION_IMAGE_OR_CRS');
    const digest=hash(JSON.stringify({expectedVersion:input.expectedVersion,imageId:input.imageId,imageSha256:input.imageSha256,crs:input.crs,points:input.points}));
    const prior=(room.state.calibrationCommands||[]).find(x=>x.id===input.commandId);
    if(prior){if(prior.digest!==digest)fail('COMMAND_CONFLICT');return prior.result;}
    if(room.state.match&&!terminal(room.state.match))fail('IN_PROGRESS');
    if(input.expectedVersion!==room.state.version)fail('VERSION_CONFLICT');
    const model=registration.compile(input);
    if(!registration.project(room.state.venue,model,input.imageId))fail('CALIBRATION_VENUE_MISMATCH');
    room.state.mapCalibration={...model,id:crypto.randomUUID(),createdAt:this.now()};room.state.version++;
    // Geometry changes before the next match must be acknowledged by everyone.
    room.state.members.forEach(p=>{p.ready=false;});
    const result={version:room.state.version,mapCalibration:room.state.mapCalibration};
    room.state.calibrationCommands=[...(room.state.calibrationCommands||[]),{id:input.commandId,digest,result}].slice(-16);
    return result;
  });}
  async admitMember(room, db, member, addedBy) {
    const s=room.state, m=s.match, live=m&&!terminal(m);
    const count=this.nonRefereeMembers(s).length;
    if (live && !addedBy && s.rules.allowLateJoin === false) fail('LATE_JOIN_DISABLED');
    if (count>=60) fail('ROOM_FULL');
    if (!live && count>=s.rules.total) {
      if (!addedBy) fail('ROOM_FULL');
      // Filling an extra practice seat keeps the original ratio and base capacity for later departures.
      this.resizeLobby(s,count+1);
    }
    if (live && m.participants.filter(p=>p.status==='joining').length>=Math.max(8,s.baseRules?.total||8)) fail('JOIN_BUSY');
    s.members.push(member);
    s.version++;
    if (!live) {
      this.syncLobbyRoles(s);
      return;
    }
    const players = m.participants.filter(p => (p.role === 'cat' || p.role === 'mouse') && p.status !== 'left');
    const initial = m.initialTeams || (m.initialTeams = { cats: players.filter(p => p.role === 'cat').length, mice: players.filter(p => p.role === 'mouse').length });
    const cats = players.filter(p => p.role === 'cat').length;
    const role = cats < Math.round((players.length + 1) * initial.cats / Math.max(1, initial.cats + initial.mice)) ? 'cat' : 'mouse';
    const previousTarget = m.target, now = this.now();
    m.joinPolicy = 'reinforce-v2';
    m.participants.push({ id: member.id, role, status: 'joining', joinedAt: now, joinDeadline: now + 30000, ...(member.simulated ? { simulated: true } : {}) });
    const activeCats = m.participants.filter(p => p.role === 'cat' && p.status !== 'left').length;
    const activeMice = m.participants.filter(p => p.role === 'mouse' && p.status !== 'left').length;
    s.rules = { ...s.rules, total: activeCats + activeMice, cats: activeCats, mice: activeMice, ...(s.rules.target !== undefined ? { target: activeMice > 0 ? Math.max(1, Math.min(activeMice, s.rules.target)) : 0 } : {}) };
    const ratio = Number.isFinite(m.targetRatio) && m.targetRatio > 0 ? m.targetRatio : 0.6;
    m.targetMouseCount = activeMice;
    m.target = Math.max(1, Math.min(activeMice, Math.max(m.target, Math.ceil(activeMice * ratio - 1e-9))));
    const event={playerId:member.id,role,previousTarget,target:m.target,cats:s.rules.cats,mice:s.rules.mice,...(member.simulated?{simulated:true}:{})};
    await this.event(db,m,'JOIN',addedBy?{...event,addedBy}:event,event);
  }
  async addSimulatedPlayer(id, actor, input, platform=false) {
    activity.fields(input,['commandId']);
    if(!isUuid(input.commandId))fail('INVALID_COMMAND');
    return this.mutate(id,actor,async(room,db)=>{
      if(room.owner_id!==actor && !(platform && this.isWorkspaceOperator(actor)))fail('FORBIDDEN');
      const scope='add-simulated-player:'+room.id,digest=hash('add-simulated-player-v1');
      const prior=await this.receipt(db,scope,actor,input.commandId,digest);
      if(prior)return prior;
      const index=(room.state.simulatedPlayerSequence||0)+1;
      const member={id:crypto.randomUUID(),nickname:'模拟玩家 '+String(index).padStart(2,'0'),ready:false,simulated:true,simulationDriver:'server'};
      await this.admitMember(room,db,member,actor);
      room.state.simulatedPlayerSequence=index;
      const result={playerId:member.id,name:member.nickname};
      await this.saveReceipt(db,scope,actor,input.commandId,digest,result);
      return result;
    },undefined,platform?'operator':false);
  }
  async join(id, actor, nickname) {
    let completed, dropKeys = [];
    const joined = await this.store.tx(async db => {
      const room = await this.store.room(id, db, true); if (!room) fail('ROOM_NOT_FOUND');
      let member = room.state.members.find(p => p.id === actor);
      if (!member) {
        if (room.state.officials?.some(p => p.id === actor && p.approved)) fail('OFFICIAL_SEAT');
        if (room.state.officials) room.state.officials = room.state.officials.filter(p => p.id !== actor);
        const wasTerminal = terminal(room.state.match);
        dropKeys = [];
        room._dropKeys = dropKeys;
        await this.tick(room,db);
        delete room._dropKeys;
        if (!wasTerminal && terminal(room.state.match)) {
          await this.archiveRound(room, db, true);
          completed = {match:room.state.match,roomId:room.id};
        }
        member = {id:actor,nickname:name(nickname),ready:false};
        await this.admitMember(room,db,member);
        await this.store.save(db, room);
      } else if ((!room.state.match || terminal(room.state.match)) && typeof nickname === 'string' && nickname.trim()) {
        const nextName = name(nickname);
        if (member.nickname !== nextName) { member.nickname = nextName; room.state.version++; await this.store.save(db, room); }
      }
      // Admission and activity commit under the same room lock as idle cleanup.
      if(!member.simulated)await this.roomIdle?.seen(room.id,actor,db);
      const me=room.state.match?.participants.find(p=>p.id===actor);
      return { roomId: room.id, memberId: member.id,role:me?.role||null,status:me?.status||null };
    });
    if (dropKeys.length) this.dropPlayerKeys(dropKeys);
    if (completed) this.clearPositions(completed.match,completed.roomId);
    return joined;
  }
  needsTick(room) {
    const m = room?.state?.match;
    if (!m || terminal(m)) return false;
    const now = this.now();
    if (m.participants.some(p => p.status === 'joining' && now >= p.joinDeadline)) return true;
    if (!m.participants.some(p => p.role === 'mouse' && ['active', 'joining'].includes(p.status))) return true;
    if (!m.participants.some(p => p.role === 'cat' && ['active', 'joining'].includes(p.status))) return true;
    if (m.phase === 'PAUSED') return !['server_restart', 'referee', 'emergency'].includes(m.pauseReason) && m.pauseUsedMs + now - m.pausedAt >= room.state.rules.pauseBudgetMs;
    if (now >= m.endsAt) return true;
    if (supply.windowDue(m, now)) return true;
    const isLost = (p, thresholdMs) => {
      if (p.status !== 'active' || (p.signalGraceUntil && now < p.signalGraceUntil)) return false;
      const pos = this.positions.get(positionKey(room.id, p.id));
      const staleMs = pos ? now - pos.receivedAt : Infinity;
      const seenMs = now - (this.lastSeen.get(p.id) || 0);
      return !pos || staleMs > thresholdMs || seenMs > thresholdMs;
    };
    const recentAlerts = room.state.hostAlertTimes || [];
    for (const p of m.participants) {
      if (!isLost(p, 20000)) continue;
      if (!recentAlerts.some(e => e.key === 'signal:' + p.id && now - e.at < 30000)) return true;
      const pos = this.positions.get(positionKey(room.id, p.id));
      const lastActivity = Math.min(pos ? pos.receivedAt : 0, this.lastSeen.get(p.id) || 0);
      const baseFloor = Math.max(m.resumedAt || 0, m.startedAt || 0, p.signalGraceUntil || 0);
      const silentSince = p.offlineSince || Math.max(baseFloor, lastActivity);
      if (now - silentSince >= this.disconnectDropMs) return true;
    }
    const activeCats = m.participants.filter(p => p.role === 'cat' && p.status === 'active');
    const activeMice = m.participants.filter(p => p.role === 'mouse' && p.status === 'active');
    if ((activeCats.length > 0 && activeCats.every(p => isLost(p, 30000))) ||
        (activeMice.length > 0 && activeMice.every(p => isLost(p, 30000)))) return true;
    if (m.phase === 'CHASING' && !visionFor(m.rulesVersion) && m.intelBucket !== Math.floor(now / room.state.rules.intelMs)) return true;
    return false;
  }
  async read(id, actor) {
    const unlocked = await this.store.room(id, this.store.db, false);
    if (!unlocked) fail('ROOM_NOT_FOUND');
    if (!unlocked.state.members.some(p => p.id === actor)) fail('NOT_MEMBER');
    if (!this.needsTick(unlocked)) return this.view(unlocked, actor);
    return this.mutate(id, actor, room => this.view(room, actor));
  }
  async advanceRoom(id, ownerId) {
    const unlocked = await this.store.room(id, this.store.db, false);
    const m = unlocked?.state?.match;
    if (!m || terminal(m)) return;
    if (this.needsTick(unlocked) || (m.phase !== 'PAUSED' && this.now() - (m.lastTickAt || 0) >= 5000)) {
      const actor = unlocked.state.members.find(p => p.id === unlocked.owner_id)?.id || unlocked.state.members[0]?.id || unlocked.owner_id || ownerId;
      if (!actor) return;
      try { return await this.mutate(id, actor, room => this.view(room, actor)); }
      catch (e) { if (e?.code === 'ROOM_NOT_FOUND' || e?.code === 'NOT_MEMBER') return; throw e; }
    }
  }
  async requestOfficial(id, actor, input) {
    activity.fields(input,['nickname']);
    const nickname = name(input.nickname);
    return this.store.tx(async db => {
      const room = await this.store.room(id,db,true);
      if (!room) fail('ROOM_NOT_FOUND');
      if (activity.deskRole(room,actor)) return {approved:true};
      if (room.state.members.some(p => p.id===actor)) fail('ALREADY_PLAYER');
      const entries = (room.state.officials || []).filter(p => p.approved || p.requestedAt+900000>this.now());
      if (entries.some(p => p.id===actor)) return {approved:false};
      if (entries.length>=24) fail('STAFF_FULL');
      entries.push({id:actor,name:nickname,approved:false,requestedAt:this.now()});
      room.state.officials=entries;room.state.version++;
      await this.store.save(db,room);
      return {approved:false};
    });
  }
  async setSettings(id,actor,input){return this.mutate(id,actor,async(room,db)=>{
    if(room.owner_id!==actor)fail('FORBIDDEN');
    const allowedKeys=['commandId','expectedVersion','mouseTeamVision','hidingSeconds','chaseMinutes','catVisionM','mouseVisionM','catTeamShare','mouseTeamShare','capturedSpectate','allowLateJoin'];
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowedKeys.includes(k))||!validUuid(input.commandId))fail('INVALID_CONFIG');
    if(input.mouseTeamVision!==undefined&&typeof input.mouseTeamVision!=='boolean')fail('INVALID_CONFIG');
    if(input.catTeamShare!==undefined&&typeof input.catTeamShare!=='boolean')fail('INVALID_CONFIG');
    if(input.mouseTeamShare!==undefined&&typeof input.mouseTeamShare!=='boolean')fail('INVALID_CONFIG');
    if(input.capturedSpectate!==undefined&&typeof input.capturedSpectate!=='boolean')fail('INVALID_CONFIG');
    if(input.allowLateJoin!==undefined&&typeof input.allowLateJoin!=='boolean')fail('INVALID_CONFIG');
    if(input.hidingSeconds!==undefined&&(!Number.isInteger(input.hidingSeconds)||input.hidingSeconds<30||input.hidingSeconds>300))fail('INVALID_CONFIG');
    if(input.chaseMinutes!==undefined&&(!Number.isInteger(input.chaseMinutes)||input.chaseMinutes<3||input.chaseMinutes>60))fail('INVALID_CONFIG');
    if(input.catVisionM!==undefined&&(!Number.isInteger(input.catVisionM)||input.catVisionM<50||input.catVisionM>1000))fail('INVALID_CONFIG');
    if(input.mouseVisionM!==undefined&&(!Number.isInteger(input.mouseVisionM)||input.mouseVisionM<50||input.mouseVisionM>1000))fail('INVALID_CONFIG');
    const hasDetail=input.hidingSeconds!==undefined||input.chaseMinutes!==undefined||input.catVisionM!==undefined||input.mouseVisionM!==undefined||input.catTeamShare!==undefined||input.mouseTeamShare!==undefined||input.capturedSpectate!==undefined||input.allowLateJoin!==undefined;
    if(!hasDetail&&input.mouseTeamVision===undefined)fail('INVALID_CONFIG');
    const digest=hash(JSON.stringify({expectedVersion:input.expectedVersion,mouseTeamVision:input.mouseTeamVision,hidingSeconds:input.hidingSeconds,chaseMinutes:input.chaseMinutes,catVisionM:input.catVisionM,mouseVisionM:input.mouseVisionM,catTeamShare:input.catTeamShare,mouseTeamShare:input.mouseTeamShare,capturedSpectate:input.capturedSpectate,allowLateJoin:input.allowLateJoin})),scope='room-settings:'+room.id;
    const prior=await this.receipt(db,scope,actor,input.commandId,digest);if(prior)return prior;
    if(room.state.match&&!terminal(room.state.match))fail('IN_PROGRESS');
    if(input.expectedVersion!==room.state.version)fail('VERSION_CONFLICT');
    if(input.mouseTeamVision===true)fail('VISION_POLICY_FIXED');
    if(input.mouseTeamVision===false)room.state.settings={mouseTeamVision:false};
    if(hasDetail){
      const next={...room.state.rules};
      if(input.hidingSeconds!==undefined){next.customHidingMs=input.hidingSeconds*1000;next.hidingMs=next.customHidingMs;}
      if(input.chaseMinutes!==undefined)next.chasingMs=input.chaseMinutes*60000;
      if(input.capturedSpectate!==undefined)next.capturedSpectate=input.capturedSpectate;
      if(input.allowLateJoin!==undefined)next.allowLateJoin=input.allowLateJoin;
      if(input.catVisionM!==undefined||input.mouseVisionM!==undefined||input.catTeamShare!==undefined||input.mouseTeamShare!==undefined){
        next.customVision={...(next.customVision||{}),...(input.catVisionM!==undefined?{catM:input.catVisionM}:{}),...(input.mouseVisionM!==undefined?{mouseM:input.mouseVisionM}:{}),...(input.catTeamShare!==undefined?{catTeamShare:input.catTeamShare}:{}),...(input.mouseTeamShare!==undefined?{mouseTeamShare:input.mouseTeamShare}:{})};
      }
      room.state.rules=next;room.state.baseRules=structuredClone(next);
    }
    room.state.version++;
    const result={settings:room.state.settings||{mouseTeamVision:false},rules:nextRoundRules(room.state.rules),version:room.state.version};await this.saveReceipt(db,scope,actor,input.commandId,digest,result);return result;
  });}
  async setTeams(id,actor,input){return this.mutate(id,actor,async(room,db)=>{
    if(room.owner_id!==actor)fail('FORBIDDEN');
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['commandId','expectedVersion','total','cats','mice','target'].includes(k))||!validUuid(input.commandId))fail('INVALID_CONFIG');
    const digest=hash(JSON.stringify({expectedVersion:input.expectedVersion,total:input.total,cats:input.cats,mice:input.mice,target:input.target})),scope='room-teams:'+room.id;
    const prior=await this.receipt(db,scope,actor,input.commandId,digest);if(prior)return prior;
    if(room.state.match&&!terminal(room.state.match))fail('IN_PROGRESS');
    if(input.expectedVersion!==room.state.version)fail('VERSION_CONFLICT');
    const rules=preset(input.total,false,{cats:input.cats,mice:input.mice,...(input.target!==undefined?{target:input.target}:{})});
    if(rules.total<this.nonRefereeMembers(room.state).length)fail('BELOW_ROSTER');
    if(Number.isInteger(room.state.rules?.customHidingMs)){rules.customHidingMs=room.state.rules.customHidingMs;rules.hidingMs=rules.customHidingMs;}
    if(Number.isInteger(room.state.rules?.chasingMs))rules.chasingMs=room.state.rules.chasingMs;
    if(room.state.rules?.capturedSpectate!==undefined)rules.capturedSpectate=!!room.state.rules.capturedSpectate;
    if(room.state.rules?.allowLateJoin!==undefined)rules.allowLateJoin=!!room.state.rules.allowLateJoin;
    if(room.state.rules?.customVision)rules.customVision=structuredClone(room.state.rules.customVision);
    room.state.rules=rules;room.state.baseRules=structuredClone(rules);this.syncLobbyRoles(room.state);room.state.version++;
    const result={rules:nextRoundRules(rules),version:room.state.version};await this.saveReceipt(db,scope,actor,input.commandId,digest,result);return result;
  });}
  exportTracks(matchId,actor,scope='self'){return tracks.read(this.store,matchId,actor,scope,this.now());}
  async setSupply(id,actor,input) {
    // Network reads happen before taking the room's write lock. Only a current,
    // authorized enable command may initiate them. Recheck version and receipt
    // in the transaction so a concurrent venue change cannot adopt these sites.
    let generated, roadError;
    if(input?.action==='enable' && validUuid(input.commandId) && Number.isSafeInteger(input.expectedVersion) &&
       Object.keys(input).every(k=>['action','expectedVersion','commandId'].includes(k))){
      const current=await this.store.room(id), s=current?.state;
      if(current && current.owner_id===actor && s.version===input.expectedVersion && (!s.match||terminal(s.match)) && !s.supplyConfig?.sites?.length){
        try{generated=await roadSites(s.venue,this.getMapTile);}
        catch(e){roadError=e;}
      }
    }
    return this.mutate(id,actor,async(room,db)=>{
      if(room.owner_id!==actor)fail('FORBIDDEN');
      const actions=['enable','disable','addHere','remove'];
      if(!input || !actions.includes(input.action) || !validUuid(input.commandId) ||
         !Number.isSafeInteger(input.expectedVersion))fail('INVALID_COMMAND');
      const allowed=['commandId','expectedVersion','action'];
      if(input.action==='addHere')allowed.push('walkableConfirmed');
      if(input.action==='remove'){allowed.push('siteId');if(!validUuid(input.siteId))fail('INVALID_COMMAND');}
      if(Object.keys(input).some(k=>!allowed.includes(k)))fail('INVALID_COMMAND');
      const digest=hash(JSON.stringify([input.action,input.expectedVersion,input.siteId,input.walkableConfirmed]));
      const scope='supply-setup:'+room.id;
      const prior=await this.receipt(db,scope,actor,input.commandId,digest);if(prior)return prior;
      const s=room.state;
      if(s.match&&!terminal(s.match))fail('IN_PROGRESS');
      if(s.version!==input.expectedVersion)fail('VERSION_CONFLICT');
      const config=s.supplyConfig||{enabled:false,sites:[]};
      if(input.action==='enable'&&!config.sites.length){
        if(roadError)throw roadError;
        if(!generated?.length)fail('SUPPLY_NO_WALKABLE_ROAD');
        config.sites=generated;
      }
      supply.edit(config,input,s.venue,this.fresh(actor,room.id,s.venueRevision||0),this.now());
      s.supplyConfig=config;s.version++;s.members.forEach(p=>{p.ready=false;});
      const result={version:s.version};
      await this.saveReceipt(db,scope,actor,input.commandId,digest,result);return result;
    });
  }
  async useSupply(id,actor,input) {
    return this.mutate(id,actor,async(room,db)=>{
      if(this.isReferee(room.state,actor))fail('FORBIDDEN');
      if(!input || Object.keys(input).some(k=>!['matchId','commandId','level','chargeWindow'].includes(k)) ||
         !validUuid(input.matchId)||!validUuid(input.commandId)||!Number.isInteger(input.level)||
         input.level<1||input.level>3||!Number.isSafeInteger(input.chargeWindow)||input.chargeWindow<0)fail('INVALID_COMMAND');
      const m=room.state.match;
      if(!m||input.matchId!==m.id)fail('MATCH_CHANGED');
      const scope='supply-use:'+m.id,digest=hash(JSON.stringify([m.id,input.level,input.chargeWindow]));
      const prior=await this.receipt(db,scope,actor,input.commandId,digest);if(prior)return prior;
      const p=m.participants.find(player=>player.id===actor);
      const result=supply.use(m,p,input.level,this.now(),input.chargeWindow);
      room.state.version++;await this.saveReceipt(db,scope,actor,input.commandId,digest,result);return result;
    });
  }
  supplyWindow(room) {
    const m=room.state.match,now=this.now();
    if(!supply.windowDue(m,now))return;
    const positions=new Map();
    for(const p of m.participants) {
      const fix=this.fresh(p.id,room.id,room.state.venueRevision||0);
      if(p.status==='active'&&fix)positions.set(p.id,fix);
    }
    supply.rotate(m,positions,now);room.state.version++;
  }
  view(room, actor) {
    const s = room.state, m = s.match, me = m?.participants.find(p => p.id === actor);
    const hostMode = s.hostMode || 'player', refereeId = s.refereeId || null, isRef = this.isReferee(s, actor);
    const now = this.now(), rev = s.venueRevision || 0;
    const sightKey=positionKey(room.id,actor);
    if(!m||!['HIDING','CHASING'].includes(m.phase)||me?.status!=='active'||isRef)this.seenOpponents.delete(sightKey);
    const roster = s.members.map(p => {
      const refFlag = this.isReferee(s, p.id);
      const mp = m?.participants.find(x => x.id === p.id);
      return { id: p.id, nickname: p.nickname, simulated:p.simulated===true, ready: p.ready, isOwner: p.id === room.owner_id, isReferee: refFlag, role: mp?.role || (refFlag ? 'referee' : null), status: mp?.status || (m && refFlag ? 'left' : null), presence: now - (this.lastSeen.get(p.id) || 0) <= 15000 ? 'online' : 'reconnecting' };
    });
    const base = { protocolVersion: 2, viewerId: actor, serverTime: now, roomId: room.id, code: room.code, owner: room.owner_id === actor, hostMode, refereeId, isReferee: isRef, godView: false, notices: (s.notices || []).filter(n => !n.audience || n.audience === 'all' || (n.audience === 'host' && this.canManage(room, actor))).slice(-16), version: s.version, venue: s.venue, mapRevision: s.mapRevision || venueImages.find(i => i.id === (s.venue.mapId || 'xuanwu-v4'))?.sha256, rules: s.rules, mapCalibration: s.mapCalibration || null, roster, match: m ? { id: m.id, phase: m.phase, endsAt: m.endsAt, remainingMs: m.phase === 'PAUSED' ? m.remainingMs : Math.max(0, m.endsAt - now), pauseReason: m.pauseReason || null, resumePhase: m.resumePhase || null, target: m.target, captured: m.captured, outcome: m.outcome || null, reason: m.reason || null, eventSeq: m.eventSeq, myRole: me?.role || (isRef ? 'referee' : undefined), myStatus: me?.status || (isRef ? 'left' : undefined), joinPolicy: m.joinPolicy || 'reinforce-v1', targetMouseCount: m.targetMouseCount || null, initialTeams: m.initialTeams || null, joinDeadline: me?.status === 'joining' ? me.joinDeadline : null } : null, visiblePositions: [], intel: [], nearbyCat: false, events: [] };
    base.organizerRole = activity.deskRole(room, actor);
    if(me?.role==='mouse')base.catAlertRadiusM=visibility.ALERT_M;
    if(base.owner&&(!m||terminal(m))){
      base.lobbySimulatedPositions=s.members.filter(p=>p.simulated).flatMap(p=>{
        const fix=this.fresh(p.id,room.id,rev);
        return fix?[{id:p.id,lat:fix.lat,lng:fix.lng}]:[];
      });
    }
    const vision = m?.vision || visionFor(m?.rulesVersion);
    if (!m || terminal(m)) base.rules = nextRoundRules(s.rules);
    base.settings = !m || terminal(m) || vision ? { mouseTeamVision: false } : s.settings || { mouseTeamVision: false };
    const supplyCfg = s.supplyConfig;
    base.supplySetup = { version: supply.VERSION, enabled: !!supplyCfg?.enabled, siteCount: supplyCfg?.sites.length || 0 };
    if ((!m || terminal(m)) && room.owner_id === actor) base.supplySetup.sites = supplyCfg?.sites || [];
    if ((room.owner_id === actor || isRef) && (!m || terminal(m))) {
      const fallback = { ...(s.lobbyRoles || {}) };
      const pool = this.nonRefereeMembers(s);
      if (pool.some(p => !fallback[p.id])) {
        let needCats = Math.max(0, s.rules.cats - Object.values(fallback).filter(r => r === 'cat').length);
        for (const p of pool) {
          if (!fallback[p.id]) {
            if (needCats > 0) { fallback[p.id] = 'cat'; needCats--; }
            else fallback[p.id] = 'mouse';
          }
        }
      }
      base.lobbyRoles = fallback;
    }
    if (!m) return base;
    if (terminal(m) && Number.isFinite(m.endedAt)) base.match.endedAt=m.endedAt;
    base.match.score = activity.score(m);
    base.match.myScore = m.playerScores ? (m.playerScores[actor] || 0) : null;
    base.match.scoringRule = activity.rule(m);
    if(m.announcement)base.match.announcement=m.announcement;
    if(m.helpRequests?.[actor])base.match.mySos=m.helpRequests[actor];
    if (!terminal(m) && m.ruleRevision > 1) base.rules = {...s.rules, target:m.target};
    base.match.settings=m.settings||{mouseTeamVision:false};base.match.trackVersion=m.trackVersion||null;
    base.match.rulesVersion=m.rulesVersion||s.rules.version;
    base.match.capturedSpectate=!!m.capturedSpectate;
    if(vision){base.match.vision=vision;base.match.hidingMs=m.hidingMs;}
    base.events = m.publicEvents.slice(-12);
    const isCapturedSpectator = !isRef && !terminal(m) && me?.status === 'captured' && !me.leftRoom && !!m.capturedSpectate;
    if ((isRef || isCapturedSpectator) && !terminal(m)) {
      base.godView = true;
      base.supply = null;
      const players = m.participants.filter(p => p.role !== 'referee');
      base.allPositions = players.map(p => {
        const mem = s.members.find(x => x.id === p.id);
        const key = positionKey(room.id, p.id);
        const rawPos = this.positions.get(key);
        const pos = rawPos && (rawPos.venueRevision || 0) === rev ? rawPos : null;
        const out = this.outside.get(key);
        const isOut = Boolean(out && (out.venueRevision || 0) === rev);
        const presence = now - (this.lastSeen.get(p.id) || 0) <= 15000 ? 'online' : 'reconnecting';
        const isMasked = Boolean(m.supply && supply.masked(m, p.id, now));
        return {
          id: p.id,
          nickname: mem?.nickname || '玩家',
          role: p.role,
          status: p.status,
          presence,
          lat: pos ? pos.lat : null,
          lng: pos ? pos.lng : null,
          accuracy: pos ? pos.accuracy : null,
          sampledAt: pos ? pos.sampledAt : null,
          stale: !pos || (now - pos.receivedAt > 15000) || isOut,
          masked: isMasked,
          maskKind: isMasked ? (p.role === 'cat' ? 'quiet' : 'cloak') : null
        };
      });
      base.onlineCount = base.allPositions.filter(p => p.presence === 'online').length;
      base.totalParticipants = players.length;
    }
    if (!isRef && !terminal(m) && me?.status === 'captured' && !me.leftRoom && !m.capturedSpectate) {
      base.supply = null;
      for (const p of m.participants) {
        if (p.id !== actor && p.status !== 'captured') continue;
        const rawPos = this.positions.get(positionKey(room.id, p.id));
        const pos = rawPos && (rawPos.venueRevision || 0) === rev ? rawPos : null;
        if (pos) base.visiblePositions.push({ id: p.id, ...coordinate(pos) });
      }
      return base;
    }
    if (terminal(m) || m.phase === 'PAUSED' || !me || me.status !== 'active') return base;
    const positions = new Map();
    for (const p of m.participants) {
      if (p.status !== 'active') continue;
      const pos = this.fresh(p.id, room.id, rev); if (pos) positions.set(p.id, pos);
    }
    const mine = positions.get(actor);
    if (m.supply && !isRef) base.supply = supply.privateView(m, me, mine, now);
    if (mine) base.visiblePositions.push({ id: actor, ...coordinate(mine) });
    for (const p of m.participants) {
      if (p.id === actor || p.status !== 'active') continue;
      const pos = positions.get(p.id); if (!pos) continue;
      if (p.role === me.role) base.visiblePositions.push({ id: p.id, ...coordinate(pos) });
    }
    if (vision) {
      const sight = visibility.rangeSight(m, me, positions, now, vision);
      base.visiblePositions.push(...sight.exact); base.intel = sight.intel; base.nearbyCat = sight.nearby;
      const retained=visibility.retainSight(this.seenOpponents,sightKey,m,me,positions,sight.exact,vision,now);
      if(retained.length)base.retainedEnemyIds=retained;
    } else {
      if (me.role === 'mouse' && m.phase === 'CHASING') { const sight = visibility.mouseSight(this, room, me, m.participants, now); base.nearbyCat = sight.nearby; base.visiblePositions.push(...sight.cats); }
      if (me.role === 'cat' && m.phase === 'CHASING') base.intel = [];
    }
    return base;
  }
  fresh(id,roomId,revision) { const key=positionKey(roomId,id),p=this.positions.get(key),o=this.outside.get(key),now=this.now();return p&&(revision===undefined||(p.venueRevision||0)===revision)&&(!o||(o.venueRevision||0)!==(p.venueRevision||0))&&now-p.receivedAt<=5000&&now-p.sampledAt<=5000?p:null; }
  lobbyFresh(id,roomId,revision) { const key=positionKey(roomId,id),p=this.positions.get(key),o=this.outside.get(key),now=this.now();return p&&(revision===undefined||(p.venueRevision||0)===revision)&&(!o||(o.venueRevision||0)!==(p.venueRevision||0))&&now-p.receivedAt<=30000&&now-p.sampledAt<=30000?p:null; }
  capturePos(id,roomId,revision) { const key=positionKey(roomId,id),p=this.positions.get(key),o=this.outside.get(key),now=this.now();return p&&(revision===undefined||(p.venueRevision||0)===revision)&&(!o||(o.venueRevision||0)!==(p.venueRevision||0))&&now-p.receivedAt<=20000&&now-p.sampledAt<=20000?p:null; }
  async ready(id, actor, ready) { return this.mutate(id, actor, room => { if (room.state.match && !terminal(room.state.match)) fail('IN_PROGRESS'); if (ready && !this.fresh(actor,room.id,room.state.venueRevision||0)) fail('LOCATION_REQUIRED'); room.state.members.find(p => p.id === actor).ready = !!ready; room.state.version++; return this.view(room, actor); }); }
  async location(id, actor, input, simulationExpected) {
    let committed;
    return this.mutate(id, actor, async (room, db, member) => {
      if (simulationExpected) {
        const match=room.state.match;
        const matchId=match&&!terminal(match)?match.id:null;
        if (!member.simulated || member.simulationDriver!=='server' ||
            simulationExpected.venueRevision!==(room.state.venueRevision||0) || simulationExpected.matchId!==matchId) fail('MATCH_CHANGED');
      }
      this.touch(actor);
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID_LOCATION');
      const { lat, lng, accuracy, sampledAt, sampleSeq, coordinateSystem } = input;
      const tracking=()=>{const m=room.state.match,p=m?.participants.find(p=>p.id===actor);return {matchId:m?.id||null,phase:m?.phase||null,status:p?.status||null,serverTime:this.now(),version:room.state.version,endsAt:m?.endsAt||null};};
      if(input?.matchId!==undefined){const m=room.state.match,p=m?.participants.find(p=>p.id===actor);if(!m||m.id!==input.matchId||terminal(m)||!['active','joining'].includes(p?.status))return {accepted:false,warning:'TRACKING_STOPPED',tracking:tracking()};}
      if (room.state.match && !terminal(room.state.match) && room.state.match.participants.find(p=>p.id===actor)?.status==='captured') fail('CAPTURED');
      if (room.state.match && !terminal(room.state.match) && room.state.match.participants.find(p=>p.id===actor)?.status==='left') fail('LEFT_MATCH');
      // 只记近期低精度信号的精度和时间。拒收的经纬度不进入点位、轨迹或裁决。
      if(coordinateSystem==='gcj02'&&Number.isFinite(accuracy)&&accuracy>50&&accuracy<=10000&&Number.isSafeInteger(sampledAt)&&Math.abs(this.now()-sampledAt)<=5000){
        const key=positionKey(room.id,actor),old=this.qualityReports.get(key);
        if(!old||sampledAt>old.at)this.qualityReports.set(key,{at:sampledAt,accuracy,revision:room.state.venueRevision||0,matchId:room.state.match?.id||null});
      }
      // A fresh low-quality report interrupts an existing visit even if ordinary
      // location validation rejects the fix. Keep its coordinates out of the store.
      if(room.state.match?.supply && input.matchId===room.state.match.id && coordinateSystem==='gcj02' && Number.isFinite(accuracy) && accuracy>50 &&
         Number.isSafeInteger(sampledAt) && sampledAt <= this.now() + 2000 && this.now() - sampledAt <= 5000) {
        const old=this.positions.get(positionKey(room.id,actor));
        if(old && sampledAt>=old.sampledAt)committed=()=>{delete old.supplyStay;old.supplyInvalidAt=Math.max(old.supplyInvalidAt||0,sampledAt);};
        return {accepted:false,warning:'INVALID_LOCATION',tracking:tracking()};
      }
      if (![lat, lng, accuracy, sampledAt, sampleSeq].every(Number.isFinite) || !Number.isSafeInteger(sampledAt) || lat < -90 || lat > 90 || lng < -180 || lng > 180 || accuracy < 0 || accuracy > 50 || !Number.isSafeInteger(sampleSeq) || sampleSeq < 0 || coordinateSystem !== 'gcj02' || sampledAt > this.now() + 2000 || this.now() - sampledAt > 5000) fail('INVALID_LOCATION');
      const key=positionKey(room.id,actor),revision=room.state.venueRevision||0,rawPrev=this.positions.get(key),prev=(rawPrev?.venueRevision||0)===revision?rawPrev:null,rawOutside=this.outside.get(key),lastOutside=(rawOutside?.venueRevision||0)===revision?rawOutside:null;if(lastOutside&&sampledAt<=lastOutside.sampledAt)fail('STALE_LOCATION'); if (prev && (sampledAt < prev.sampledAt || sampleSeq <= prev.sampleSeq && this.now()-prev.receivedAt<=5000)) fail('STALE_LOCATION');
      if (prev) {
        const dtSec = Math.max(0, Math.min(this.now() - prev.receivedAt, sampledAt - prev.sampledAt)) / 1000;
        if (distance(prev, { lat, lng }) > dtSec * 20 + 65) fail('LOCATION_JUMP');
        const anchor = prev.anchor && (this.now() - prev.anchor.at < 10000) ? prev.anchor : { lat: prev.lat, lng: prev.lng, at: prev.receivedAt };
        if (distance(anchor, { lat, lng }) > Math.max(0, this.now() - anchor.at) / 1000 * 20 + 95) fail('LOCATION_JUMP');
      }
      if (venueGeometry.outsideDistance(room.state.venue, { lat, lng }) > 50) {
        const previous=lastOutside, o={firstAt:previous?previous.firstAt:this.now(),count:previous?previous.count+1:1,sampledAt,sampleSeq,venueRevision:revision};committed=()=>this.outside.set(positionKey(room.id,actor),o);
        const m=room.state.match;
        if(m && !terminal(m)){
          const nick=room.state.members.find(x=>x.id===actor)?.nickname||'成员';
          this.pushHostAlert(room,'boundary:'+actor,`越界提醒：${nick} 已离开活动范围`,'host_boundary');
        }
        if(o.count>=3 && this.now()-o.firstAt>=10000 && m && !terminal(m) && m.phase!=='PAUSED') {
          const isOutSustained = p => {
            const rec = p.id === actor ? o : this.outside.get(positionKey(room.id, p.id));
            return Boolean(rec && (rec.venueRevision || 0) === revision && rec.count >= 3 && this.now() - rec.firstAt >= 10000);
          };
          const activeCats = m.participants.filter(p => p.role === 'cat' && p.status === 'active');
          const activeMice = m.participants.filter(p => p.role === 'mouse' && p.status === 'active');
          if ((activeCats.length > 0 && activeCats.every(isOutSustained)) ||
              (activeMice.length > 0 && activeMice.every(isOutSustained))) {
            m.resumePhase=m.phase; m.remainingMs=Math.max(0,m.endsAt-this.now()); m.phase='PAUSED'; m.pausedAt=this.now(); m.pauseReason='outside_venue'; m.tokens={}; room.state.version++; await this.event(db,m,'PAUSE',{reason:'outside_venue'});
          }
        }
        return {accepted:false,warning:'OUTSIDE_VENUE'};
      }
      const m=room.state.match;
      const activePart=m?.participants.find(p=>p.id===actor);
      if(activePart?.signalGraceUntil)delete activePart.signalGraceUntil;
      if(activePart?.offlineSince)delete activePart.offlineSince;
      const joining=activePart&&activePart.status==='joining'?activePart:null;
      if(joining){joining.status='active';room.state.version++;await this.event(db,m,'JOIN_READY',{playerId:actor,role:joining.role});}
      if(input.matchId===m?.id)await tracks.record(db,room,actor,{lat,lng,accuracy,sampledAt},this.now());
      const anchor = prev?.anchor && (this.now() - prev.anchor.at < 10000) ? prev.anchor : { lat, lng, at: this.now() };
      const point={lat,lng,accuracy,sampledAt,sampleSeq,receivedAt:this.now(),venueRevision:revision,anchor};
      if(prev?.supplyInvalidAt>=sampledAt)point.supplyInvalidAt=prev.supplyInvalidAt;
      if(m?.supply && m.phase==='CHASING' && this.now()<m.endsAt && input.matchId===m.id && m.supply.zone &&
         !this.isReferee(room.state,actor) && m.participants.some(p=>p.id===actor&&p.status==='active'&&p.role!=='referee')) {
        const stay=supply.observe(m,actor,point,lastOutside?null:prev?.supplyStay);
        if(stay && stay.confirmedMs>=supply.DWELL) {
          if(await supply.award(db,m,actor))room.state.version++;
        } else if(stay) point.supplyStay=stay;
      }
      committed=()=>{this.outside.delete(key);this.positions.set(key,point);};
      if(m?.phase==='CHASING'&&visionFor(m.rulesVersion)){
        if(m.participants.some(p=>p.id===actor&&p.role==='mouse'&&p.status==='active'))this.recordRangeClue(room,actor,point);
      }else if(m?.phase==='CHASING'){
        const bucket=Math.floor(this.now()/room.state.rules.intelMs);
        if((!m.intel||m.intel.length===0)&&m.participants.filter(p=>p.role==='mouse'&&p.status==='active').every(p=>p.id===actor||this.fresh(p.id,room.id,revision))){m.intelBucket=-1;this.refreshIntel(room,{[actor]:point});}
        else if(m.intelBucket===bucket&&m.participants.some(p=>p.id===actor&&p.role==='mouse'&&p.status==='active')&&!(m.intel||[]).some(x=>x.id===actor)){
          const latStep=50/111320,lngStep=50/(111320*Math.cos(point.lat*Math.PI/180));
          m.intel=[...(m.intel||[]),{id:actor,cellLat:Math.floor(point.lat/latStep)*latStep,cellLng:Math.floor(point.lng/lngStep)*lngStep,radiusM:50,sampledWindow:bucket,expiresAt:(bucket+1)*room.state.rules.intelMs}];
          room.state.version++;
        }
      }
      return { accepted: true,...(input?.matchId!==undefined?{tracking:tracking()}:{}) };
    },()=>committed?.());
  }
  // Browser controls carry the exact phase/round seen by the host. A retry
  // across a rematch can only replay its receipt, never operate on the new round.
  async control(id, actor, action, guard, apply) {
    return this.mutate(id, actor, async (room, db) => {
      if (guard === undefined) return apply(room, db);
      activity.requireRole(room, actor, true);
      activity.fields(guard, ['commandId','matchId','phase','expectedSeq']);
      if (!isUuid(guard.commandId) || (guard.matchId !== null && !isUuid(guard.matchId)) || !Number.isInteger(guard.expectedSeq)) fail('INVALID_COMMAND');
      const scope = 'desk-control:' + room.id;
      const digest = hash(JSON.stringify([action,guard.matchId,guard.phase,guard.expectedSeq]));
      const prior = await this.receipt(db, scope, actor, guard.commandId, digest);
      if (prior) return prior;
      const current = room.state.match;
      if (guard.matchId !== (current?.id || null)) fail('MATCH_CHANGED');
      if (guard.phase !== (current?.phase || 'LOBBY') || guard.expectedSeq !== (current?.eventSeq || 0)) fail('VERSION_CONFLICT');
      await apply(room, db);
      const result = { matchId:room.state.match.id, phase:room.state.match.phase };
      await this.saveReceipt(db, scope, actor, guard.commandId, digest, result);
      return result;
    });
  }
  async start(id, actor, guard) { return this.control(id, actor, 'start', guard, async (room, db) => {
    if (room.owner_id !== actor) fail('FORBIDDEN'); const s = room.state;
    if (s.match && !terminal(s.match)) fail('IN_PROGRESS');
    const rev = room.state.venueRevision || 0;
    const participantsPool = this.nonRefereeMembers(s);
    const readySet = new Set(participantsPool.filter(p => p.ready && this.lobbyFresh(p.id, room.id, rev)).map(p => p.id));
    if (readySet.size < 2 || (!this.isReferee(s, actor) && !readySet.has(actor))) fail('NOT_READY');
    if (participantsPool.length < s.rules.total) this.resizeLobby(s, participantsPool.length);
    s.rules = nextRoundRules(s.rules);
    this.syncLobbyRoles(s);
    const readyCats = participantsPool.filter(p => readySet.has(p.id) && s.lobbyRoles[p.id] === 'cat');
    const readyMice = participantsPool.filter(p => readySet.has(p.id) && s.lobbyRoles[p.id] === 'mouse');
    if (readyCats.length === 0) {
      const swapOut = readyMice[readyMice.length - 1];
      const unreadyCat = participantsPool.find(p => !readySet.has(p.id) && s.lobbyRoles[p.id] === 'cat');
      if (swapOut && unreadyCat) { s.lobbyRoles[swapOut.id] = 'cat'; s.lobbyRoles[unreadyCat.id] = 'mouse'; }
      else if (swapOut) { s.lobbyRoles[swapOut.id] = 'cat'; s.rules.cats = Math.max(1, s.rules.cats + 1); s.rules.mice = Math.max(1, participantsPool.length - s.rules.cats); }
    } else if (readyMice.length === 0) {
      const swapOut = readyCats[readyCats.length - 1];
      const unreadyMouse = participantsPool.find(p => !readySet.has(p.id) && s.lobbyRoles[p.id] === 'mouse');
      if (swapOut && unreadyMouse) { s.lobbyRoles[swapOut.id] = 'mouse'; s.lobbyRoles[unreadyMouse.id] = 'cat'; }
      else if (swapOut) { s.lobbyRoles[swapOut.id] = 'mouse'; s.rules.mice = Math.max(1, s.rules.mice + 1); s.rules.cats = Math.max(1, participantsPool.length - s.rules.mice); }
    }
    if (Number.isInteger(s.rules.target) && s.rules.target > s.rules.mice) s.rules.target = targetFor(s.rules.mice);
    const now = this.now(), joinDeadline = now + Math.max(s.rules.hidingMs, 90000);
    const assignedParticipants = participantsPool.map(p => readySet.has(p.id)
      ? { id: p.id, role: s.lobbyRoles[p.id], status: 'active', ...(p.simulated?{simulated:true}:{}) }
      : { id: p.id, role: s.lobbyRoles[p.id], status: 'joining', joinDeadline, fromLobby: true, ...(p.simulated?{simulated:true}:{}) });
    const initialTarget = Number.isInteger(s.rules.target) && s.rules.target >= 1 && s.rules.target <= s.rules.mice ? s.rules.target : targetFor(s.rules.mice);
    const targetRatio = Number.isInteger(s.rules.target) && s.rules.target !== targetFor(s.rules.mice) ? initialTarget / s.rules.mice : 0.6;
    const m = { id: crypto.randomUUID(), phase: 'HIDING', endsAt: now + s.rules.hidingMs, lastTickAt: now, participants: assignedParticipants, target: initialTarget, targetRatio, captured: 0, eventSeq: 0, publicEvents: [], tokens: {}, usedTokens: {}, pauseUsedMs: 0, vision: s.rules.vision };
    m.playerScores = {};
    if (s.supplyConfig?.enabled) m.supply = supply.begin(s.supplyConfig, s.rules.chasingMs);
    m.startedAt=now;m.rulesVersion=s.rules.version;m.hidingMs=s.rules.hidingMs;m.capturedSpectate=!!s.rules.capturedSpectate;m.trackVersion='tracks-v1';m.trackSegment=0;m.settings={mouseTeamVision:false,...(m.supply?{supplyRules:supply.VERSION}:{})};m.venue=structuredClone(s.venue);m.mapCalibration=structuredClone(s.mapCalibration||null);m.initialTeams={cats:s.rules.cats,mice:s.rules.mice};m.joinPolicy='reinforce-v2';m.targetMouseCount=s.rules.mice;s.match = m; s.history.push(m.id); if (s.history.length > 50) s.history = s.history.slice(-50); s.version++; await this.event(db, m, 'START', { phase: m.phase, rule:activity.rule(m) }); return this.view(room, actor);
  }); }
  async lobbySwap(id, actor, input) {
    return this.mutate(id, actor, room => {
      const s = room.state;
      if (room.owner_id !== actor && !this.isReferee(s, actor)) fail('FORBIDDEN');
      if (s.match && !terminal(s.match)) fail('IN_PROGRESS');
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID_CONFIG');
      if (Object.keys(input).some(k => !['playerId', 'targetRole', 'playerA', 'playerB', 'expectedVersion'].includes(k))) fail('INVALID_CONFIG');
      if (input.expectedVersion !== undefined && input.expectedVersion !== s.version) fail('VERSION_CONFLICT');
      this.syncLobbyRoles(s);
      if (input.playerId !== undefined || input.targetRole !== undefined) {
        if (!isUuid(input.playerId) || !['cat', 'mouse'].includes(input.targetRole)) fail('INVALID_CONFIG');
        if (this.isReferee(s, input.playerId) || !s.members.some(p => p.id === input.playerId)) fail('NOT_MEMBER');
        if (s.lobbyRoles[input.playerId] === input.targetRole) return this.view(room, actor);
        if (s.rules.total === 2) {
          const other = this.nonRefereeMembers(s).find(p => p.id !== input.playerId);
          if (other) {
            s.lobbyRoles = { [input.playerId]: input.targetRole, [other.id]: input.targetRole === 'cat' ? 'mouse' : 'cat' };
            s.version++;
            return this.view(room, actor);
          }
        }
        const nextRoles = { ...s.lobbyRoles, [input.playerId]: input.targetRole };
        const assignedCats = Object.values(nextRoles).filter(r => r === 'cat').length;
        const assignedMice = Object.values(nextRoles).filter(r => r === 'mouse').length;
        if (assignedCats > s.rules.total - 1 || assignedMice > s.rules.total - 1) fail('INVALID_TEAMS');
        let newCats = s.rules.cats, newMice = s.rules.mice;
        if (assignedCats > newCats) { newCats = assignedCats; newMice = s.rules.total - newCats; }
        else if (assignedMice > newMice) { newMice = assignedMice; newCats = s.rules.total - newMice; }
        if (newCats < 1 || newMice < 1 || newCats + newMice !== s.rules.total) fail('INVALID_TEAMS');
        s.lobbyRoles = nextRoles;
        if (newCats !== s.rules.cats || newMice !== s.rules.mice) {
          s.rules = { ...s.rules, cats: newCats, mice: newMice, ...(s.rules.target !== undefined ? { target: targetFor(newMice) } : {}) };
          s.baseRules = structuredClone(s.rules);
        }
        s.version++;
        return this.view(room, actor);
      }
      if (input.playerA !== undefined || input.playerB !== undefined) {
        if (!isUuid(input.playerA) || !isUuid(input.playerB) || input.playerA === input.playerB) fail('INVALID_CONFIG');
        if (this.isReferee(s, input.playerA) || this.isReferee(s, input.playerB) || !s.members.some(p => p.id === input.playerA) || !s.members.some(p => p.id === input.playerB)) fail('NOT_MEMBER');
        const tmp = s.lobbyRoles[input.playerA];
        s.lobbyRoles[input.playerA] = s.lobbyRoles[input.playerB];
        s.lobbyRoles[input.playerB] = tmp;
        s.version++;
        return this.view(room, actor);
      }
      fail('INVALID_CONFIG');
    });
  }
  async becomeReferee(id, actor) {
    return this.mutate(id, actor, async (room, db, member) => {
      const s = room.state, m = s.match;
      if (room.owner_id !== actor) fail('FORBIDDEN');
      if (!m || terminal(m)) fail('NO_ACTIVE_MATCH');
      if ((s.hostMode || 'player') !== 'player') fail('ALREADY_REFEREE');
      const p = m.participants.find(x => x.id === actor);
      if (p) {
        if (p.status === 'captured') m.captured = Math.max(0, m.captured - 1);
        p.status = 'left';
        p.role = 'referee';
        p.isReferee = true;
      }
      for (const [k, v] of Object.entries(m.tokens || {})) if (v.target === actor) delete m.tokens[k];
      s.hostMode = 'referee';
      s.refereeId = actor;
      member.ready = false;
      this.recalcActiveTargets(s, m);
      if (m.targetMouseCount === 0) m.target = 0;
      this.pushNotice(s, '房主已退赛并转为裁判控场', 'system');
      s.version++;
      await this.event(db, m, 'BECOME_REFEREE', { playerId: actor, cats: s.rules.cats, mice: s.rules.mice, target: m.target, captured: m.captured });
      if (m.targetMouseCount > 0 && m.captured >= m.target) {
        m.phase = 'FINISHED'; m.outcome = 'cat_win'; m.reason = 'capture_target'; m.endedAt = this.now(); m.tokens = {}; s.version++;
        await this.event(db, m, 'RESULT', { outcome: m.outcome, reason: m.reason });
      } else {
        await this.settleDepletedTeams(room, db);
      }
      return this.view(room, actor);
    });
  }
  async ruling(id, actor, input) {
    let removedPosKey = null;
    return this.mutate(id, actor, async (room, db) => {
      const s = room.state, m = s.match;
      if (!this.canManage(room, actor)) fail('FORBIDDEN');
      if (!m || terminal(m)) fail('NO_ACTIVE_MATCH');
      if (input?.matchId !== undefined && input.matchId !== m.id) fail('MATCH_CHANGED');
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['commandId', 'matchId', 'playerId', 'action', 'note'].includes(k)) || !validUuid(input.commandId) || !isUuid(input.playerId) || !['to_cat', 'to_mouse', 'revive', 'remove'].includes(input.action)) fail('INVALID_RULING');
      let note = null;
      if (input.note !== undefined) {
        if (typeof input.note !== 'string') fail('INVALID_RULING');
        const trimmed = input.note.trim();
        if (trimmed.length > 60 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(trimmed)) fail('INVALID_RULING');
        if (trimmed) note = trimmed;
      }
      const scope = 'ruling:' + m.id, digest = hash(JSON.stringify({ playerId: input.playerId, action: input.action, note }));
      const prior = await this.receipt(db, scope, actor, input.commandId, digest);
      if (prior) return this.view(room, actor);
      const target = m.participants.find(p => p.id === input.playerId && p.role !== 'referee');
      if (!target) fail('NOT_MEMBER');
      const nick = s.members.find(x => x.id === target.id)?.nickname || '玩家';
      if (!m.score) m.score=activity.score(m);
      let noticeText;
      if (input.action === 'remove') {
        if (target.status === 'captured') fail('ALREADY_CAPTURED');
        if (target.status !== 'left') {
          target.status = 'left';
          delete target.signalGraceUntil;
          delete target.offlineSince;
          const mem = s.members.find(x => x.id === target.id);
          if (mem) mem.ready = false;
        }
        for (const [k, v] of Object.entries(m.tokens || {})) if (v.target === target.id) delete m.tokens[k];
        if (target.id !== room.owner_id) await this.clearDeskAccess(db, room, target.id);
        removedPosKey = positionKey(room.id, target.id);
        noticeText = `裁判判罚：${nick} 已移出本场`;
      } else if (input.action === 'to_cat') {
        if (target.status === 'captured') m.captured = Math.max(0, m.captured - 1);
        delete target.leftRoom;
        target.role = 'cat'; target.status = 'active';
        for (const [k, v] of Object.entries(m.tokens || {})) if (v.target === target.id) delete m.tokens[k];
        noticeText = `裁判判罚：${nick} 已调整为猫队`;
      } else if (input.action === 'to_mouse') {
        if (target.status === 'captured') m.captured = Math.max(0, m.captured - 1);
        delete target.leftRoom;
        target.role = 'mouse'; target.status = 'active';
        noticeText = `裁判判罚：${nick} 已调整为鼠队`;
      } else {
        if (target.status === 'captured') m.captured = Math.max(0, m.captured - 1);
        delete target.leftRoom;
        target.role = 'mouse'; target.status = 'active';
        noticeText = `裁判判罚：${nick} 已复活并回到鼠队`;
      }
      if (target.status === 'active') {
        delete target.offlineSince;
        if (!this.fresh(target.id, room.id, s.venueRevision || 0)) {
          target.signalGraceUntil = this.now() + 30000;
          this.touch(target.id);
        } else {
          delete target.signalGraceUntil;
        }
      }
      this.recalcActiveTargets(s, m);
      if (m.targetMouseCount === 0) m.target = 0;
      this.pushNotice(s, noticeText, 'ruling');
      s.version++;
      const ruling = { playerId: target.id, action: input.action, role: target.role, status: target.status, captured: m.captured, target: m.target };
      await this.event(db, m, 'RULING', { ...ruling, actor, ...(note ? { note } : {}) }, ruling);
      if (m.targetMouseCount > 0 && m.captured >= m.target) {
        m.phase = 'FINISHED'; m.outcome = 'cat_win'; m.reason = 'capture_target'; m.endedAt = this.now(); m.tokens = {}; s.version++;
        await this.event(db, m, 'RESULT', { outcome: m.outcome, reason: m.reason });
      } else {
        await this.settleDepletedTeams(room, db);
      }
      const result = this.view(room, actor);
      await this.saveReceipt(db, scope, actor, input.commandId, digest, result);
      return result;
    }, () => {
      if (removedPosKey) {
        this.positions.delete(removedPosKey);
        this.outside.delete(removedPosKey);
        this.qualityReports.delete(removedPosKey);
        this.seenOpponents.delete(removedPosKey);
      }
    });
  }
  async broadcast(id, actor, input) {
    return this.mutate(id, actor, async (room, db) => {
      const s = room.state, m = s.match;
      if (!this.canManage(room, actor)) fail('FORBIDDEN');
      if (!m || terminal(m)) fail('NO_ACTIVE_MATCH');
      if (input?.matchId !== undefined && input.matchId !== m.id) fail('MATCH_CHANGED');
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['commandId', 'matchId', 'preset'].includes(k)) || !validUuid(input.commandId) || !Object.prototype.hasOwnProperty.call(BROADCAST_PRESETS, input.preset)) fail('INVALID_BROADCAST');
      const scope = 'broadcast:' + m.id, digest = hash(JSON.stringify({ preset: input.preset }));
      const prior = await this.receipt(db, scope, actor, input.commandId, digest);
      if (prior) return this.view(room, actor);
      if (input.preset === 'pause_hold' && m.phase !== 'PAUSED') {
        m.resumePhase = m.phase; m.remainingMs = Math.max(0, m.endsAt - this.now()); m.phase = 'PAUSED'; m.pausedAt = this.now(); m.pauseReason = 'referee'; m.tokens = {};
        await this.event(db, m, 'PAUSE', { reason: 'referee' });
      }
      const text = BROADCAST_PRESETS[input.preset];
      this.pushNotice(s, text, input.preset);
      m.announcement = { text, seq:m.eventSeq+1, at:this.now() };
      s.version++;
      await this.event(db, m, 'BROADCAST', { preset: input.preset, text });
      const result = this.view(room, actor);
      await this.saveReceipt(db, scope, actor, input.commandId, digest, result);
      return result;
    });
  }
  async extendTime(id, actor, input, {allowTen=false}={}) {
    return this.mutate(id, actor, async (room, db) => {
      const s = room.state, m = s.match;
      if (!this.canManage(room, actor)) fail('FORBIDDEN');
      if (!m || terminal(m)) fail('NO_ACTIVE_MATCH');
      if (input?.matchId !== undefined && input.matchId !== m.id) fail('MATCH_CHANGED');
      if (m.phase !== 'CHASING' && !(m.phase === 'PAUSED' && m.resumePhase === 'CHASING')) fail('NOT_CHASING');
      const allowedMinutes = [-5, -2, 2, 5, ...(allowTen ? [10] : [])];
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['commandId', 'matchId', 'minutes'].includes(k)) || !validUuid(input.commandId) || !allowedMinutes.includes(input.minutes)) fail('INVALID_EXTEND');
      const scope = 'extend:' + m.id, digest = hash(JSON.stringify({ minutes: input.minutes }));
      const prior = await this.receipt(db, scope, actor, input.commandId, digest);
      if (prior) return this.view(room, actor);
      const addMs = input.minutes * 60000;
      const currentRem = m.phase === 'PAUSED' ? (m.remainingMs || 0) : Math.max(0, m.endsAt - this.now());
      const floor = addMs < 0 ? Math.min(currentRem, 10000) : 10000;
      const nextRem = Math.max(floor, currentRem + addMs);
      const actualDelta = nextRem - currentRem;
      if (addMs > 0 && (m.extendedMs || 0) + actualDelta > 1800000) fail('EXTEND_LIMIT_REACHED');
      m.extendedMs = (m.extendedMs || 0) + actualDelta;
      if (m.phase === 'PAUSED') m.remainingMs = nextRem;
      else m.endsAt = this.now() + nextRem;
      const text = addMs > 0 ? `裁判已将本局时间延长 ${input.minutes} 分钟` : `裁判已将本局时间缩短 ${Math.abs(input.minutes)} 分钟`;
      this.pushNotice(s, text, 'extend');
      s.version++;
      await this.event(db, m, 'EXTEND', { minutes: input.minutes, addMs });
      const result = this.view(room, actor);
      await this.saveReceipt(db, scope, actor, input.commandId, digest, result);
      return result;
    });
  }
  async finishNow(id, actor, input) {
    return this.mutate(id, actor, async (room, db) => {
      const s = room.state, m = s.match;
      if (!this.canManage(room, actor)) fail('FORBIDDEN');
      if (!m) fail('NO_ACTIVE_MATCH');
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !['commandId', 'matchId'].includes(k)) || !validUuid(input.commandId)) fail('INVALID_COMMAND');
      if (input.matchId !== undefined && input.matchId !== m.id) fail('MATCH_CHANGED');
      const scope = 'finish:' + m.id, digest = hash(JSON.stringify({ finish: true }));
      const prior = await this.receipt(db, scope, actor, input.commandId, digest);
      if (prior) return this.view(room, actor);
      if (terminal(m)) fail('NO_ACTIVE_MATCH');
      m.phase = 'FINISHED';
      m.outcome = m.captured >= m.target ? 'cat_win' : 'mouse_win';
      m.reason = m.captured >= m.target ? 'capture_target' : 'host_finish';
      m.endedAt = this.now();
      m.tokens = {};
      s.version++;
      this.pushNotice(s, '主持人已提前结束本局并完成结算', 'ruling');
      await this.event(db, m, 'RESULT', { outcome: m.outcome, reason: m.reason });
      const result = this.view(room, actor);
      await this.saveReceipt(db, scope, actor, input.commandId, digest, result);
      return result;
    });
  }
  async event(db, m, kind, payload, playerPayload = payload) { if(kind==='PAUSE'||kind==='RESUME')m.trackSegment=(m.trackSegment||0)+1;m.eventSeq++; const e = { seq: m.eventSeq, kind, payload:playerPayload, at: this.now() }; if(playerPayload!==null)m.publicEvents.push(e); if(m.publicEvents.length>32)m.publicEvents=m.publicEvents.slice(-32); await db.query('INSERT INTO events VALUES ($1,$2,$3,$4,$5)', [m.id, e.seq, kind, JSON.stringify(payload), e.at]); }
  async settleDepletedTeams(room, db) {
    const m = room.state.match;
    if (!m || terminal(m)) return false;
    const miceLeft = m.participants.some(p => p.role === 'mouse' && ['active', 'joining'].includes(p.status));
    if (!miceLeft) {
      if (m.captured > 0) {
        m.phase = 'FINISHED'; m.outcome = 'cat_win'; m.reason = 'all_mice_eliminated'; m.endedAt = this.now(); m.tokens = {}; room.state.version++;
        await this.event(db, m, 'RESULT', { outcome: 'cat_win', reason: 'all_mice_eliminated' });
      } else {
        await this.cancelInside(room, db, 'no_active_mice');
      }
      return true;
    }
    const catsLeft = m.participants.some(p => p.role === 'cat' && ['active', 'joining'].includes(p.status));
    if (!catsLeft) {
      await this.cancelInside(room, db, 'no_active_cats');
      return true;
    }
    return false;
  }
  async tick(room, db) {
    const m = room.state.match; if (!m || terminal(m)) return;
    let expiredLobby = false;
    for(const p of m.participants)if(p.status==='joining'&&this.now()>=p.joinDeadline){p.status='left';if(p.fromLobby)expiredLobby=true;if(p.id!==room.owner_id)await this.clearDeskAccess(db,room,p.id);room.state.version++;await this.event(db,m,'JOIN_EXPIRED',{playerId:p.id});}
    if(expiredLobby){
      this.recalcActiveTargets(room.state,m);
      if(m.targetMouseCount>0&&m.captured>=m.target){
        m.phase='FINISHED';m.outcome='cat_win';m.reason='capture_target';m.endedAt=this.now();m.tokens={};room.state.version++;
        await this.event(db,m,'RESULT',{outcome:m.outcome,reason:m.reason});
        return;
      }
    }
    if(await this.settleDepletedTeams(room, db))return;
    if (m.phase === 'PAUSED') { if (!['server_restart', 'referee', 'emergency'].includes(m.pauseReason) && m.pauseUsedMs + this.now() - m.pausedAt >= room.state.rules.pauseBudgetMs) await this.cancelInside(room, db, 'pause_budget'); return; }
    m.lastTickAt=this.now();
    if (m.phase === 'CHASING' && this.now() >= m.endsAt) { m.phase = 'FINISHED'; m.outcome = 'mouse_win'; m.reason = 'deadline'; m.endedAt = this.now(); m.tokens = {}; room.state.version++; await this.event(db, m, 'RESULT', { outcome: m.outcome, reason: m.reason }); return; }
    const now = this.now();
    const isLost = (p, thresholdMs) => {
      if (p.status !== 'active' || (p.signalGraceUntil && now < p.signalGraceUntil)) return false;
      const pos = this.positions.get(positionKey(room.id, p.id));
      const staleMs = pos ? now - pos.receivedAt : Infinity;
      const seenMs = now - (this.lastSeen.get(p.id) || 0);
      return !pos || staleMs > thresholdMs || seenMs > thresholdMs;
    };
    for (const p of m.participants) {
      if (p.status !== 'active') continue;
      if (!isLost(p, 20000)) {
        if (p.offlineSince) delete p.offlineSince;
        continue;
      }
      const nick = room.state.members.find(x => x.id === p.id)?.nickname || '成员';
      this.pushHostAlert(room, 'signal:' + p.id, `信号提醒：${nick} 定位已失联`, 'host_signal');
      const key = positionKey(room.id, p.id);
      const pos = this.positions.get(key);
      const lastActivity = Math.min(pos ? pos.receivedAt : 0, this.lastSeen.get(p.id) || 0);
      const baseFloor = Math.max(m.resumedAt || 0, m.startedAt || 0, p.signalGraceUntil || 0);
      const silentSince = p.offlineSince || Math.max(baseFloor, lastActivity);
      if (!p.offlineSince) p.offlineSince = silentSince;
      if (now - silentSince >= this.disconnectDropMs) {
        p.status = 'left';
        delete p.signalGraceUntil;
        delete p.offlineSince;
        const mem = room.state.members.find(x => x.id === p.id);
        if (mem) mem.ready = false;
        if (p.id !== room.owner_id) await this.clearDeskAccess(db, room, p.id);
        for (const [tk, tv] of Object.entries(m.tokens || {})) if (tv.target === p.id) delete m.tokens[tk];
        if (room._dropKeys) room._dropKeys.push(key);
        else this.dropPlayerKeys([key]);
        this.recalcActiveTargets(room.state, m);
        this.pushNotice(room.state, `成员 ${nick} 失联超过 3 分钟，已自动移出本场`, 'host_signal');
        room.state.version++;
        await this.event(db, m, 'LEAVE', { playerId: p.id, reason: 'timeout' });
        if (m.targetMouseCount > 0 && m.captured >= m.target) {
          m.phase = 'FINISHED'; m.outcome = 'cat_win'; m.reason = 'capture_target'; m.endedAt = now; m.tokens = {}; room.state.version++;
          await this.event(db, m, 'RESULT', { outcome: m.outcome, reason: m.reason });
          return;
        }
        if (await this.settleDepletedTeams(room, db)) return;
      }
    }
    const activeCats = m.participants.filter(p => p.role === 'cat' && p.status === 'active');
    const activeMice = m.participants.filter(p => p.role === 'mouse' && p.status === 'active');
    if ((activeCats.length > 0 && activeCats.every(p => isLost(p, 30000))) ||
        (activeMice.length > 0 && activeMice.every(p => isLost(p, 30000)))) {
      m.resumePhase=m.phase; m.remainingMs=Math.max(0,m.endsAt-now); m.phase='PAUSED'; m.pausedAt=now; m.pauseReason='lost_position'; m.tokens={}; room.state.version++;
      await this.event(db,m,'PAUSE',{reason:'lost_position'}); return;
    }
    const rangeMatch=visionFor(m.rulesVersion);
    if (m.phase === 'CHASING'&&!rangeMatch) this.refreshIntel(room);
    if(m.phase==='CHASING')this.supplyWindow(room);
    if (this.now() < m.endsAt) return;
    if (m.phase === 'HIDING') {
      m.phase = 'CHASING'; m.endsAt += room.state.rules.chasingMs; room.state.version++;
      this.supplyWindow(room);
      if(rangeMatch){
        for(const p of m.participants){
          if(p.role!=='mouse'||p.status!=='active')continue;
          const pos=this.fresh(p.id,room.id,room.state.venueRevision||0);
          if(pos)this.recordRangeClue(room,p.id,pos);
        }
      }else this.refreshIntel(room);
      await this.event(db, m, 'CHASING', {});
    }
  }
  recordRangeClue(room,actor,point){
    const {match,rules:{intelMs}}=room.state;
    const bucket=Math.floor(this.now()/intelMs);
    if(match.intelBucket!==bucket){match.intelBucket=bucket;match.intel=[];}
    const index=match.intel.findIndex(clue=>clue.id===actor);
    if(index<0)match.intel.push(visibility.makeClue(actor,point,bucket,intelMs));
    else if(!visibility.containsClue(match.intel[index],point))match.intel[index]=visibility.makeClue(actor,point,bucket,intelMs);
  }
  refreshIntel(room,override={}) {
    const m = room.state.match, bucket = Math.floor(this.now() / room.state.rules.intelMs);
    if (m.intelBucket === bucket) return;
    m.intelBucket = bucket; m.intel = [];
    const rev = room.state.venueRevision || 0;
    for (const p of m.participants.filter(x => x.role === 'mouse' && x.status === 'active')) {
      const key = positionKey(room.id, p.id), rawPos = this.positions.get(key), out = this.outside.get(key);
      const recentValid = rawPos && (rawPos.venueRevision || 0) === rev && (!out || (out.venueRevision || 0) !== rev) && this.now() - rawPos.receivedAt <= 30000 ? rawPos : null;
      const pos = override[p.id] || this.fresh(p.id, room.id, rev) || recentValid; if (!pos) continue;
      const latStep = 50 / 111320, lngStep = 50 / (111320 * Math.cos(pos.lat * Math.PI / 180));
      m.intel.push({ id: p.id, cellLat: Math.floor(pos.lat / latStep) * latStep, cellLng: Math.floor(pos.lng / lngStep) * lngStep, radiusM: 50, sampledWindow: bucket, expiresAt: (bucket + 1) * room.state.rules.intelMs });
    }
    room.state.version++;
  }
  async token(id, actor) { return this.mutate(id, actor, room => {
    const m = room.state.match, p = m?.participants.find(p => p.id === actor);
    if (!m || m.phase !== 'CHASING' || this.now()>=m.endsAt || p?.role !== 'mouse' || p.status !== 'active') fail('TOKEN_UNAVAILABLE');
    for (const [key, value] of Object.entries(m.tokens)) if (value.target === actor || value.expiresAt <= this.now()) delete m.tokens[key];
    const token = crypto.randomBytes(24).toString('base64url'); m.tokens[hash(token)] = { target: actor, expiresAt: this.now() + room.state.rules.tokenMs };
    return { roomId:room.id,matchId: m.id, token, expiresAt: m.tokens[hash(token)].expiresAt,serverTime:this.now() };
  }); }
  async capture(id, actor, input) { return this.mutate(id, actor, async (room, db) => {
    const m = room.state.match; if (!m) fail('NO_MATCH');
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail('INVALID_COMMAND');
    const commandId = input.commandId; if (!validUuid(commandId)) fail('INVALID_COMMAND');
    const digest=hash(JSON.stringify({matchId:input.matchId,token:input.token})),scope='capture:'+m.id;
    const receipt=await this.receipt(db,scope,actor,commandId,digest);if(receipt)return receipt;
    const prior = await db.query('SELECT result FROM commands WHERE match_id=$1 AND actor_id=$2 AND command_id=$3', [m.id, actor, commandId]);
    if (prior.rows[0]) return prior.rows[0].result;
    if (input.matchId !== m.id || typeof input.token !== 'string' || !input.token || input.token.length > 128) fail('INVALID_TOKEN');
    if (m.phase !== 'CHASING' || this.now()>=m.endsAt) fail('NOT_CHASING');
    const cat = m.participants.find(p => p.id === actor); if (cat?.role !== 'cat' || cat.status !== 'active') fail('FORBIDDEN');
    const tokenHash=hash(input.token);
    if (m.usedTokens[tokenHash]) fail('ALREADY_CAPTURED');
    const proof = m.tokens[tokenHash]; if (!proof || proof.expiresAt <= this.now()) fail('INVALID_TOKEN');
    const mouse = m.participants.find(p => p.id === proof.target); if (mouse?.status !== 'active') fail('ALREADY_CAPTURED');
    const a = this.capturePos(actor,room.id,room.state.venueRevision||0), b = this.capturePos(mouse.id,room.id,room.state.venueRevision||0); if (!a || !b || a.accuracy > 80 || b.accuracy > 80 || distance(a, b) > 75) fail('LOCATION_REQUIRED');
    const awarded = activity.awardCapture(m);
    await activity.ensurePlayerScores(db,m);
    m.playerScores[actor]=(m.playerScores[actor] || 0)+awarded;
    delete m.tokens[tokenHash]; m.usedTokens[tokenHash]=mouse.id; mouse.status = 'captured'; m.captured++; room.state.version++;
    await this.event(db, m, 'CAPTURE', { catId: actor, mouseId: mouse.id, captured: m.captured, points:awarded, revision:m.ruleRevision || 1 });
    // 裁决地点与轨迹同期限保存，公开事件只携带原有的抓捕结果。
    await db.query('INSERT INTO match_capture_sites VALUES ($1,$2,$3,$4,$5)',[m.id,m.eventSeq,this.now(),b.lat,b.lng]);
    if (m.captured >= m.target) { m.phase = 'FINISHED'; m.outcome = 'cat_win'; m.reason = 'capture_target'; m.endedAt = this.now(); m.tokens = {}; await this.event(db, m, 'RESULT', { outcome: m.outcome, reason: m.reason }); }
    else await this.settleDepletedTeams(room, db);
    const result = { accepted: true, matchId: m.id, captured: m.captured, outcome: m.outcome || null };
    await db.query('INSERT INTO commands (match_id, actor_id, command_id, result, created_at) VALUES ($1,$2,$3,$4,$5)', [m.id, actor, commandId, JSON.stringify(result), this.now()]);await this.saveReceipt(db,scope,actor,commandId,digest,result);return result;
  }); }
  async pause(id, actor, reason, guard) { return this.control(id, actor, reason==='emergency'?'pause-emergency':'pause', guard, async (room, db) => {
    const m = room.state.match; if (!m || terminal(m) || m.phase!=='PAUSED' && this.now()>=m.endsAt) fail('NO_ACTIVE_MATCH');
    const isOwner = room.owner_id === actor;
    if (isOwner) {
      if (reason !== undefined && reason !== 'host' && reason !== 'referee' && reason !== 'emergency') fail('INVALID_CONFIG');
    } else {
      if (reason !== 'emergency' || !m.participants.some(p => p.id === actor && p.status === 'active')) fail('FORBIDDEN');
      m.emergencyActors = m.emergencyActors || [];
      if (m.emergencyActors.includes(actor)) fail('PAUSE_LIMIT_REACHED');
    }
    if (m.phase === 'PAUSED') return this.view(room, actor);
    if (!isOwner) m.emergencyActors.push(actor);
    m.resumePhase = m.phase; m.remainingMs = Math.max(0, m.endsAt - this.now()); m.phase = 'PAUSED'; m.pausedAt = this.now(); m.pauseReason = reason || 'host'; m.tokens = {}; room.state.version++; await this.event(db, m, 'PAUSE', { reason: m.pauseReason }); return this.view(room, actor);
  }); }
  async resume(id, actor, guard) { return this.control(id, actor, 'resume', guard, async (room, db) => {
    if (!this.canManage(room, actor)) fail('FORBIDDEN'); const m = room.state.match; if (m?.phase !== 'PAUSED') fail('NOT_PAUSED');
    if (!['server_restart', 'referee', 'emergency'].includes(m.pauseReason)) {
      m.pauseUsedMs += this.now() - m.pausedAt;
      if (m.pauseUsedMs > room.state.rules.pauseBudgetMs) return this.cancelInside(room, db, 'pause_budget');
    }
    const rev = room.state.venueRevision || 0;
    if (m.pauseReason === 'outside_venue') {
      const isOut = p => this.outside.get(positionKey(room.id, p.id))?.venueRevision === rev;
      const cats = m.participants.filter(p => p.role === 'cat' && p.status === 'active');
      const mice = m.participants.filter(p => p.role === 'mouse' && p.status === 'active');
      if ((cats.length > 0 && cats.every(isOut)) || (mice.length > 0 && mice.every(isOut))) fail('LOCATION_REQUIRED');
    }
    const isFreshOrGrace = p => (p.signalGraceUntil && this.now() < p.signalGraceUntil) || !!this.fresh(p.id, room.id, room.state.venueRevision || 0);
    const activeCats = m.participants.filter(p => p.role === 'cat' && p.status === 'active');
    const activeMice = m.participants.filter(p => p.role === 'mouse' && p.status === 'active');
    if ((activeCats.length > 0 && !activeCats.some(isFreshOrGrace)) ||
        (activeMice.length > 0 && !activeMice.some(isFreshOrGrace))) fail('LOCATION_REQUIRED');
    for (const p of m.participants) {
      if (p.offlineSince) delete p.offlineSince;
      if (p.status === 'active' && !isFreshOrGrace(p)) {
        p.signalGraceUntil = this.now() + 30000;
        this.touch(p.id);
      }
    }
    m.resumedAt = this.now();
    m.phase = m.resumePhase; m.endsAt = this.now() + m.remainingMs; m.lastTickAt=this.now(); m.pauseReason = null; room.state.version++; await this.event(db, m, 'RESUME', {}); return this.view(room, actor);
  }); }
  async cancelInside(room, db, reason, staff) {
    const m=room.state.match;
    m.phase='CANCELLED';m.outcome='cancelled';m.reason=reason;m.endedAt=this.now();m.tokens={};room.state.version++;
    const result={outcome:'cancelled',reason};
    await this.event(db,m,'RESULT',staff?{...result,...staff}:result,result);
    return {matchId:m.id,outcome:'cancelled'};
  }
  async cancel(id, actor, guard) { return this.control(id, actor, 'cancel', guard, async (room, db) => { if (room.owner_id !== actor) fail('FORBIDDEN'); if (!room.state.match || terminal(room.state.match)) fail('NO_ACTIVE_MATCH'); return this.cancelInside(room, db, 'host_cancel'); }); }
  resizeLobby(s,total) {
    const base=s.baseRules || (s.baseRules=structuredClone(s.rules));
    const cats = Math.max(1, Math.min(total - 1, Math.round(total * base.cats / base.total)));
    const mice = total - cats;
    const target = base.target && base.mice ? Math.max(1, Math.min(mice, Math.ceil(mice * base.target / base.mice - 1e-9))) : targetFor(mice);
    s.rules = { ...s.rules, total, cats, mice, ...(s.rules.target !== undefined ? { target } : {}) };
  }
  shrinkRulesAfterExit(s) {
    if (s.baseRules && s.rules.total > s.baseRules.total) {
      this.resizeLobby(s,Math.max(s.baseRules.total,this.nonRefereeMembers(s).length));
    }
  }
  // Call only inside a transaction holding the rooms row lock. Emit deletion after commit.
  async deleteLockedRoom(room, db, reason, {confirmation,staff,alreadyTicked=false}={}) {
    const match=room.state.match,wasTerminal=terminal(match);
    if(match&&!wasTerminal&&!alreadyTicked)await this.tick(room,db);
    if(confirmation){
      if(confirmation.expectedMatchId!==(match?.id||null))fail('MATCH_CHANGED');
      if(confirmation.expectedVersion!==room.state.version)fail('VERSION_CONFLICT');
    }
    if(match){
      if(!terminal(match)){
        if(reason==='owner_deleted')fail('IN_PROGRESS');
        await this.cancelInside(room,db,reason,staff);
      }
      await this.archiveRound(room,db,!wasTerminal);
    }
    await db.query('DELETE FROM rooms WHERE id=$1',[room.id]);
    room._deleted=true;
  }
  afterRoomDeleted(room) {
    const prefix=room.id+':';
    for(const cache of [this.positions,this.outside,this.qualityReports,this.seenOpponents]){
      for(const key of cache.keys())if(key.startsWith(prefix))cache.delete(key);
    }
    const change={roomId:room.id,ownerId:room.owner_id,deleted:true};
    this.updates.emit('roomDeleted',change);
    this.updates.emit('room',change);
  }
  async deleteRoom(id, actor, organizer) {
    if(organizer){
      const guard=organizer.confirmation;
      activity.fields(guard,['expectedMatchId','expectedVersion']);
      if((guard.expectedMatchId!==null&&!isUuid(guard.expectedMatchId))||
         !Number.isSafeInteger(guard.expectedVersion)||guard.expectedVersion<1)fail('INVALID_COMMAND');
    }
    const deleted=await this.store.tx(async db=>{
      const room=await this.store.room(id,db,true);
      if(!room)fail('ROOM_NOT_FOUND');
      const operator=organizer?.platform===true&&this.isWorkspaceOperator(actor);
      if(!organizer&&!room.state.members.some(p=>p.id===actor))fail('NOT_MEMBER');
      if(room.owner_id!==actor&&!operator)fail('FORBIDDEN');
      const reason=organizer?'organizer_deleted':'owner_deleted';
      await this.deleteLockedRoom(room,db,reason,{confirmation:organizer?.confirmation,staff:{actor,role:operator?'operator':'host'}});
      return room;
    });
    this.afterRoomDeleted(deleted);
    return {deleted:true,roomId:deleted.id};
  }
  async kick(id, actor, targetId) {
    let kickedRoomId;
    const result = await this.mutate(id, actor, async (room, db) => {
      if (room.owner_id !== actor) fail('FORBIDDEN');
      if (room.state.match && !terminal(room.state.match)) fail('IN_PROGRESS');
      if (!isUuid(targetId) || targetId === actor) fail('INVALID_CONFIG');
      if (!room.state.members.some(p => p.id === targetId)) fail('NOT_MEMBER');
      await this.clearDeskAccess(db, room, targetId);
      kickedRoomId = room.id;
      room.state.members = room.state.members.filter(p => p.id !== targetId);
      if (room.state.lobbyRoles) delete room.state.lobbyRoles[targetId];
      this.shrinkRulesAfterExit(room.state);
      this.syncLobbyRoles(room.state);
      room.state.version++;
      return this.view(room, actor);
    });
    if (kickedRoomId) { this.positions.delete(positionKey(kickedRoomId, targetId)); this.outside.delete(positionKey(kickedRoomId, targetId)); }
    return result;
  }
  async clearDeskAccess(db, room, actor) {
    if (room.state.referees) room.state.referees = room.state.referees.filter(id => id !== actor);
    await db.query('DELETE FROM organizer_access WHERE room_id=$1 AND actor_id=$2', [room.id,actor]);
    if (room.owner_id === actor) await db.query('DELETE FROM organizer_screens WHERE room_id=$1', [room.id]);
  }
  async leave(id, actor) {
    let leavingRoomId;
    const result=await this.mutate(id,actor,async(room,db)=>{
      leavingRoomId=room.id;
      await this.clearDeskAccess(db,room,actor);
      const s=room.state,m=s.match,live=m&&!terminal(m),owner=room.owner_id===actor;
      const others=s.members.filter(p=>p.id!==actor && p.simulationDriver!=='server');
      if(live) {
        const player=m.participants.find(p=>p.id===actor),wasRef=this.isReferee(s,actor);
        if(player&&['active','joining'].includes(player.status)){
          player.status='left';delete player.signalGraceUntil;delete player.offlineSince;
          const mem=s.members.find(p=>p.id===actor);if(mem)mem.ready=false;
          for(const [tk,tv] of Object.entries(m.tokens||{}))if(tv.target===actor)delete m.tokens[tk];
          const remainingTotalMice=m.participants.filter(p=>p.role==='mouse'&&p.status!=='left').length;
          if(remainingTotalMice>0&&m.target>remainingTotalMice)m.target=remainingTotalMice;
          const nick=mem?.nickname||'成员';
          this.pushNotice(s,'成员 '+nick+' 已退出本场','system');
          s.version++;
          await this.event(db,m,'LEAVE',{playerId:actor});
        }else if(player&&player.status==='captured'&&!player.leftRoom){
          player.leftRoom=true;
          const mem=s.members.find(p=>p.id===actor);if(mem)mem.ready=false;
          const nick=mem?.nickname||'成员';
          this.pushNotice(s,'成员 '+nick+' 已离开房间','system');
          s.version++;
          await this.event(db,m,'LEAVE',{playerId:actor});
        }
        if(wasRef){
          s.members=s.members.filter(p=>p.id!==actor);
          if(s.lobbyRoles)delete s.lobbyRoles[actor];
          s.hostMode='player';s.refereeId=null;s.version++;
        }
        if(owner){
          const hasServerBots=s.members.some(p=>p.simulationDriver==='server');
          const available=others.filter(p=>{const xp=m.participants.find(x=>x.id===p.id);return !xp?.leftRoom&&xp?.status!=='left';});
          const active=m.participants.find(p=>p.status==='active'&&available.some(other=>other.id===p.id));
          const next=active||available[0];
          if(next)room.owner_id=next.id;
          else if(hasServerBots){
            await this.deleteLockedRoom(room,db,'empty_room',{alreadyTicked:true});return {left:true};
          }
        }
        if(m.targetMouseCount>0&&m.captured>=m.target){
          m.phase='FINISHED';m.outcome='cat_win';m.reason='capture_target';m.endedAt=this.now();m.tokens={};s.version++;
          await this.event(db,m,'RESULT',{outcome:m.outcome,reason:m.reason});
        }else{
          await this.settleDepletedTeams(room,db);
        }
      } else {
        s.members=s.members.filter(p=>p.id!==actor);
        if(s.lobbyRoles)delete s.lobbyRoles[actor];
        if(!s.members.length || (owner&&!others.length)){
          await this.deleteLockedRoom(room,db,'empty_room',{alreadyTicked:true});return {left:true};
        }
        if(owner){
          room.owner_id=others[0].id;
          if(s.hostMode==='referee'&&s.refereeId===actor)s.refereeId=room.owner_id;
        }
        this.shrinkRulesAfterExit(s);
        this.syncLobbyRoles(s);
        s.version++;
      }
      return {left:true};
    });
    const key=positionKey(leavingRoomId,actor);
    this.positions.delete(key);this.outside.delete(key);this.qualityReports.delete(key);
    return result;
  }
  pruneMemory(maxIdleMs = 3600000) {
    const cutoff = this.now() - maxIdleMs;
    for (const [k, v] of this.lastSeen) if (v < cutoff) this.lastSeen.delete(k);
    for (const [k, v] of this.positions) if ((v.receivedAt || 0) < cutoff) this.positions.delete(k);
    for (const [k,v] of this.qualityReports) if(v.at<cutoff)this.qualityReports.delete(k);
    for (const [k,v] of this.seenOpponents) if(v.at<cutoff)this.seenOpponents.delete(k);
    for (const [k, v] of this.outside) if ((v.firstAt || 0) < cutoff) this.outside.delete(k);
  }
  clearPositions(m,roomId) { for (const p of m.participants) { const k=positionKey(roomId,p.id); this.positions.delete(k);this.outside.delete(k);this.seenOpponents.delete(k); } }
}
function validUuid(x) { return isUuid(x); }
function name(x) { if (typeof x !== 'string') fail('INVALID_NAME'); const s = x.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, '').trim(); if (!s || s.length > 20) fail('INVALID_NAME'); return s; }
function coordinate(p) { return { lat: p.lat, lng: p.lng, accuracy: p.accuracy, receivedAt: p.receivedAt }; }
module.exports = { Service };
