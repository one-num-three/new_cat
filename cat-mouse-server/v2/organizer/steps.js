'use strict';
const crypto = require('node:crypto');
const {isUuid} = require('../store');
const dayInChina = ms => new Date(ms + 8 * 3600000).toISOString().slice(0,10);

function wechatIdentity(env, openid) {
  const value = env.WECHAT_APP_ID + ':' + openid;
  const digest = env.IDENTITY_HMAC_SECRET ? crypto.createHmac('sha256',env.IDENTITY_HMAC_SECRET) : crypto.createHash('sha256');
  const h = digest.update(value).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
}

async function exchange(env, code) {
  if (!env.WECHAT_APP_ID || !env.WECHAT_APP_SECRET || typeof code !== 'string' || !/^[A-Za-z0-9_-]{4,128}$/.test(code)) throw Error('LOGIN_UNAVAILABLE');
  const q = new URLSearchParams({appid:env.WECHAT_APP_ID,secret:env.WECHAT_APP_SECRET,js_code:code,grant_type:'authorization_code'});
  const response = await fetch('https://api.weixin.qq.com/sns/jscode2session?'+q,{signal:AbortSignal.timeout(5000)});
  const data = await response.json();
  if (!response.ok || !data.openid) throw Error('LOGIN_FAILED');
  return data;
}

function decodeReading(input, key, appId, now) {
  try {
    if (typeof input.encryptedData!=='string' || input.encryptedData.length>10000 || typeof input.iv!=='string') throw Error();
    const decrypt=crypto.createDecipheriv('aes-128-cbc',Buffer.from(key,'base64'),Buffer.from(input.iv,'base64'));
    const plain=Buffer.concat([decrypt.update(Buffer.from(input.encryptedData,'base64')),decrypt.final()]);
    const payload=JSON.parse(plain.toString('utf8')), at=payload.watermark.timestamp*1000;
    if (payload.watermark.appid!==appId || !Number.isSafeInteger(at) || at>now+5000 || at<now-120000 || !Array.isArray(payload.stepInfoList)) throw Error();
    const day=dayInChina(at), row=payload.stepInfoList.find(p=>Number.isSafeInteger(p.timestamp)&&dayInChina(p.timestamp*1000)===day);
    if (!row || !Number.isSafeInteger(row.step) || row.step<0 || row.step>200000) throw Error();
    return {at,day,count:row.step,source:'werun'};
  } catch { throw Error('INVALID_STEP_READING'); }
}

async function record(service, roomId, actor, matchId, sample) {
  if(!isUuid(matchId))throw Error('MATCH_CHANGED');
  return service.mutate(roomId,actor,async(room,db)=>{
    const m=room.state.match, member=m?.participants.find(p=>p.id===actor);
    if (!m || m.id!==matchId) throw Error('MATCH_CHANGED');
    if (!['HIDING','CHASING'].includes(m.phase) || member?.status!=='active' || sample.at<m.startedAt) throw Error('TRACKING_STOPPED');
    const old=(await db.query('SELECT * FROM match_steps WHERE match_id=$1 AND player_id=$2',[matchId,actor])).rows[0];
    if (old && (sample.at<=Number(old.observed_at) || sample.day<old.day)) return {steps:old.total};
    // 首次授权从当时开始累计；跨日只累计新一天的读数，重复或倒退读数不重复计入。
    if(old && old.source!==sample.source)throw Error('INVALID_STEP_READING');
    const sameDay=old?.day===sample.day;
    const increment=old?(sameDay?Math.max(0,sample.count-old.reading):sample.count):0;
    const total=(old?.total||0)+increment, reading=sameDay?Math.max(old.reading,sample.count):sample.count;
    await db.query('INSERT INTO match_steps VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(match_id,player_id) DO UPDATE SET day=EXCLUDED.day,reading=EXCLUDED.reading,total=EXCLUDED.total,observed_at=EXCLUDED.observed_at',
      [matchId,actor,sample.day,reading,total,sample.at,old?.started_at||sample.at,sample.source]);
    return {steps:total};
  });
}
module.exports={wechatIdentity,exchange,decodeReading,record,dayInChina};
