'use strict';
const {createExercise}=require('./map-rehearsal.cjs');
const {WebSocket}=require('ws');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const {randomUUID}=require('node:crypto');
const sleep=ms=>new Promise(ok=>setTimeout(ok,ms));
async function until(check,ms=6000){
  const stop=Date.now()+ms;
  while(Date.now()<stop){const value=await check();if(value)return value;await sleep(70);}
  throw Error('等待超时 '+String(check).slice(0,85));
}
async function main(){
  const listener=net.createServer();await new Promise(ok=>listener.listen(0,'127.0.0.1',ok));
  const port=listener.address().port;await new Promise(ok=>listener.close(ok));
  const ex=await createExercise({port,minutes:14,autoCapture:false}),[room,second]=ex.rooms,all=[];
  const notes={started:new Date().toISOString(),rooms:[20,10],liveMs:0},views=new Map(),recv=new Map();
  const wsBase=ex.origin.replace('http:','ws:'),call=ex.call;
  function socket(url,headers,onFrame){
    const ws=new WebSocket(wsBase+url,{headers});all.push(ws);
    ws.on('error',()=>{});ws.on('message',buf=>{const x=JSON.parse(buf);onFrame(x);});return ws;
  }
  const openPlayer=b=>socket('/api/v2/live?room='+room.id,{Authorization:'Bearer '+b.user.token},x=>{
    if(x.type!=='SNAPSHOT')return;views.set(b.user.id,x.payload);
    if(x.payload.match?.scoringRule?.revision===2&&!recv.has(b.user.id))recv.set(b.user.id,Date.now());
  });
  const desk='/api/v2/organizer',rp='/api/v2/rooms/'+room.id,mp=desk+'/workspace/rooms/'+room.id;
  let operator,screenTimer,screenBusy=false,screenRuleAt,hostRuleAt,publicKeys;
  try{
    const pair=(await call(rp+'/organizer/pair','POST',{},ex.host)).data;
    const login=await call(desk+'/login','POST',{code:pair.code});
    const get=async (p,method='GET',body)=>(await call(p,method,body,null,login.cookie)).data;
    const display=await get(desk+'/screen','POST',{enabled:true,expectedScreen:null});
    const pullScreen=async()=>{if(screenBusy)return;screenBusy=true;try{
      const res=await fetch(ex.origin+'/api/v2/screen',{headers:{Authorization:'Bearer '+display.token}});
      const data=await res.json();if(data.revision===2&&!screenRuleAt)screenRuleAt=Date.now();
      publicKeys=Object.keys(data);assert(!publicKeys.includes('members')&&!publicKeys.includes('position'));
    }finally{screenBusy=false;}};
    await pullScreen();screenTimer=setInterval(()=>pullScreen().catch(()=>{}),1500);
    socket('/api/v2/organizer/live?room='+room.id,{Cookie:login.cookie},x=>{
      if(x.type==='ROOM'){operator=x.room;if(operator.board.revision===2&&!hostRuleAt)hostRuleAt=Date.now();}
    });
    const clients=room.bots.map(openPlayer);await until(()=>views.size===20&&operator?.members.length===20,15000);
    const id=room.matchId;
    const start=(await ex.ctx.store.room(room.id)).state.match.startedAt;
    const before=await get(mp),sent=Date.now();
    await get(desk+'/rule','POST',{matchId:id,expectedSeq:before.seq,target:before.board.target,capturePoints:3,reason:'长测核验抓捕分',commandId:randomUUID()});
    await until(()=>recv.size===20&&hostRuleAt&&screenRuleAt,8000);
    const lag=[...recv.values()].map(t=>t-sent).sort((a,b)=>a-b);
    notes.ruleLatencyMs={players:lag,p50:lag[9],p95:lag[18],max:lag[19],host:hostRuleAt-sent,screen:screenRuleAt-sent};
    const subject=operator.members.find(p=>p.team==='cat');
    const act=async delta=>{const state=await get(mp);return get(mp+'/ruling','POST',{matchId:id,expectedSeq:state.seq,team:subject.team,playerId:subject.id,delta,reason:'现场复核',commandId:randomUUID()});};
    await act(2);await act(-1);
    await until(()=>views.get(subject.id)?.match?.myScore===1&&operator.members.find(p=>p.id===subject.id)?.score===1);
    notes.personalScore=1;
    const weak=room.bots[2];weak.weakUntil=Date.now()+7000;
    await until(()=>operator.members.find(p=>p.id===weak.user.id)?.quality?.accepted===false);
    const quality=operator.members.find(p=>p.id===weak.user.id);
    assert(quality.position&&quality.quality.accuracy===176);
    await until(()=>operator.members.find(p=>p.id===weak.user.id)?.quality?.accepted===true,12000);
    notes.gps={rejectedAccuracyM:quality.quality.accuracy,lastAcceptedAccuracyM:quality.position.accuracy,recovered:true};
    await until(()=>operator.board.phase==='CHASING',95000);
    const capture=await ex.capture(room);notes.capture=capture.captured;
    const cap=await get(mp+'/players/'+room.bots.find(p=>p.name===capture.cat).user.id+'?match='+id);
    assert(cap.points.length>1&&cap.captures[0].position&&cap.steps?.source==='simulation');
    notes.trackAtCapture=cap.points.length;
    await sleep(14000);
    const used=await ex.useItem(room);
    const item=await get(mp+'/players/'+room.bots.find(p=>p.name===used.name).user.id+'?match='+id);
    assert(item.item?.expiresAt>item.at);notes.activeItem=item.item.kind;
    const offline=room.bots.at(-1);clients.at(-1).terminate();offline.offlineUntil=Date.now()+30000;
    const down=Date.now();await sleep(30300);views.delete(offline.user.id);openPlayer(offline);
    await until(()=>views.has(offline.user.id));
    notes.reconnect={offlineMs:Date.now()-down,matchRestored:views.get(offline.user.id).match?.id===id};
    for(;;){
      const elapsed=Date.now()-start;
      if(operator.board.phase==='PAUSED'){await sleep(2000);const st=await get(mp);if(st.board.phase==='PAUSED')await get(desk+'/control/resume','POST',{phase:'PAUSED',matchId:id,expectedSeq:st.seq,commandId:randomUUID()});}
      if(operator.board.phase==='FINISHED')break;
      if(elapsed>1000000)throw Error('场次超时');
      await sleep(1000);
    }
    const report=await get(desk+'/reports/'+id);
    notes.liveMs=Date.now()-start;notes.reportMs=Date.now()-report.endedAt;notes.reconciled=report.reconciled;
    notes.ended=report.outcome;notes.score=report.score;notes.publicKeys=publicKeys;
    const other=await get(desk+'/workspace/rooms/'+second.id);assert.equal(other.members.length,10);
    assert.equal(other.board.score.cat,0);assert.equal(report.participants.length,20);assert.equal(report.reconciled,true);
    assert(notes.liveMs>=900000&&notes.reportMs<=60000&&notes.reconnect.matchRestored&&lag[19]<=3000&&notes.ruleLatencyMs.host<=2000&&notes.ruleLatencyMs.screen<=2000);
    console.log(JSON.stringify(notes,null,2));
    fs.writeFileSync(path.join(__dirname,'../../organizer-evidence/map-live.json'),JSON.stringify(notes,null,2)+'\n');
  }finally{clearInterval(screenTimer);for(const ws of all)ws.terminate();await ex.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
