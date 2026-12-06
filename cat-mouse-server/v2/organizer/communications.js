'use strict';
const {isUuid,hash}=require('../store');
const {ended,requireRole}=require('./activity');
async function message(service,id,actor,kind,input,platform=false){
  return service.mutate(id,actor,async(room,db)=>{
    const m=room.state.match;
    if(!m||m.id!==input?.matchId||!isUuid(input.commandId))throw Error('MATCH_CHANGED');
    if(kind!=='SOS'&&!(platform&&service.isWorkspaceOperator(actor)))requireRole(room,actor,kind==='BROADCAST');
    const scope='communications:'+m.id,digest=hash(JSON.stringify([kind,input.text??null,input.playerId??null,input.requestId??null]));
    const prior=await service.receipt(db,scope,actor,input.commandId,digest);if(prior)return prior;
    if(ended(m))throw Error('MATCH_FINISHED');
    m.helpRequests=m.helpRequests||{};
    let data;
    if(kind==='BROADCAST'){
      const text=input.text;
      if(typeof text!=='string'||!text.trim()||text.trim().length>120||/[\u0000-\u001f]/.test(text))throw Error('INVALID_REASON');
      data={text:text.trim()};m.announcement={...data,seq:m.eventSeq+1,at:service.now()};
      service.pushNotice(room.state,data.text,'broadcast');
    }else if(kind==='SOS'){
      const p=m.participants.find(p=>p.id===actor);if(!p||p.status==='left')throw Error('FORBIDDEN');
      data={playerId:actor};m.helpRequests[actor]={id:input.commandId,at:service.now()};
    }else{
      if(!isUuid(input.playerId)||m.helpRequests[input.playerId]?.id!==input.requestId)throw Error('VERSION_CONFLICT');
      data={playerId:input.playerId};delete m.helpRequests[input.playerId];
    }
    await service.event(db,m,kind,{...data,actor},kind==='BROADCAST'?data:null);
    const result={seq:m.eventSeq};await service.saveReceipt(db,scope,actor,input.commandId,digest,result);return result;
  },undefined,platform?'operator':false);
}
module.exports={message};
