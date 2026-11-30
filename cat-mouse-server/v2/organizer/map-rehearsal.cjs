'use strict';
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const express=require('express');
const {createServer}=require('../server');
const {distance}=require('../rules');

const sites=[
  {mapId:'xuanwu-v4',lat:32.0715232,lng:118.793971,radiusM:145},
  {mapId:'seu-jiulonghu-v1',lat:31.8877743,lng:118.8192074,radiusM:240}
];
const names=['阿岚','小北','南瓜','栗子','小禾','阿卓','薄荷','团子','柚子','小满','山竹','青竹','木木','松子','阿青','小川','小秋','白桃','橘子','小池'];
function point(venue,x,y){return {lat:venue.lat+y/111320,lng:venue.lng+x/(111320*Math.cos(venue.lat*Math.PI/180))};}
async function createExercise({port=4178,minutes=60,counts=[20,10],autoCapture=true}={}){
  const origin='http://127.0.0.1:'+port,rooms=[];
  let ready=false,closed=false,timer,updating=false,host,official;
  async function call(url,method='GET',body,user,cookie){
    const response=await fetch(origin+url,{method,headers:{'Content-Type':'application/json','X-Organizer-Request':'1',...(user?{Authorization:'Bearer '+user.token}:{}),...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'REHEARSAL_ERROR');
    return {data,cookie:response.headers.get('set-cookie')?.split(';')[0]};
  }
  const createUser=async()=>(await call('/api/v2/session/test','POST',{})).data;
  const getRoom=id=>{const room=rooms.find(r=>r.id===id);if(!room)throw Error('ROOM_NOT_FOUND');return room;};
  const send=(r,tail,method,body,user=host)=>call('/api/v2/rooms/'+r.id+tail,method,body,user).then(result=>result.data);
  const pair=(room,user)=>send(room,'/organizer/pair','POST',{},user);
  const ctx=await createServer({env:{NODE_ENV:'test',HOST:'127.0.0.1',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:'memory://'},rehearsal(app,route){
    app.use('/rehearsal',(req,res,next)=>{
      if(req.get('host')!==new URL(origin).host||(req.get('origin')&&req.get('origin')!==origin)||(req.method==='POST'&&req.get('X-Organizer-Request')!=='1'))return res.status(403).json({error:'FORBIDDEN'});
      res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});next();
    });
    app.use('/rehearsal',express.static(path.join(__dirname,'map-practice')));
    app.get('/rehearsal/status',(_req,res)=>res.json({ready,rooms:rooms.map(r=>({id:r.id,code:r.code,venue:r.label,count:r.bots.length}))}));
    app.post('/rehearsal/pair',route(req=>{
      if(!ready)throw Error('REHEARSAL_STARTING');
      return pair(req.body.room?getRoom(req.body.room):rooms[0],req.body.role==='referee'?official:host);
    }));
    app.post('/rehearsal/action',route(async req=>{
      if(!ready)throw Error('REHEARSAL_STARTING');
      const room=getRoom(req.body.room);
      if(req.body.action==='capture')return capture(room);
      if(req.body.action==='item')return useItem(room);
      if(req.body.action==='quality'){
        const b=room.bots.find(p=>p.user.id===req.body.playerId)||room.bots[2];
        b.weakUntil=Date.now()+9000;return {name:b.name};
      }
      if(req.body.action==='restart')return startRoom(room);
      throw Error('INVALID_COMMAND');
    }));
  }});
  async function upload(r,b,active,now){
    const pos=point(r.venue,b.x,b.y);
    const low=active&&b.weakUntil>now;
    await send(r,'/location','POST',{...pos,coordinateSystem:'gcj02',accuracy:low?76:b.accuracy,sampledAt:now,sampleSeq:++b.seq,...(active?{matchId:r.matchId}:{})},b.user);
    if(active&&!r.paused&&now-b.stepAt>6500){b.stepAt=now;await send(r,'/steps/test','POST',{matchId:r.matchId,count:b.steps},b.user);}
  }
  async function startRoom(r){
    const state=await send(r,'','GET');
    if(state.match&&!['FINISHED','CANCELLED'].includes(state.match.phase))throw Error('IN_PROGRESS');
    for(const b of r.bots){await upload(r,b,false,Date.now());await send(r,'/ready','POST',{ready:true},b.user);}
    const started=await send(r,'/start','POST',{});
    r.matchId=started.match.id;r.startAt=Date.now();r.lastWalkAt=r.startAt;r.lastCapture=0;r.lastUse=0;r.completed=false;
    for(const b of r.bots){b.stepAt=0;b.steps=0;b.walked=0;}
    return {id:r.id,matchId:r.matchId};
  }
  async function capture(r){
    const snap=await send(r,'','GET');
    if(snap.match?.phase!=='CHASING')throw Error('NOT_CHASING');
    const active=role=>r.bots.filter(b=>snap.roster.some(p=>p.id===b.user.id&&p.role===role&&p.status==='active'));
    const pairs=active('cat').flatMap(cat=>active('mouse').map(mouse=>({cat,mouse,metres:distance(point(r.venue,cat.x,cat.y),point(r.venue,mouse.x,mouse.y))})));
    const chosen=pairs.sort((a,b)=>a.metres-b.metres)[0];
    if(!chosen||chosen.metres>48)throw Error('LOCATION_REQUIRED');
    const proof=await send(r,'/token','POST',{},chosen.mouse.user);
    const result=await send(r,'/capture','POST',{matchId:proof.matchId,token:proof.token,commandId:randomUUID()},chosen.cat.user);
    r.lastCapture=Date.now();
    return {...result,cat:chosen.cat.name,mouse:chosen.mouse.name};
  }
  async function useItem(r){
    const snap=await send(r,'','GET');
    if(snap.match?.phase!=='CHASING')throw Error('NOT_CHASING');
    for(const b of r.bots.slice(0,3)){
      const s=await send(r,'','GET',undefined,b.user);
      if(!s.supply?.held||s.supply.cooldownMs>0)continue;
      const result=await send(r,'/items/use','POST',{matchId:s.match.id,level:1,chargeWindow:s.supply.chargeWindow,commandId:randomUUID()},b.user);
      r.lastUse=Date.now();return {...result,name:b.name};
    }
    throw Error('SUPPLY_EMPTY');
  }
  async function updateRoom(r){
    const snap=await send(r,'','GET'),phase=snap.match?.phase;
    if(!phase||['FINISHED','CANCELLED'].includes(phase)){r.completed=true;return;}
    r.matchId=snap.match.id;
    r.paused=phase==='PAUSED';
    const now=Date.now(),dt=Math.min(3,Math.max(0,(now-r.lastWalkAt)/1000));
    r.lastWalkAt=now;
    const active=new Map(snap.roster.filter(p=>p.status==='active').map(p=>[p.id,p.role]));
    const neighbours=r.bots.filter(b=>active.has(b.user.id)&&!(b.offlineUntil>now)).map(b=>({x:b.x,y:b.y,role:active.get(b.user.id)}));
    for(const b of r.bots){
      const role=active.get(b.user.id);
      if(!role||b.offlineUntil>now)continue;
      if(phase!=='PAUSED'){
        let closest=null,range=role==='cat'?52:17;
        for(const other of neighbours){
          if(other.role===role)continue;
          const d=Math.hypot(other.x-b.x,other.y-b.y);
          if(d<range){range=d;closest=other;}
        }
        const intent=closest&&role==='mouse'?{x:2*b.x-closest.x,y:2*b.y-closest.y}:closest;
        const next=b.walker.advance(dt,intent);
        b.walked+=next.metres;b.steps=Math.floor(b.walked/.72);b.x=next.x;b.y=next.y;
      }
      await upload(r,b,true,Date.now());
    }
    if(autoCapture&&phase==='CHASING'&&Date.now()-(r.lastCapture||r.startAt)>115000&&snap.match.captured<2){
      try{await capture(r);}catch(e){if(!['LOCATION_REQUIRED','NOT_CHASING','ALREADY_CAPTURED'].includes(e.message))throw e;}
    }
    if(autoCapture&&phase==='CHASING'&&Date.now()-(r.lastUse||r.startAt)>160000){
      r.lastUse=Date.now();
      try{await useItem(r);}catch(e){if(e.message!=='SUPPLY_EMPTY')throw e;}
    }
  }
  async function tick(){
    if(updating||closed)return;updating=true;
    try{for(const r of rooms)await updateRoom(r);}
    catch(e){if(!closed)console.error('模拟上报',e.message);}finally{updating=false;}
  }
  try{
    await new Promise((ok,fail)=>ctx.server.once('error',fail).listen(port,'127.0.0.1',ok));
    host=await createUser();official=await createUser();
    for(const [j,venue] of sites.entries()){
      const total=counts[j],cats=Math.max(1,Math.floor(total/4)),mice=total-cats;
      const created=(await call('/api/v2/rooms','POST',{total,cats,mice,target:mice,hostMode:'referee',activityName:j?'九龙湖校园赛':'湖畔追逐赛',chaseMinutes:minutes,venue:{...venue,confirmed:true},nickname:'现场主持'},host)).data;
      const r={id:created.roomId,code:created.code,label:j?'九龙湖校园场':'玄武湖公园场',venue,bots:[]};
      rooms.push(r);
      const walkers=require('./walking-routes.cjs').walkersFor(venue,total,r.id);
      for(let i=0;i<total;i++){
        const user=await createUser(),name=i&&j?'校场'+names[i]:names[i],p=walkers[i].position;
        await send(r,'/join','POST',{nickname:name},user);
        r.bots.push({user,name,...p,walker:walkers[i],seq:0,steps:0,walked:0,stepAt:0,accuracy:[4,8,12,22,9,32,6,17][i%8]});
      }
      await upload(r,{...r.bots[0],user:host},false,Date.now());
      let state=await send(r,'','GET');
      const added=await send(r,'/supply','PUT',{action:'addHere',walkableConfirmed:true,expectedVersion:state.version,commandId:randomUUID()});
      await send(r,'/supply','PUT',{action:'enable',expectedVersion:added.version,commandId:randomUUID()});
      await send(r,'/organizer/check-in','POST',{nickname:'场边裁判'},official);
      const ticket=await pair(r,host),login=await call('/api/v2/organizer/login','POST',{code:ticket.code});
      state=(await call('/api/v2/organizer/state','GET',undefined,null,login.cookie)).data;
      await call('/api/v2/organizer/referee','PUT',{playerId:official.id,enabled:true,expectedVersion:state.version,commandId:randomUUID()},null,login.cookie);
      await call('/api/v2/organizer/logout','POST',{},null,login.cookie);
      await startRoom(r);
    }
    await tick();ready=true;timer=setInterval(tick,1600);
    return {ctx,rooms,call,host,official,origin,capture,useItem,async close(){closed=true;clearInterval(timer);while(updating)await new Promise(r=>setTimeout(r,30));await ctx.close();}};
  }catch(e){closed=true;clearInterval(timer);await ctx.close();throw e;}
}
if(require.main===module){
  const port=Number(process.argv[2]||4178);
  createExercise({port}).then(ex=>{
    console.log('两个演练场地已就绪 '+ex.origin+'/rehearsal/');
    for(const signal of ['SIGINT','SIGTERM'])process.once(signal,async()=>{await ex.close();process.exit(0);});
  }).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={createExercise};
