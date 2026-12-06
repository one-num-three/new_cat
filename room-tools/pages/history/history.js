const presentation=require('../../../utils/presentation');
const api=require('../../../utils/v2'),catalog=require('../../../utils/venue-catalog');
const tapHaptic=(type='light')=>{try{if(typeof wx!=='undefined'&&'vibrateShort' in wx)wx.vibrateShort({type});}catch{}};
const TTL_MS=7*24*3600*1000;
function formatDate(ts){
  const n=Number(ts);
  if(!Number.isFinite(n))return '—';
  const d=new Date(n);
  const pad=v=>String(v).padStart(2,'0');
  return `${pad(d.getMonth()+1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function enrich(list,viewerId){
  const now=Date.now();
  return (Array.isArray(list)?list:[]).filter(item=>viewerId&&item?.viewerId===viewerId).map(item=>{
    const outcome=item.outcome==='cat_win'?'猫队胜':item.outcome==='mouse_win'?'鼠队胜':'已取消';
    const outcomeTone=item.outcome==='cat_win'?'sdvBadgeAmber':item.outcome==='mouse_win'?'sdvBadgeGreen':'sdvBadgeGray';
    const validEnd=Number.isFinite(item.endedAt);
    const fresh=validEnd&&now>=item.endedAt&&now-item.endedAt<=TTL_MS;
    const participant=['cat','mouse'].includes(item.myRole);
    const isReferee=item.myRole==='referee'||!!item.isReferee;
    const trackValid=fresh&&item.trackVersion==='tracks-v1'&&(participant||item.owner||isReferee);
    const canPoster=trackValid&&participant;
    return {
      ...item,
      dateText:formatDate(item.endedAt),
      roleText:participant?(item.myRole==='cat'?'猫队':'鼠队'):'场外裁判',
      outcomeLabel:outcome,
      outcomeTone,
      isReferee,
      trackValid,
      canPoster
    };
  });
}
Page({
  data:{fontScale:1,navHeight:64,viewportWidth:390,viewportHeight:844,safeBottom:0,themeMode:'day',nightMode:false,records:[],totalCount:0,winCount:0,captureSum:0,clearModalOpen:false},
  onLoad(){this.setData(presentation.metrics());},
  onShow(){
    this.active=true;
    this.revision=(this.revision||0)+1;
    let themeMode='day',nightMode=false,raw=[],viewerId='';
    try{
      if(typeof wx!=='undefined'&&'getStorageSync' in wx){
        const t=wx.getStorageSync('sdvTheme');
        themeMode=t==='night'||t==='dusk'?t:'day';
        nightMode=themeMode!=='day';
        viewerId=wx.getStorageSync('v2UserId')||'';
        raw=wx.getStorageSync('v2MatchHistory');
      }
    }catch{}
    let records=[];
    try{records=enrich(raw,viewerId);}catch{records=[];}
    const winCount=records.filter(r=>(r.myRole==='cat'&&r.outcome==='cat_win')||(r.myRole==='mouse'&&r.outcome==='mouse_win')).length;
    const captureSum=records.reduce((acc,r)=>{
      const v=Number.isFinite(Number(r.myTeamCaptured))?Number(r.myTeamCaptured):(r.myRole==='cat'?(Number(r.captured)||0):0);
      return acc+v;
    },0);
    const known=new Set(records.map(r=>r.matchId)),now=Date.now();
    this.legacy=viewerId&&Array.isArray(raw)?[...new Set(raw.filter(r=>r&&!r.viewerId&&typeof r.matchId==='string'&&
      !known.has(r.matchId)&&Number.isFinite(r.endedAt)&&now>=r.endedAt&&now-r.endedAt<=TTL_MS).map(r=>r.matchId))].slice(0,30):[];
    this.viewer=viewerId;
    this.setData({themeMode,nightMode,records,totalCount:records.length,winCount,captureSum,canRecover:!!this.legacy.length,recovering:false,recoveryNote:''});
  },
  onHide(){this.active=false;this.revision++;},
  onUnload(){this.onHide();},
  async recoverLegacy(){
    if(!this.active||!this.viewer||this.data.recovering||!this.legacy?.length)return;
    const viewer=this.viewer,run=this.revision;
    const live=()=>this.active&&this.revision===run&&wx.getStorageSync('v2UserId')===viewer;
    if(!live())return;
    this.setData({recovering:true,recoveryNote:''});
    let recovered=0,interrupted=false;
    try{
      await api.session();
      for(const id of this.legacy){
        if(!live())return;
        let r;
        try{r=await api.tracks(id,'self');}catch(e){
          if(e.status===403||['MATCH_NOT_FINISHED','TRACK_NOT_AVAILABLE','TRACK_EXPIRED'].includes(e.code))continue;
          throw e;
        }
        if(!live())return;
        const p=r?.players?.[0];
        if(r?.matchId!==id||r.schema!=='tracks-v1'||r.scope!=='self'||r.players?.length!==1||p?.id!==viewer||!Number.isFinite(r.endedAt))continue;
        // Legacy summaries have no owner. Reconstruct display fields solely from the authenticated result.
        const entry={matchId:id,viewerId:viewer,venueName:(r.venue?.mapId&&catalog.get(r.venue.mapId)?.label)||'活动场地',
          mapId:r.venue?.mapId,myRole:p.role,myStatus:p.status,outcome:r.outcome,endedAt:r.endedAt,trackVersion:r.schema,owner:r.canExportAll===true};
        const stored=wx.getStorageSync('v2MatchHistory');
        const list=Array.isArray(stored)?stored:[];
        wx.setStorageSync('v2MatchHistory',[entry,...list.filter(x=>!(x?.matchId===id&&(!x.viewerId||x.viewerId===viewer)))]);
        recovered++;
      }
    }catch{interrupted=true;}
    if(!live())return;
    this.onShow();
    this.setData({canRecover:interrupted&&!!this.legacy.length,recoveryNote:interrupted?'旧记录核验中断，可稍后重试':recovered?'已找回 '+recovered+' 场本人参加的活动':'本机没有可恢复的本人记录'});
  },
  onResize(e){this.setData(presentation.resize(e));},
  openTracks(e){
    tapHaptic();
    const id=e.currentTarget.dataset.id,record=this.data.records.find(r=>r.matchId===id);
    if(!record?.trackValid||!this.viewer||this.viewer!==wx.getStorageSync('v2UserId'))return;
    const allScope=!!(record.owner||record.myRole==='referee'||record.isReferee);
    wx.navigateTo({url:'/room-tools/pages/tracks/tracks?matchId='+encodeURIComponent(id)+'&scope='+(allScope?'all':'self')});
  },
  openPoster(e){
    tapHaptic();
    const id=e.currentTarget.dataset.id;
    if(!this.viewer||this.viewer!==wx.getStorageSync('v2UserId')||!this.data.records.some(r=>r.matchId===id&&r.canPoster))return;
    wx.navigateTo({url:'/room-tools/pages/share/share?matchId='+encodeURIComponent(id)});
  },
  promptClear(){tapHaptic();this.setData({clearModalOpen:true});},
  closeClear(){this.setData({clearModalOpen:false});},
  confirmClear(){
    tapHaptic();
    this.revision++;
    try{
      if(typeof wx!=='undefined'&&'getStorageSync' in wx){
        const viewerId=wx.getStorageSync('v2UserId')||'';
        const raw=wx.getStorageSync('v2MatchHistory');
        if(!viewerId||viewerId!==this.viewer)return;
        const kept=Array.isArray(raw)?raw.filter(item=>item&&item.viewerId!==viewerId):[];
        if(kept.length&&'setStorageSync' in wx)wx.setStorageSync('v2MatchHistory',kept);
        else if('removeStorageSync' in wx)wx.removeStorageSync('v2MatchHistory');
      }
    }catch{}
    this.setData({records:[],totalCount:0,winCount:0,captureSum:0,clearModalOpen:false,recovering:false});
  },
  goHome(){tapHaptic();wx.navigateBack({delta:1,fail:()=>wx.reLaunch({url:'/pages/index/index'})});}
});
