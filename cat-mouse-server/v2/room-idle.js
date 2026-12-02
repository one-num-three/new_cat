'use strict';

const {isUuid}=require('./store');
const IDLE_MS=2*3600000;
const WINDOW_MS=10000;
const SWEEP_MS=30000;
const BATCH_SIZE=80;
const databaseTime='floor(extract(epoch FROM statement_timestamp())*1000)::bigint';
const clockSql='COALESCE($1::bigint,'+databaseTime+')';

// The stored value is the first confirmed observation in a ten-second window.
// Expiry counts from the end of that window, so coalescing cannot shorten the two hours.
function startRoomIdle(store,service,clock){
  let running=null,stopped=false;
  const socketWrites=new Set();
  const timestamp=()=>clock?clock():null;
  async function seen(id,actor=null,transaction=null){
    if(stopped||(!isUuid(id)&&!(typeof id==='string'&&/^[0-9a-f]{10}$/i.test(id))))return;
    const byId=isUuid(id);
    const sql=`WITH observation AS (SELECT ${clockSql} AS at)
      UPDATE rooms SET last_human_at=observation.at FROM observation
      WHERE ${byId?'id':'code'}=$2 AND last_human_at < observation.at - mod(observation.at,${WINDOW_MS})
      AND ($3::text IS NULL OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(state->'members') p
        WHERE p->>'id'=$3 AND COALESCE(p->>'simulated','false')<>'true'
      ) OR EXISTS (SELECT 1 FROM jsonb_array_elements(state->'officials') p WHERE p->>'id'=$3 AND p->>'approved'='true'))`;
    const execute=db=>db.query(sql,[timestamp(),byId?id:id.toUpperCase(),actor]);
    if(transaction)return execute(transaction);
    if(store.embedded)return store.tx(execute);
    return execute(store);
  }

  async function sweep(){
    // PostgreSQL supplies the common clock for all production instances.
    const cutoff=`(${clockSql} - ${IDLE_MS}) - mod(${clockSql} - ${IDLE_MS},${WINDOW_MS})`;
    const candidates=await store.query(`SELECT id FROM rooms WHERE last_human_at < ${cutoff} ORDER BY last_human_at,id LIMIT ${BATCH_SIZE}`,[timestamp()]);
    let removed=0;
    for(const {id} of candidates.rows){
      if(stopped)break;
      const deleted=await store.tx(async db=>{
        const lock=store.embedded?'':' FOR UPDATE SKIP LOCKED';
        const {rows}=await db.query(`SELECT * FROM rooms WHERE id=$2 AND last_human_at < ${cutoff}`+lock,[timestamp(),id]);
        if(!rows.length)return null;
        await service.deleteLockedRoom(rows[0],db,'room_idle');
        return rows[0];
      }).catch(error=>{console.error('room idle cleanup failed',id,error.code||error.name);return null;});
      if(deleted){service.afterRoomDeleted(deleted);removed++;}
    }
    if(removed)console.info(JSON.stringify({event:'rooms.idleDeleted',count:removed}));
    return removed;
  }
  // Keep the final authorization and activity update in the deletion lock order.
  function observeRoom(id,authorize){
    return store.tx(async db=>{
      const room=await store.room(id,db,true);
      authorize(room);
      await seen(room.id,null,db);
      return room;
    });
  }
  function poll(){
    if(stopped)return Promise.resolve(0);
    if(!running)running=sweep().finally(()=>{running=null;});
    return running;
  }
  const timer=setInterval(()=>poll().catch(e=>console.error('room idle cleanup',e.code||e.name)),SWEEP_MS);
  timer.unref();
  function watch(ws,observe){
    return watchSocket(ws,async()=>{
      if(stopped)return;
      const work=observe();socketWrites.add(work);
      try{await work;}finally{socketWrites.delete(work);}
    });
  }
  return {seen,observeRoom,watch,poll,async close(){
    stopped=true;clearInterval(timer);await Promise.allSettled([running,...socketWrites]);
  }};
}

// Only client acknowledgements count as ongoing presence. A half-open TCP socket
// that merely accepts server-side sends stops extending the room's lifetime.
function watchSocket(ws,observe){
  let acknowledged=true,pending=null;
  function record(){
    if(!pending)pending=observe().catch(()=>ws.close(1008,'room access')).finally(()=>{pending=null;});
    return pending;
  }
  // Only a pending server heartbeat can refresh presence; unsolicited pong
  // floods must not trigger a database authorization/update per frame.
  ws.on('pong',()=>{if(!acknowledged){acknowledged=true;void record();}});
  const timer=setInterval(()=>{
    if(ws.readyState!==1)return;
    if(!acknowledged){ws.terminate();return;}
    acknowledged=false;ws.ping();
  },15000);
  timer.unref();
  ws.once('close',code=>{
    clearInterval(timer);
    // Count the end of a verified connection, including a lost peer detected
    // by the heartbeat. A revoked credential cannot extend room activity.
    if(code!==1008){if(pending)void pending.then(record);else void record();}
  });
  return record;
}
module.exports={startRoomIdle,IDLE_MS,WINDOW_MS,SWEEP_MS};
