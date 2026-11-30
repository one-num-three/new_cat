'use strict';

// A standalone loopback exercise using the same HTTP endpoints as the mini program.
// It creates its own in-memory database and never reads deployment configuration.
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const express = require('express');
const { createServer } = require('../server');
const {markRehearsalMembers}=require('./simulated-motion');

async function main() {
  const port=Number(process.argv[2] || 4178);
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid port');
  const origin='http://127.0.0.1:'+port, hostName='127.0.0.1:'+port;
  let players=[], official, roomPath, roomCode, seq=0, ready=false, moving=false;
  async function call(url, method='GET', body, user, cookie) {
    const response=await fetch(origin+url,{method,headers:{'Content-Type':'application/json','X-Organizer-Request':'1',
      ...(user?{Authorization:'Bearer '+user.token}:{}),...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'REHEARSAL_ERROR');
    return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const getPair=async user=>(await call(roomPath+'/organizer/pair','POST',{},user)).data;
  const ctx=await createServer({env:{NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',HOST:'127.0.0.1',DATA_DIR:'memory://'},rehearsal(app,route){
    app.use('/rehearsal',(req,res,next)=>{
      // Prevent DNS rebinding or a cross-site form from opening a practice login.
      if(req.get('host')!==hostName||(req.get('origin')&&req.get('origin')!==origin)||
         (req.method==='POST'&&req.get('X-Organizer-Request')!=='1'))return res.status(403).json({error:'FORBIDDEN'});
      res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});next();
    },express.static(path.join(__dirname,'practice')));
    app.get('/rehearsal/status',(_req,res)=>res.json({ready,roomCode}));
    app.post('/rehearsal/pair',route(async req=>{
      if(!ready)throw Error('REHEARSAL_STARTING');
      if(req.body?.role==='referee'){
        const checked=(await call(roomPath+'/organizer/check-in','POST',{nickname:'场边裁判'},official)).data;
        if(!checked.approved)throw Error('STAFF_PENDING');
        return getPair(official);
      }
      return getPair(players[0]);
    }));
    app.post('/rehearsal/capture',route(async()=>{
      if(!ready)throw Error('REHEARSAL_STARTING');
      const snap=(await call(roomPath,'GET',undefined,players[0])).data;
      if(snap.match?.phase!=='CHASING')throw Error('NOT_CHASING');
      const playerFor=role=>players.find(u=>snap.roster.some(p=>p.id===u.id&&p.role===role&&p.status==='active'));
      const proof=(await call(roomPath+'/token','POST',{},playerFor('mouse'))).data;
      return (await call(roomPath+'/capture','POST',{matchId:proof.matchId,token:proof.token,commandId:randomUUID()},playerFor('cat'))).data;
    }));
  }});
  let timer;
  try{
    await new Promise((resolve,reject)=>ctx.server.once('error',reject).listen(port,'127.0.0.1',resolve));
    for(let i=0;i<4;i++)players.push((await call('/api/v2/session/test','POST',{})).data);
    official=(await call('/api/v2/session/test','POST',{})).data;
    const names=['现场主持','木木','阿栗','小青'];
    const venue={lat:32.056,lng:118.79,radiusM:180,confirmed:true};
    const created=(await call('/api/v2/rooms','POST',{total:4,cats:1,mice:3,target:2,venue,nickname:names[0]},players[0])).data;
    roomPath='/api/v2/rooms/'+created.roomId;roomCode=created.code;
    for(const [i,p] of players.entries())if(i)await call(roomPath+'/join','POST',{nickname:names[i]},p);
    await markRehearsalMembers(ctx.service,created.roomId,players[0].id,players.map(p=>p.id));
    await call(roomPath+'/organizer/check-in','POST',{nickname:'场边裁判'},official);
    const ticket=await getPair(players[0]);
    const {cookie}=await call('/api/v2/organizer/login','POST',{code:ticket.code});
    const state=(await call('/api/v2/organizer/state','GET',undefined,null,cookie)).data;
    await call('/api/v2/organizer/referee','PUT',{playerId:official.id,enabled:true,expectedVersion:state.version,commandId:randomUUID()},null,cookie);
    await call('/api/v2/organizer/logout','POST',{},null,cookie);
    async function positions() {
      if(moving)return;moving=true;
      try{
        const s=(await call(roomPath,'GET',undefined,players[0])).data;
        const active=s.match && !['FINISHED','CANCELLED'].includes(s.match.phase);
        for(const [i,p] of players.entries()){
          const me=s.roster.find(row=>row.id===p.id);
          if(!me||(active&&!['active','joining'].includes(me.status)))continue;
          await call(roomPath+'/location','POST',{lat:venue.lat+i*.00002,lng:venue.lng,accuracy:5,sampledAt:Date.now(),
            sampleSeq:++seq,coordinateSystem:'gcj02',...(active?{matchId:s.match.id}:{})},p);
          if(!active&&!me.ready)await call(roomPath+'/ready','POST',{ready:true},p);
        }
      }finally{moving=false;}
    }
    await positions();ready=true;timer=setInterval(()=>positions().catch(()=>{}),1800);
    console.log('本机四人演练已就绪 '+origin+'/rehearsal/');
    const close=async()=>{clearInterval(timer);await ctx.close();process.exit(0);};
    process.once('SIGINT',close);process.once('SIGTERM',close);
  }catch(err){clearInterval(timer);await ctx.close();throw err;}
}
main().catch(err=>{console.error(err.message);process.exitCode=1;});
