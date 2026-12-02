'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {register}=require('./organizer/routes');

test('organizer pairing marks the desk cookie Secure in production behind a TLS proxy',async t=>{
  const actor='11111111-1111-4111-8111-111111111111';
  const room={id:'22222222-2222-4222-8222-222222222222',owner_id:actor,state:{members:[{id:actor}]}};
  const db={async query(sql){
    if(sql.startsWith('DELETE FROM organizer_access'))return {rows:[{kind:'pair',room_id:room.id,actor_id:actor,source_hash:'parent'}]};
    if(sql.startsWith('SELECT expires_at FROM sessions'))return {rows:[{expires_at:Date.now()+3600000}]};
    if(sql.startsWith('INSERT INTO organizer_access'))return {rows:[]};
    throw Error('unexpected query');
  }};
  const store={db,tx:fn=>fn(db),room:async()=>room};
  const app=express();app.use(express.json());
  const route=fn=>async(req,res)=>{try{res.json(await fn(req,res));}catch{res.status(500).json({error:'INTERNAL'});}};
  register({app,store,service:{now:Date.now,operators:new Set()},auth:async()=>actor,route,rateLimit:()=>{},production:true});
  const server=app.listen(0,'127.0.0.1');t.after(()=>new Promise(resolve=>server.close(resolve)));
  await new Promise(resolve=>server.once('listening',resolve));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/v2/organizer/login',{
    method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Request':'1'},body:JSON.stringify({code:'ABCDEF123456'})
  });
  assert.equal(response.status,200);
  assert.match(response.headers.get('set-cookie'),/; Secure(?:;|$)/);
  assert.match(response.headers.get('set-cookie'),/; HttpOnly;/);
  assert.match(response.headers.get('set-cookie'),/; SameSite=Strict;/);
});
