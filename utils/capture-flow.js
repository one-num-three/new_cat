const qr=require('./qr-protocol');
const uuid=()=> 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:(r&3|8)).toString(16);});
function create(api,location,wx){return {
 scan(){if(!this.data.canScan||this.data.loading||this.scanning||this.data.offline)return;if(this.devPreview){this.previewCapture();return;}if(this.pendingCapture){this.retryCapture();return;}this.captureFeedback=null;this.setData({error:'',captureMoments:[]});this.scanning=true;if(location&&'setModalOpen' in location&&typeof location.setModalOpen==='function')location.setModalOpen(true);const roomId=this.data.roomId,matchId=this.data.match?.id;
  wx.scanCode({onlyFromCamera:true,scanType:['qrCode'],success:r=>{if(this.unloaded||this.data.roomId!==roomId||this.data.match?.id!==matchId||this.data.terminal)return;try{const proof=qr.readCapture(r,roomId,matchId);this.pendingCapture={...proof,commandId:uuid(),roomId,eventSeq:this.data.match.eventSeq,viewerId:wx.getStorageSync?.('v2UserId')};if(!this.active||this.data.offline)this.setData({captureRetry:true});else this.submitCapture();}catch(e){this.captureFeedback={matchId,message:e.message};this.setData({error:e.message});}},fail:e=>{if(!this.unloaded&&!this.data.terminal)this.setData({error:/cancel/.test(e.errMsg||'')?'已取消扫码':'相机不可用，请检查权限'});},complete:()=>{if(location&&'setModalOpen' in location&&typeof location.setModalOpen==='function')location.setModalOpen(false);this.scanning=false;}});
 },
 retryCapture(){if(this.pendingCapture)return this.submitCapture();},
 async submitCapture(){
  const pending=this.pendingCapture;
  if(!pending||this.submittingCapture||this.data.loading||this.unloaded||this.data.terminal)return;
  const sameViewer=()=>!pending.viewerId||pending.viewerId===wx.getStorageSync?.('v2UserId');
  if(!sameViewer()||pending.roomId!==this.data.roomId||pending.matchId!==this.data.match?.id){
    this.pendingCapture=null;this.setData({captureRetry:false,error:'对局或账号已变化，请重新扫码'});return;
  }
  if(!this.active||this.data.offline||!this.data.canScan){this.setData({captureRetry:true});return;}
  this.submittingCapture=true;this.captureFeedback=null;
  this.setData({loading:true,checkingCode:true,captureRetry:false,error:''});
  const epoch=this.captureEpoch,current=()=>this.active&&!this.unloaded&&this.captureEpoch===epoch&&
    this.pendingCapture===pending&&!this.data.terminal&&sameViewer()&&this.data.roomId===pending.roomId&&this.data.match?.id===pending.matchId;
  try{
    if(!pending.confirmed){
      try{await location.once(pending.roomId,current);}catch{}
      if(!current())return;
      if(this.data.offline||!this.data.canScan||this.emergencyRequest){this.setData({captureRetry:true});return;}
      const result=await api.capture(pending.roomId,{matchId:pending.matchId,token:pending.token,commandId:pending.commandId});
      if(!current())return;
      if(!result?.accepted||result.matchId&&result.matchId!==pending.matchId)throw Error('核验待确认');
      pending.confirmed=true;
      pending.outcome=result.outcome;
    }
    // After acceptance retry only the room read, even if a poll is queued.
    await this.poll(true);
    if(!current())return;
    if(pending.outcome||this.data.offline||this.fetching){
      this.setData({captureRetry:true});return;
    }
    this.pendingCapture=null;
    if(!this.data.captureMoments?.length)wx.showToast({title:'核验已登记',icon:'none'});
  }catch(e){
    if(!current())return;
    const uncertain=pending.confirmed||!e.code||/^(HTTP_5|NETWORK_)/.test(e.code)||e.code==='INTERNAL';
    if(!uncertain)this.pendingCapture=null;
    const message=uncertain?'核验结果待确认，请点「重试核验」，无需重扫':'核验未完成：'+e.message;
    this.captureFeedback={matchId:pending.matchId,message};this.setData({captureRetry:uncertain,error:message});
    if(!uncertain)await this.poll(true);
  }finally{
    if(this.captureEpoch===epoch){this.submittingCapture=false;if(this.active&&!this.unloaded)this.setData({loading:false,checkingCode:false});}
  }
 }
};}
module.exports={create};
