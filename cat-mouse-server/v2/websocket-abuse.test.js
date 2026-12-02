const { test } = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { createServer } = require('./server');

test('concurrent websocket upgrades and message floods are bounded', async () => {
  const ctx = await createServer({ env: { NODE_ENV: 'test', DATA_DIR: 'memory://' } });
  let sessionChecks=0;
  ctx.store.session = async token => { sessionChecks++; return token === 'valid' ? 'actor' : null; };
  ctx.service.read = async () => ({});
  ctx.roomIdle.seen = async () => {};
  ctx.server.listen(0, '127.0.0.1');
  await new Promise(resolve => ctx.server.once('listening', resolve));
  const url=`ws://127.0.0.1:${ctx.server.address().port}/api/v2/live?room=room`;
  const sockets=[];
  const connect=()=>new Promise((resolve,reject)=>{
    const ws=new WebSocket(url,{headers:{Authorization:'Bearer valid'}});
    sockets.push(ws);ws.once('open',()=>resolve(ws));ws.once('error',reject);
  });
  try {
    await Promise.all(Array.from({length:10},connect));
    await new Promise(resolve=>setTimeout(resolve,100));
    const open=sockets.filter(ws=>ws.readyState===WebSocket.OPEN);
    assert.equal(open.length,3);
    const ws=open[0], before=sessionChecks;
    for(let i=0;i<30;i++)ws.pong();
    await new Promise(resolve=>setTimeout(resolve,100));
    assert.equal(sessionChecks,before,'unsolicited pong does not refresh presence');
    const closed=new Promise(resolve=>ws.once('close',resolve));
    for(let i=0;i<21;i++)ws.send('PING');
    assert.equal(await closed,1008);
    const large=open[1], oversized=new Promise(resolve=>large.once('close',resolve));
    large.send('x'.repeat(1025));
    assert.equal(await oversized,1009);
  } finally {
    for(const ws of sockets)ws.terminate();
    await ctx.close();
  }
});
