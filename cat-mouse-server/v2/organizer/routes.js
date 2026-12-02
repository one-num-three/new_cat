'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { hash } = require('../store');
const { targetFor } = require('../rules');
const { requireRole, board, fields, adjudicate, setReferee } = require('./activity');
const { recentLedger, history, report } = require('./report');
const operatorPassword=require('./operator-password');

const prefix = '/api/v2/organizer';
const cookieName = 'catmouse_desk';
const hours = h => h * 3600000;
const secret = () => crypto.randomBytes(32).toString('base64url');
const bearer = req => /^Bearer ([\w-]+)$/.exec(req.headers.authorization || '')?.[1];
const cookie = req => /(?:^|;\s*)catmouse_desk=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
function deskCookie(req, res, token, maxAge, secure=req.secure) {
  // The browser's default cookie path also works behind a gateway path prefix.
  res.append('Set-Cookie', cookieName+'='+token+'; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(secure ? '; Secure' : ''));
}

function register({app, store, service, auth, route, rateLimit,simulation,directEntry,passwordOperator,production}) {
  app.use('/organizer', (_req, res, next) => {
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https://webrd01.is.autonavi.com https://webrd02.is.autonavi.com https://webrd03.is.autonavi.com https://webrd04.is.autonavi.com data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"});
    next();
  }, express.static(path.join(__dirname, 'web'), {etag:false, index:'index.html'}));

  app.post('/api/v2/rooms/:id/organizer/check-in', route(async req => {
    const actor = await auth(req);
    rateLimit('desk-check-in:'+actor, 12, 60000);
    return service.requestOfficial(req.params.id, actor, req.body);
  }));
  app.get('/api/v2/matches/:id/organizer-report', route(async req => {
    const actor=await auth(req);
    rateLimit('desk-archive:'+actor,30,60000);
    return report(store.db,null,actor,req.params.id);
  }));
  const pair=platform=>route(async req => {
    const actor = await auth(req);
    rateLimit('desk-pair:'+actor, 12, 60000);
    return store.tx(async db => {
      if(platform&&!service.operators.has(actor))throw Error('FORBIDDEN');
      const room = platform?null:await store.room(req.params.id, db, true);
      if (!platform&&!room) throw Error('ROOM_NOT_FOUND');
      const role = platform?'operator':requireRole(room, actor);
      const kind=platform?'ops-pair':'pair',id=room?.id||null;
      const code = crypto.randomBytes(6).toString('hex').toUpperCase();
      const expiresAt = service.now() + 120000;
      await store.commandLock(db,'desk-pair:'+String(id),actor,actor);
      await db.query('DELETE FROM organizer_access WHERE kind=$1 AND room_id IS NOT DISTINCT FROM $2::uuid AND actor_id=$3', [kind,id,actor]);
      await db.query('INSERT INTO organizer_access VALUES ($1,$2,$3,$4,$5,$6)', [hash(code),kind,id,actor,hash(bearer(req)),expiresAt]);
      return {code,expiresAt,role};
    });
  });
  app.post('/api/v2/rooms/:id/organizer/pair',pair(false));
  app.post('/api/v2/staff/operator-pair',pair(true));

  // Cross-origin forms cannot set this header. All desktop mutations use JSON.
  app.use(prefix, (req,res,next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && (req.get('X-Organizer-Request') !== '1' || !req.is('application/json')))
      return res.status(403).json({error:'FORBIDDEN'});
    next();
  });
  async function issueDesk(req,res,credentials,hostOnly=false) {
    const token = secret();
    const result = await store.tx(async db => {
      const ticket = await credentials(db);
      if (!ticket) throw Error('INVALID_PAIR');
      const parent = (await db.query('SELECT expires_at FROM sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>$3', [ticket.source_hash,ticket.actor_id,Date.now()])).rows[0];
      if (!parent) throw Error('INVALID_PAIR');
      const platform=ticket.kind==='ops-pair';
      const room = platform?null:await store.room(ticket.room_id, db,hostOnly);
      if (platform?!service.operators.has(ticket.actor_id):!room) throw Error('INVALID_PAIR');
      const role = platform?'operator':requireRole(room, ticket.actor_id,hostOnly);
      if(hostOnly&&cookie(req)){
        const active=await lookupDesk(req,db);
        if(active){
          if(active.kind!=='desk'||active.actor_id!==ticket.actor_id)throw Error('FORBIDDEN');
          if(active.room_id!==room.id){
            const paired=await store.room(active.room_id,db);
            if(!paired||paired.owner_id!==ticket.actor_id)throw Error('FORBIDDEN');
          }
          return {role,expiresAt:Number(active.expires_at),reuse:true};
        }
      }
      const expiresAt = Math.min(service.now()+hours(8),Number(parent.expires_at));
      await db.query('INSERT INTO organizer_access VALUES ($1,$2,$3,$4,$5,$6)', [hash(token),platform?'ops':'desk',ticket.room_id,ticket.actor_id,ticket.source_hash,expiresAt]);
      return {role,expiresAt};
    });
    // TLS is commonly terminated at a reverse proxy; production cookies must
    // remain Secure even if proxy protocol headers are absent or misconfigured.
    if(!result.reuse)deskCookie(req,res,token,Math.max(0,Math.floor((result.expiresAt-service.now())/1000)),production||req.secure);
    return {role:result.role,expiresAt:result.expiresAt};
  }
  app.post(prefix+'/login', route(async (req,res) => {
    rateLimit('desk-login:'+req.ip, 30, 60000);
    const code = req.body?.code;
    if (typeof code !== 'string' || !/^[0-9a-f]{12}$/i.test(code)) throw Error('INVALID_PAIR');
    return issueDesk(req,res,async db=>(await db.query("DELETE FROM organizer_access WHERE digest=$1 AND kind IN ('pair','ops-pair') AND expires_at>$2 RETURNING *", [hash(code.toUpperCase()),service.now()])).rows[0]);
  }));
  if(directEntry){
    const rehearsalHost=new URL(directEntry.origin).host;
    app.post(prefix+'/rehearsal-session',route(async(req,res)=>{
      if(req.get('Host')!==rehearsalHost || req.get('Origin')!==directEntry.origin)throw Error('FORBIDDEN');
      fields(req.body,[]);
      rateLimit('rehearsal-session:'+req.socket.remoteAddress,30,60000);
      return issueDesk(req,res,()=>{
        const {roomId,hostId,token}=directEntry.hostSession();
        return {kind:'desk',room_id:roomId,actor_id:hostId,source_hash:hash(token)};
      },true);
    }));
  }
  if(passwordOperator){
    app.post(prefix+'/password-session',route(async(req,res)=>{
      if(req.get('Origin')!==req.protocol+'://'+req.get('Host'))throw Error('FORBIDDEN');
      rateLimit('password-login:'+req.ip,8,60000);
      rateLimit('password-login-global',60,60000);
      if(!req.body||Object.keys(req.body).length!==1||!Object.hasOwn(req.body,'password'))throw Error('UNAUTHENTICATED');
      await operatorPassword.verify(passwordOperator,req.body.password);
      const token=secret(),expiresAt=Math.min(service.now(),Date.now())+hours(8);
      await operatorPassword.issue(store,passwordOperator,hash(token),expiresAt);
      deskCookie(req,res,token,Math.max(0,Math.floor((expiresAt-service.now())/1000)),production||req.secure);
      return {role:'operator',expiresAt};
    }));
  }
  app.post(prefix+'/logout', route(async (req,res) => {
    if (cookie(req)) await store.query(`WITH removed AS (
      DELETE FROM organizer_access WHERE digest=$1 AND kind IN ('desk','ops','password-ops') RETURNING kind, source_hash
    ) DELETE FROM sessions WHERE token_hash IN (SELECT source_hash FROM removed WHERE kind='password-ops')`, [hash(cookie(req))]);
    deskCookie(req,res,'',0,production||req.secure);
    return {loggedOut:true};
  }));

  async function lookupDesk(req,db) {
    const token = cookie(req);
    if (!token) return null;
    return (await db.query(`SELECT a.kind,a.room_id,a.actor_id,a.expires_at FROM organizer_access a
      JOIN sessions s ON s.token_hash=a.source_hash AND s.user_id=a.actor_id WHERE a.digest=$1 AND a.expires_at>$2 AND s.expires_at>$3
      AND (a.kind IN ('desk','ops') OR (a.kind='password-ops' AND a.actor_id=$4 AND a.source_hash LIKE $5))`,
      [hash(token),service.now(),Date.now(),passwordOperator?.actorId||null,passwordOperator?passwordOperator.sourcePrefix+'%':null])).rows[0];
  }
  const identify = async req => {
    const access=await lookupDesk(req,store);
    if (!access) throw Error('UNAUTHENTICATED');
    return access;
  };
  const authorized = (fn, hostOnly = false) => route(async req => {
    const access=await identify(req);
    if(access.kind==='ops'||access.kind==='password-ops'){
      if(req.path===prefix+'/state'&&(access.kind==='password-ops'||service.operators.has(access.actor_id)))return {role:'operator',workspace:true};
      throw Error('FORBIDDEN');
    }
    const actor = access.actor_id;
    const selected=req.get('X-Organizer-Room');
    const switched=selected&&selected!==access.room_id;
    if(switched){
      const paired=await store.room(access.room_id);
      if(!paired)throw Error('UNAUTHENTICATED');
      requireRole(paired,actor,true);
    }
    let role;
    const room=await service.roomIdle.observeRoom(selected||access.room_id,current=>{
      if(!current)throw Error(switched?'FORBIDDEN':'UNAUTHENTICATED');
      role=requireRole(current,actor,hostOnly||!!switched);
    });
    if (req.method !== 'GET') rateLimit('desk-write:'+actor, 80, 60000);
    return fn(room, actor, req, role);
  });

  app.get(prefix+'/state', authorized(async (room, actor, _req, role) => {
    const s = room.state, m = s.match;
    if(s.members.some(p=>p.simulated))service.updates.emit('simulationAudience',room.id);
    const isEnded = !m || ['FINISHED','CANCELLED'].includes(m.phase);
    const roster = s.members.map(p => {
      const mp = m?.participants.find(a => a.id === p.id);
      const team = isEnded ? (s.lobbyRoles?.[p.id] || mp?.role || null) : (mp?.role || null);
      return {
        id:p.id, name:p.nickname, simulated:p.simulated===true, role:p.id === room.owner_id ? 'host' : s.referees?.includes(p.id) ? 'referee' : 'player',
        team, isReferee:service.isReferee(s,p.id), ready:p.ready, fresh:!!service.fresh(p.id,room.id,s.venueRevision||0), status:mp?.status || null
      };
    });
    const screen = role === 'host' ? (await store.query('SELECT digest FROM organizer_screens WHERE room_id=$1 AND owner_id=$2 AND expires_at>$3',[room.id,actor,service.now()])).rows[0] : null;
    return {
      role, roomId:room.id, code:room.code, version:s.version, matchId:m?.id || null, seq:m?.eventSeq || 0,
      board:board(s,service.now()), teams:{cat:s.rules.cats,mouse:s.rules.mice},
      nextTarget:s.rules.target ?? targetFor(s.rules.mice),
      pauseReason:m?.phase === 'PAUSED' ? m.pauseReason : null, roster,
      officials:role === 'host' ? (s.officials || []).filter(p=>p.approved || p.requestedAt+900000>service.now()).map(p=>({id:p.id,name:p.name,approved:p.approved})) : [],
      screenActive:!!screen, screenVersion:screen?.digest.slice(0,16) || null,
      ledger:await recentLedger(store.db, m, s.members)
    };
  }));
  app.put(prefix+'/teams', authorized((room,actor,req) => service.setTeams(room.id,actor,req.body), true));
  app.post(prefix+'/lobby-swap', authorized((room,actor,req) => service.lobbySwap(room.id,actor,req.body), true));
  app.put(prefix+'/referee', authorized((room,actor,req) => setReferee(service,room.id,actor,req.body), true));
  app.post(prefix+'/control/:action', authorized((room,actor,req) => {
    const action = req.params.action;
    if (!['start','pause','resume','cancel'].includes(action)) throw Error('INVALID_COMMAND');
    const guard = req.body || {};
    return action === 'pause' ? service.pause(room.id,actor,'host',guard) : service[action](room.id,actor,guard);
  }, true));
  app.post(prefix+'/rule', authorized((room,actor,req) => adjudicate(service,room.id,actor,'RULE_CHANGE',req.body), true));
  app.post(prefix+'/ruling', authorized((room,actor,req) => adjudicate(service,room.id,actor,'RULING',req.body)));
  app.get(prefix+'/history', authorized((room,actor) => history(store.db,room.id,actor), true));
  app.get(prefix+'/reports/:match', authorized((room,actor,req) => report(store.db,room.id,actor,req.params.match), true));
  app.post(prefix+'/screen', authorized((room,actor,req) => store.tx(async db => {
    fields(req.body,['enabled','expectedScreen']);
    if (typeof req.body.enabled !== 'boolean') throw Error('INVALID_COMMAND');
    const locked = await store.room(room.id, db, true);
    if (!locked) throw Error('ROOM_NOT_FOUND');
    requireRole(locked,actor,true);
    const current = (await db.query('SELECT digest FROM organizer_screens WHERE room_id=$1 AND owner_id=$2 AND expires_at>$3',[room.id,actor,service.now()])).rows[0];
    if ((current?.digest.slice(0,16) || null) !== req.body.expectedScreen) throw Error('VERSION_CONFLICT');
    await db.query('DELETE FROM organizer_screens WHERE room_id=$1',[room.id]);
    if (!req.body.enabled) return {enabled:false};
    const token = secret(), expiresAt = service.now()+hours(12);
    const digest = hash(token);
    await db.query('INSERT INTO organizer_screens VALUES ($1,$2,$3,$4)', [room.id,actor,digest,expiresAt]);
    return {enabled:true,token,version:digest.slice(0,16),expiresAt};
  }), true));

  app.get('/api/v2/screen', route(async req => {
    const token = bearer(req);
    if (!token || token.length !== 43) throw Error('UNAUTHENTICATED');
    const room = (await store.query(`SELECT r.state FROM organizer_screens k JOIN rooms r ON r.id=k.room_id AND r.owner_id=k.owner_id
      WHERE k.digest=$1 AND k.expires_at>$2`, [hash(token),service.now()])).rows[0];
    if (!room) throw Error('UNAUTHENTICATED');
    return board(room.state,service.now());
  }));
  return require('./workspace').registerWorkspace({app,store,service,route,identify,rateLimit,simulation});
}

module.exports = { register };
