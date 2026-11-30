'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {Store,hash}=require('./store');
const {Service}=require('./service');
const {readConfig,verify,dropRetired,issue}=require('./organizer/operator-password');

function credentials(){
  const password=crypto.randomBytes(30).toString('base64url');
  const salt=crypto.randomBytes(16);
  const key=crypto.scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
  const env={ORGANIZER_PASSWORD_ACTOR:crypto.randomUUID(),ORGANIZER_PASSWORD_HASH:'scrypt:v1:'+salt.toString('base64url')+':'+key.toString('base64url')};
  return {env,password};
}

test('password configuration is explicit, canonical and separate from paired operators',()=>{
  assert.equal(readConfig({}),null);
  const {env}=credentials();
  const config=readConfig(env);
  assert.equal(config.actorId,env.ORGANIZER_PASSWORD_ACTOR);
  for(const invalid of [
    {ORGANIZER_PASSWORD_ACTOR:env.ORGANIZER_PASSWORD_ACTOR},
    {ORGANIZER_PASSWORD_HASH:env.ORGANIZER_PASSWORD_HASH},
    {...env,ORGANIZER_PASSWORD_ACTOR:'bad'},
    {...env,ORGANIZER_PASSWORD_HASH:env.ORGANIZER_PASSWORD_HASH+'='},
    {...env,ORGANIZER_PASSWORD_HASH:env.ORGANIZER_PASSWORD_HASH+'\n'},
    {...env,ORGANIZER_PASSWORD_HASH:env.ORGANIZER_PASSWORD_HASH.replace('v1','v2')},
    {...env,ORGANIZER_PASSWORD_HASH:'plain-text-is-invalid'}
  ])assert.throws(()=>readConfig(invalid),/^Error: INVALID_ORGANIZER_PASSWORD_CONFIG$/);
  assert.throws(()=>readConfig(env,[config.actorId]),/INVALID_ORGANIZER_PASSWORD_CONFIG/);
});

test('scrypt verification uses the fixed cost and enforces a process-wide in-flight ceiling',async()=>{
  const {password,env}=credentials(),config=readConfig(env);
  const attempts=await Promise.allSettled(Array.from({length:4},()=>verify(config,password)));
  assert.equal(attempts.filter(result=>result.status==='fulfilled').length,2);
  assert.ok(attempts.filter(result=>result.status==='rejected').every(result=>result.reason.message==='RATE_LIMITED'));
  for(const bad of [null,'','x'.repeat(1025),password+'x'])await assert.rejects(verify(config,bad),/UNAUTHENTICATED/);
  await verify(config,password);
});

test('password parent keys cannot act as player bearer tokens and retired generations never revive',async()=>{
  const {env}=credentials(),config=readConfig(env);
  const store=new Store({dataDir:'memory://'});await store.init();
  try{
    const pairedActor=crypto.randomUUID(),paired=await store.createSession(pairedActor);
    const service=new Service(store,{operatorIds:[pairedActor],passwordOperatorId:config.actorId});
    assert.ok(service.isWorkspaceOperator(config.actorId));
    assert.ok(!service.operators.has(config.actorId),'password identity cannot pair through WeChat');
    const expiry=Date.now()+60000,normalDigest=hash(crypto.randomBytes(32));
    await store.query("INSERT INTO organizer_access VALUES ($1,'ops',NULL,$2,$3,$4)",[normalDigest,pairedActor,hash(paired.token),expiry]);
    const token=crypto.randomBytes(32).toString('base64url'),digest=hash(token);
    await issue(store,config,digest,expiry);
    const passwordRow=async()=>(await store.query('SELECT source_hash FROM organizer_access WHERE digest=$1',[digest])).rows[0];
    const parent=(await passwordRow()).source_hash;
    assert.ok(!/^[a-f0-9]{64}$/.test(parent));
    for(const bearer of [parent,token,digest])assert.equal(await store.session(bearer),null);
    await dropRetired(store,config);assert.ok(await passwordRow());
    const rotated=readConfig({...env,ORGANIZER_PASSWORD_HASH:credentials().env.ORGANIZER_PASSWORD_HASH});
    await dropRetired(store,rotated);assert.equal(await passwordRow(),undefined);
    await dropRetired(store,config);assert.equal(await passwordRow(),undefined);
    await issue(store,config,digest,expiry);
    await dropRetired(store,readConfig({...env,ORGANIZER_PASSWORD_ACTOR:crypto.randomUUID()}));
    assert.equal(await passwordRow(),undefined);
    await issue(store,config,digest,expiry);
    await dropRetired(store,null);assert.equal(await passwordRow(),undefined);
    assert.equal(await store.session(paired.token),pairedActor);
    assert.equal((await store.query('SELECT kind FROM organizer_access WHERE digest=$1',[normalDigest])).rows[0].kind,'ops');
  }finally{await store.close();}
});
