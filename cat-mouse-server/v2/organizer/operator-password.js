'use strict';

const {randomBytes,scrypt,timingSafeEqual}=require('node:crypto');
const {promisify}=require('node:util');
const {hash,isUuid}=require('../store');

const derive=promisify(scrypt);
const settings={N:32768,r:8,p:1,maxmem:64*1024*1024};
const prefix='organizer-password:';
let checking=0;

function readConfig(env,pairedOperators=[]){
  const actor=env.ORGANIZER_PASSWORD_ACTOR,encoded=env.ORGANIZER_PASSWORD_HASH;
  if(actor===undefined&&encoded===undefined)return null;
  const parts=typeof encoded==='string'&&/^scrypt:v1:([\w-]{22}):([\w-]{43})$/.exec(encoded);
  if(!isUuid(actor)||actor.length!==36||pairedOperators.includes(actor.toLowerCase())||!parts||parts[0]!==encoded)throw Error('INVALID_ORGANIZER_PASSWORD_CONFIG');
  const salt=Buffer.from(parts[1],'base64url'),key=Buffer.from(parts[2],'base64url');
  if(salt.toString('base64url')!==parts[1]||key.toString('base64url')!==parts[2])throw Error('INVALID_ORGANIZER_PASSWORD_CONFIG');
  const actorId=actor.toLowerCase();
  return {actorId,salt,key,sourcePrefix:prefix+hash(actorId+':'+encoded)+':'};
}

async function verify(config,password){
  if(typeof password!=='string'||!password||Buffer.byteLength(password)>1024)throw Error('UNAUTHENTICATED');
  if(checking>=2)throw Error('RATE_LIMITED');
  checking++;
  let candidate;
  try{
    candidate=await derive(password,config.salt,32,settings);
    if(!timingSafeEqual(candidate,config.key))throw Error('UNAUTHENTICATED');
  }finally{
    candidate?.fill(0);
    checking--;
  }
}

// Parent keys are outside the SHA-256 hex namespace used by all player bearer tokens.
// Removing a retired generation also revokes it if an old verifier is later restored.
async function dropRetired(store,config){
  await store.query('DELETE FROM sessions WHERE token_hash LIKE $1 AND ($2::text IS NULL OR token_hash NOT LIKE $2)',[prefix+'%',config?config.sourcePrefix+'%':null]);
}

async function issue(store,config,digest,expiresAt){
  const parent=config.sourcePrefix+randomBytes(32).toString('hex');
  await store.tx(async db=>{
    await db.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES ($1,$2,$3)',[parent,config.actorId,expiresAt]);
    await db.query("INSERT INTO organizer_access(digest,kind,room_id,actor_id,source_hash,expires_at) VALUES ($1,'password-ops',NULL,$2,$3,$4)",[digest,config.actorId,parent,expiresAt]);
  });
}

module.exports={readConfig,verify,dropRetired,issue};
