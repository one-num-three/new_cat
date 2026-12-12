const crypto = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { Pool } = require('pg');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = x => typeof x === 'string' && UUID_RE.test(x);
class Store {
  constructor({ url, dataDir }) { this.url = url; this.dataDir = dataDir; this.embedded = !url; this.queue = Promise.resolve(); this.sessionCache = new Map(); }
  async init() {
    this.db = this.embedded ? new PGlite(this.dataDir || './data') : new Pool({ connectionString: this.url, ...(process.env.PGPASSWORD ? { password: process.env.PGPASSWORD } : {}), max: 8, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000, query_timeout: 10000 });
    await this.query('CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id UUID NOT NULL, expires_at BIGINT NOT NULL)');
    await this.query('CREATE TABLE IF NOT EXISTS rooms (id UUID PRIMARY KEY, code TEXT UNIQUE NOT NULL, owner_id UUID NOT NULL, state JSONB NOT NULL)');
    // A stable statement timestamp gives every pre-existing room its full first grace period.
    await this.query('ALTER TABLE rooms ADD COLUMN IF NOT EXISTS last_human_at BIGINT NOT NULL DEFAULT (floor(extract(epoch FROM statement_timestamp())*1000)::bigint)');
    await this.query('CREATE INDEX IF NOT EXISTS rooms_by_human_activity ON rooms(last_human_at,id)');
    await this.query('CREATE TABLE IF NOT EXISTS events (match_id UUID NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL, payload JSONB NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY(match_id, seq))');
    await this.query('CREATE TABLE IF NOT EXISTS commands (match_id UUID NOT NULL, actor_id UUID NOT NULL, command_id UUID NOT NULL, result JSONB NOT NULL, PRIMARY KEY(match_id, actor_id, command_id))');
    await this.query('ALTER TABLE commands ADD COLUMN IF NOT EXISTS created_at BIGINT NOT NULL DEFAULT (floor(extract(epoch FROM statement_timestamp())*1000)::bigint)');
    await this.query('CREATE TABLE IF NOT EXISTS match_results (match_id UUID PRIMARY KEY, room_id UUID NOT NULL, result JSONB NOT NULL)');
    await this.query('CREATE INDEX IF NOT EXISTS match_results_by_room ON match_results(room_id)');
    await this.query(`CREATE TABLE IF NOT EXISTS organizer_access (
      digest TEXT PRIMARY KEY, kind TEXT NOT NULL, room_id UUID REFERENCES rooms(id) ON DELETE CASCADE,
      actor_id UUID NOT NULL, source_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE, expires_at BIGINT NOT NULL)`);
    await this.query('ALTER TABLE organizer_access ALTER COLUMN room_id DROP NOT NULL');
    await this.query(`CREATE TABLE IF NOT EXISTS organizer_screens (
      room_id UUID PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE, owner_id UUID NOT NULL, digest TEXT UNIQUE NOT NULL, expires_at BIGINT NOT NULL)`);
    await this.query('CREATE TABLE IF NOT EXISTS operation_commands (scope TEXT NOT NULL, actor_id UUID NOT NULL, command_id UUID NOT NULL, digest TEXT NOT NULL, result JSONB NOT NULL, PRIMARY KEY(scope, actor_id, command_id))');
    await this.query('ALTER TABLE operation_commands ADD COLUMN IF NOT EXISTS created_at BIGINT NOT NULL DEFAULT (floor(extract(epoch FROM statement_timestamp())*1000)::bigint)');
    await this.query('CREATE TABLE IF NOT EXISTS supply_awards (match_id UUID NOT NULL, actor_id UUID NOT NULL, window_no INTEGER NOT NULL CHECK(window_no >= 0), PRIMARY KEY(match_id,actor_id,window_no))');
    await this.query('CREATE TABLE IF NOT EXISTS match_track_points (match_id UUID NOT NULL, player_id UUID NOT NULL, bucket BIGINT NOT NULL, sampled_at BIGINT NOT NULL, recorded_at BIGINT NOT NULL, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, accuracy DOUBLE PRECISION NOT NULL, segment INTEGER NOT NULL, phase TEXT NOT NULL, PRIMARY KEY(match_id,player_id,bucket))');
    await this.query('CREATE INDEX IF NOT EXISTS match_track_expiry ON match_track_points (recorded_at)');
    await this.query('CREATE TABLE IF NOT EXISTS match_capture_sites (match_id UUID NOT NULL, seq INTEGER NOT NULL, at BIGINT NOT NULL, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL, PRIMARY KEY(match_id,seq))');
    await this.query('CREATE INDEX IF NOT EXISTS capture_sites_expiry ON match_capture_sites(at)');
    await this.query('CREATE TABLE IF NOT EXISTS match_steps (match_id UUID NOT NULL, player_id UUID NOT NULL, day TEXT NOT NULL, reading INTEGER NOT NULL, total INTEGER NOT NULL, observed_at BIGINT NOT NULL, started_at BIGINT NOT NULL, source TEXT NOT NULL, PRIMARY KEY(match_id,player_id))');
  }
  query(sql, params = []) {
    if (!this.embedded) return this.db.query(sql, params);
    const task = this.queue.then(() => this.db.query(sql, params));
    this.queue = task.catch(() => {});
    return task;
  }
  async tx(fn) {
    const run = async () => {
      const db = this.embedded ? { query: (sql, params) => this.db.query(sql, params) } : await this.db.connect();
      let releaseErr;
      try { await db.query('BEGIN'); const result = await fn(db); await db.query('COMMIT'); return result; }
      catch (e) { try { await db.query('ROLLBACK'); } catch (rbErr) { releaseErr = rbErr; } throw e; }
      finally { if (!this.embedded) db.release(releaseErr); }
    };
    if (!this.embedded) return run();
    const task = this.queue.then(run); this.queue = task.catch(() => {}); return task;
  }
  async createSession(userId) {
    const id = userId || crypto.randomUUID(), token = crypto.randomBytes(32).toString('base64url');
    await this.query('INSERT INTO sessions VALUES ($1,$2,$3)', [hash(token), id, Date.now() + 30 * 86400000]);
    return { id, token };
  }
  async session(token) {
    if (!token) return null;
    const tokenHash = hash(token), now = Date.now();
    const cached = this.sessionCache.get(tokenHash);
    if (cached && cached.until > now && cached.expiresAt > now) return cached.userId;
    if (cached) this.sessionCache.delete(tokenHash);
    const r = await this.query('SELECT user_id, expires_at FROM sessions WHERE token_hash=$1 AND expires_at>$2', [tokenHash, now]);
    const row = r.rows[0];
    if (!row) return null;
    if (this.sessionCache.size >= 4000) this.sessionCache.delete(this.sessionCache.keys().next().value);
    this.sessionCache.set(tokenHash, { userId: row.user_id, expiresAt: Number(row.expires_at), until: now + 5000 });
    return row.user_id;
  }
  async deleteSession(token) {
    if (!token) return;
    const tokenHash = hash(token);
    this.sessionCache.delete(tokenHash);
    await this.query('DELETE FROM sessions WHERE token_hash=$1', [tokenHash]);
  }
  async purgeExpired(now = Date.now()) {
    for (const [k, v] of this.sessionCache) if (v.until <= now || v.expiresAt <= now) this.sessionCache.delete(k);
    await this.query('DELETE FROM sessions WHERE expires_at<=$1', [now]);
    await this.query('DELETE FROM organizer_access WHERE expires_at<=$1', [now]);
    await this.query('DELETE FROM organizer_screens WHERE expires_at<=$1', [now]);
    const cmdCutoff = now - 7 * 86400000;
    await this.query('DELETE FROM commands WHERE created_at<=$1', [cmdCutoff]);
    await this.query('DELETE FROM operation_commands WHERE created_at<=$1', [cmdCutoff]);
  }
  async room(idOrCode, db = this.db, lock = false) {
    if (typeof idOrCode !== 'string') return null;
    const byId = isUuid(idOrCode);
    if (!byId && !/^[0-9A-F]{10}$/i.test(idOrCode)) return null;
    const value = byId ? idOrCode : idOrCode.toUpperCase();
    const sql = `SELECT * FROM rooms WHERE ${byId ? 'id' : 'code'}=$1${lock && !this.embedded ? ' FOR UPDATE' : ''}`;
    const r = await (db === this.db ? this.query(sql, [value]) : db.query(sql, [value]));
    const room = r.rows[0] || null, match = room?.state?.match;
    // Older terminal rooms did not freeze the export roles in the snapshot.
    if (match && !match.trackManagers && ['FINISHED','CANCELLED'].includes(match.phase)) {
      const roles = `SELECT result->>'ownerId' AS "ownerId", result->>'refereeId' AS "refereeId" FROM match_results WHERE match_id=$1`;
      const saved = await (db === this.db ? this.query(roles,[match.id]) : db.query(roles,[match.id]));
      match.trackManagers = saved.rows[0] || {};
    }
    return room;
  }
  save(db, room) { return db.query('UPDATE rooms SET owner_id=$2, state=$3 WHERE id=$1', [room.id, room.owner_id, JSON.stringify(room.state)]); }
  async commandLock(db,scope,actor,commandId){if(!this.embedded)await db.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[scope+':'+actor,commandId]);}
  async close() { await this.db.close?.(); await this.db.end?.(); }
}
function hash(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
module.exports = { Store, hash, isUuid };
