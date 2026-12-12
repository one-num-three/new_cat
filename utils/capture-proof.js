// Snapshots include recent history. Only a new personal scan during live play
// can trigger the animation. The terminal report owns the final scan.
function confirmedScene(previous, snapshot) {
  const {match, viewerId, events, serverTime}=snapshot;
  if (!viewerId || !match?.id || previous?.id!==match.id || previous?.phase!=='CHASING' ||
      !Number.isInteger(previous.eventSeq) || previous.eventSeq>=match.eventSeq ||
      previous.myStatus!=='active' || previous.myRole!==match.myRole ||
      match.phase!=='CHASING') return null;
  const cat=match.myRole==='cat';
  if (cat ? match.myStatus!=='active' : match.myRole!=='mouse'||match.myStatus!=='captured') return null;
  const actorKey=cat?'catId':'mouseId';
  const event=(events||[]).slice().reverse().find(e=>
    e.kind==='CAPTURE' && e.seq>previous.eventSeq && e.seq<=match.eventSeq &&
    e.payload?.[actorKey]===viewerId && serverTime-e.at>=0 && serverTime-e.at<=8000
  );
  if (!event) return null;
  return {key:match.id+'-'+event.seq,cat,captured:match.captured,target:match.target,
    finished:false,spectate:!!match.capturedSpectate};
}

// A referee ruling or a changed target may also close a round. Only credit
// a scan when the server reports a CAPTURE immediately before its RESULT.
function finalCapture({match:m,events=[],roster=[],viewerId}){
  if(m.phase!=='FINISHED'||m.outcome!=='cat_win'||m.reason!=='capture_target'||!(m.captured>=m.target))return '';
  const result=events.find(e=>e.kind==='RESULT'&&(!m.eventSeq||e.seq===m.eventSeq));
  if(!result||result.payload?.reason!=='capture_target'||result.payload?.outcome!=='cat_win')return '';
  const seq=result.seq-1;
  const e=events.find(e=>e.kind==='CAPTURE'&&e.seq===seq);
  const p=e?.payload;
  if(!p?.catId||!p.mouseId||p.captured!=null&&p.captured!==m.captured)return '';
  const name=(id,role)=>id===viewerId?'你':roster.find(r=>r.id===id)?.nickname||role;
  return '最后核验 · '+name(p.catId,'猫队')+' 核验了 '+name(p.mouseId,'鼠队')+' · '+m.captured+'/'+m.target;
}

// Shared token image lifecycle for the standalone code view and map sheet.
// The server issues the proof; views only persist and display its PNG.
function create(api, wx) {
  return {
    confirmedScene,finalCapture,
    removeImage(path) { if(path)try{wx.getFileSystemManager().unlinkSync(path);}catch{} },
    async refresh() {
      if(this.refreshing || !this.active)return;
      this.refreshing=true;const seq=this.tokenSerial=(this.tokenSerial||0)+1,lifecycle=this.lifecycle;
      try {
        const r=await api.token(this.data.roomId);
        if(!this.active || lifecycle!==this.lifecycle || seq!==this.tokenSerial)return;
        const localExpiry=Number.isFinite(r.serverTime)?Date.now()+r.expiresAt-r.serverTime:r.expiresAt;if(!r.qrPngBase64 || !Number.isFinite(localExpiry) || localExpiry<=Date.now())throw Error('抓捕码已过期，请重试');
        this.fileSeq=(this.fileSeq||0)+1;
        const path=wx.env.USER_DATA_PATH+'/capture-'+r.expiresAt+'-'+this.fileSeq+'.png',previous=this.imagePath;
        wx.getFileSystemManager().writeFileSync(path,r.qrPngBase64,'base64');
        if(!this.active || lifecycle!==this.lifecycle || seq!==this.tokenSerial){this.removeImage(path);return;}
        this.imagePath=path;this.expiresAt=localExpiry;this.nextRetryAt=0;
        this.setData({image:path,seconds:Math.ceil((localExpiry-Date.now())/1000),codeError:'',error:''});
        this.removeImage(previous);
      } catch(e) {
        if(!this.active || lifecycle!==this.lifecycle || seq!==this.tokenSerial)return;
        this.removeImage(this.imagePath);this.imagePath=null;this.expiresAt=0;this.nextRetryAt=Date.now()+3000;
        if(e.code==='TOKEN_UNAVAILABLE'){this.stopProof();if(!('codeOpen' in this.data))this.setData({codeError:'无法生成抓捕码：'+e.message,error:'无法生成抓捕码：'+e.message,image:'',seconds:0});return;}
        this.setData({codeError:'无法生成抓捕码：'+e.message,error:'无法生成抓捕码：'+e.message,image:'',seconds:0});
      } finally { if(seq===this.tokenSerial)this.refreshing=false; }
    }
  };
}
module.exports={create};
