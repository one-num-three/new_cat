'use strict';
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const express=require('express');
const {createServer}=require('../server');
const {distance}=require('../rules');
const {markRehearsalMembers}=require('./simulated-motion');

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
  const getRoom=id=>{
    if(!rooms.length)throw Error('REHEARSAL_EMPTY');
    const room=id?rooms.find(r=>r.id===id):rooms[0];
    if(!room)throw Error('ROOM_NOT_FOUND');
    return room;
  };
  const send=(r,tail,method,body,user=host)=>call('/api/v2/rooms/'+r.id+tail,method,body,user).then(result=>result.data);
  const pair=(room,user)=>send(room,'/organizer/pair','POST',{},user);
  const ctx=await createServer({env:{NODE_ENV:'test',HOST:'127.0.0.1',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:'memory://'},rehearsal(app,route){
    app.use('/rehearsal',(req,res,next)=>{
      if(req.get('host')!==new URL(origin).host||(req.get('origin')&&req.get('origin')!==origin)||(req.method==='POST'&&req.get('X-Organizer-Request')!=='1'))return res.status(403).json({error:'FORBIDDEN'});
      res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});next();
    });
    app.use('/rehearsal',express.static(path.join(__dirname,'map-practice')));
    app.get('/rehearsal/status',route(async()=>({ready,rooms:await Promise.all(rooms.map(async r=>{
      const room=await ctx.store.room(r.id);
      return {id:r.id,code:r.code,venue:r.label,count:room?.state.members.filter(p=>p.simulated).length||0};
    }))})));
    app.post('/rehearsal/pair',route(req=>{
      if(!ready)throw Error('REHEARSAL_STARTING');
      return pair(getRoom(req.body.room),req.body.role==='referee'?official:host);
    }));
    app.post('/rehearsal/action',route(async req=>{
      if(!ready)throw Error('REHEARSAL_STARTING');
      if(!req.body.room)throw Error('ROOM_NOT_FOUND');
      const room=getRoom(req.body.room);
      if(req.body.action==='capture')return capture(room);
      if(req.body.action==='item')return useItem(room);
      if(req.body.action==='quality'){
        const id=req.body.playerId;
        const b=id?room.bots.find(p=>p.user.id===id):room.bots[2];
        if(!b){
          const current=await ctx.store.room(room.id);
          const member=current?.state.members.find(p=>p.id===id&&p.simulated&&p.simulationDriver==='server');
          await ctx.simulations.poll();
          if(!member||!ctx.simulations.simulateWeak(room.id,id))throw Error('NOT_MEMBER');
          return {name:member.nickname};
        }
        b.weakUntil=Date.now()+9000;return {name:b.name};
      }
      if(req.body.action==='restart')return startRoom(room);
      throw Error('INVALID_COMMAND');
    }));
    return {directEntry:{origin,hostSession(){
      if(!ready)throw Error('REHEARSAL_STARTING');
      return {roomId:getRoom().id,hostId:host.id,token:host.token};
    }}};
  }});
  ctx.service.updates.on('roomDeleted',({roomId})=>{
    const index=rooms.findIndex(r=>r.id===roomId);
    if(index!==-1)rooms.splice(index,1);
  });
  async function upload(r,b,active,now){
    const pos=point(r.venue,b.x,b.y);
    const low=active&&b.weakUntil>now;
    await send(r,'/location','POST',{...pos,coordinateSystem:'gcj02',accuracy:low?176:b.accuracy,sampledAt:now,sampleSeq:++b.seq,...(active?{matchId:r.matchId}:{})},b.user);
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
    const snap=await ctx.service.read(r.id,host.id);
    if(snap.match?.phase!=='CHASING')throw Error('NOT_CHASING');
    const active=role=>snap.roster.filter(p=>p.simulated===true&&p.role===role&&p.status==='active')
      .map(p=>({...p,position:ctx.service.fresh(p.id,r.id)})).filter(p=>p.position);
    const pairs=active('cat').flatMap(cat=>active('mouse').map(mouse=>({cat,mouse,metres:distance(cat.position,mouse.position)})));
    const chosen=pairs.sort((a,b)=>a.metres-b.metres)[0];
    if(!chosen||chosen.metres>48)throw Error('LOCATION_REQUIRED');
    const proof=await ctx.service.token(r.id,chosen.mouse.id);
    const result=await ctx.service.capture(r.id,chosen.cat.id,{matchId:proof.matchId,token:proof.token,commandId:randomUUID()});
    r.lastCapture=Date.now();
    return {...result,cat:chosen.cat.nickname,mouse:chosen.mouse.nickname};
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
    // Timer reads run on behalf of the simulator, without a human browser in the room.
    const snap=await ctx.service.read(r.id,host.id),phase=snap.match?.phase;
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
    try{
      for(const r of [...rooms]){
        try{await updateRoom(r);}
        catch(e){if(!closed&&rooms.includes(r))console.error('模拟上报',e.message);}
      }
    }finally{updating=false;}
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
      await markRehearsalMembers(ctx.service,r.id,host.id,r.bots.map(b=>b.user.id));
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
