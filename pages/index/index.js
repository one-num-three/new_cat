const presentation=require('../../utils/presentation');
const api = require('../../utils/v2');
const invitation=require('../../utils/qr-protocol');
const preview = require('../../utils/dev-preview');
const tapHaptic=(type='light')=>{try{if(typeof wx!=='undefined'&&'vibrateShort' in wx)wx.vibrateShort({type});}catch{}};
const FUN_NAMES=['小橘','田鼠','松果','青苔','风铃','溪石','橡果','星露','草帽','露珠','树莓','薄荷','山雀','麦穗','云朵','向日葵'];
Page({
  onResize(e) { this.setData(presentation.resize(e)); },
  data: { navHeight:64, statusHeight:20, viewportWidth:390, viewportHeight:844, safeBottom:0, fontScale:1, nickname:'', editingName:false, code:'', inviteHint:'', loading:false, error:'', resumeKind:'', devAvailable:false, devPreview:false, guideOpen:false, locPermModalOpen:false, themeMode:'day', nightMode:false, consentAccepted:false, consentOpen:false, needWxPrivacy:false, privacyContractName:'《猫鼠行动小程序隐私保护指引》' },
  onLoad(options={}) { this.active=true;this.unloaded=false;const launchCode=invitation.launch(options);this.devPreview=preview.accepts(options.devPreview);this.setData({...presentation.metrics(),code:launchCode,inviteHint:launchCode?'已填邀请码，点下方加入':'',devPreview:this.devPreview,devAvailable:preview.enabled()}); },
  onHide(){this.active=false;this.checkInEpoch=(this.checkInEpoch||0)+1;if(this._locPermResolve){try{this._locPermResolve(null);}catch{}this._locPermResolve=null;}if(this.data.loading||this.data.locPermModalOpen)this.setData({loading:false,locPermModalOpen:false});},
  async onShow() {
    this.active=true;
    this.checkInEpoch=(this.checkInEpoch||0)+1;
    this._navigating=false;
    if(this.data.loading)this.setData({loading:false});
    if(this.devPreview){this.setData({nickname:'',editingName:false,code:'',resumeKind:''});return;}
    const resumeAction=this._pendingResumeAfterPerm;
    this._pendingResumeAfterPerm=null;
    if(resumeAction&&typeof wx!=='undefined'&&typeof wx.getSetting==='function'){
      wx.getSetting({success:r=>{
        if(this.unloaded||!this.active)return;
        if(r?.authSetting?.['scope.userLocation']){
          if(resumeAction==='create')this.create();
          else if(resumeAction==='join')this.join();
        }else{
          this.setData({error:'尚未开启位置权限，开启后可继续创建或加入'});
        }
      }});
    }
    try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day',agreed=wx.getStorageSync('sdvSafetyPrivacyV1')==='1';if(mode!==this.data.themeMode||n!==!!this.data.nightMode||agreed!==!!this.data.consentAccepted)this.setData({themeMode:mode,nightMode:n,consentAccepted:agreed});}}catch{}
    if(typeof wx!=='undefined'&&'getPrivacySetting' in wx){try{wx.getPrivacySetting({success:r=>{if(!this.unloaded&&r)this.setData({needWxPrivacy:!!r.needAuthorization,privacyContractName:r.privacyContractName||'《猫鼠行动小程序隐私保护指引》'});},fail:()=>{}});}catch{}}
    this.setData({ nickname: wx.getStorageSync('nickname') || '', editingName:false });
    const roomId = wx.getStorageSync('v2RoomId');
    if (!roomId) { this.setData({resumeKind:''}); return; }
    const requestId=this.resumeRequestId=(this.resumeRequestId||0)+1;
    this.setData({resumeKind:'checking'});
    try {
      await api.session(); const s=await api.room(roomId);
      if(requestId!==this.resumeRequestId)return;
      this.setData({resumeKind:!s.match?'room':['FINISHED','CANCELLED'].includes(s.match.phase)?'result':'match'});
    } catch(e) {
      if(requestId!==this.resumeRequestId)return;
      if(['ROOM_NOT_FOUND','NOT_MEMBER','HTTP_404','HTTP_410'].includes(e?.code)){
        if(typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}
        this.setData({resumeKind:''});
      }else{
        this.setData({resumeKind:'unavailable'});
      }
    }
  },
  onUnload(){this.active=false;this.unloaded=true;this.resumeRequestId=(this.resumeRequestId||0)+1;},
  dismissResume(){tapHaptic();if(typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}this.setData({resumeKind:''});},
  openGuide(){tapHaptic();this.setData({guideOpen:true});},
  closeGuide(){this.setData({guideOpen:false});},
  openConsent(fromPrivacy){tapHaptic();if(fromPrivacy!==true)this.pendingConsentAction=null;this.setData({guideOpen:false,consentOpen:true,...(fromPrivacy===true?{needWxPrivacy:true}:{})});},
  closeConsent(){this.pendingConsentAction=null;if(this._privacyResolve){try{this._privacyResolve({event:'disagree'});}catch{}this._privacyResolve=null;}this.setData({consentOpen:false});},
  openWxPrivacy(){if(typeof wx!=='undefined'&&'openPrivacyContract' in wx){try{wx.openPrivacyContract({fail:()=>{}});}catch{}}},
  ensureConsent(action){
    if(this.devPreview||(this.data.consentAccepted&&!this.data.needWxPrivacy))return true;
    this.pendingConsentAction=action;
    this.setData({consentOpen:true,error:''});
    return false;
  },
  confirmConsent(){
    tapHaptic();
    const next=this.pendingConsentAction;this.pendingConsentAction=null;
    if(this._privacyResolve){try{this._privacyResolve({buttonId:'agree-btn',event:'agree'});}catch{}this._privacyResolve=null;}
    if(typeof wx!=='undefined'&&'setStorageSync' in wx){try{wx.setStorageSync('sdvSafetyPrivacyV1','1');}catch{}}
    this.setData({consentAccepted:true,needWxPrivacy:false,consentOpen:false,error:''});
    if(next==='create')this.create();
    else if(next==='join')this.join();
    else if(next==='officialCheckIn')this.officialCheckIn();
    else if(next==='scan')this.scanInvite();
    else if(next==='paste')this.readClipboardCode();
  },
  readClipboardCode(){
    if(!this.ensureConsent('paste'))return;
    tapHaptic();
    if(this.devPreview){this.setData({code:'A1B2C3D4E5',inviteHint:'已填入演示房间码',error:''});return;}
    if(typeof wx==='undefined'||!('getClipboardData' in wx)){this.setData({error:'当前环境不支持读取剪贴板'});return;}
    wx.getClipboardData({
      success:r=>{
        if(this.unloaded)return;
        const m=String(r?.data||'').trim().toUpperCase().match(/\b([0-9A-F]{10})\b/);
        if(m)this.setData({code:m[1],inviteHint:'已填入剪贴板房间码',error:''});
        else this.setData({error:'剪贴板中未检测到 10 位房间码'});
      },
      fail:()=>{if(!this.unloaded)this.setData({error:'无法读取剪贴板，请直接输入或扫码'});}
    });
  },
  toggleNightMode(){tapHaptic();const cur=this.data.themeMode||(this.data.nightMode?'night':'day');const next=cur==='day'?'dusk':cur==='dusk'?'night':'day';this.setData({themeMode:next,nightMode:next!=='day'});try{if(typeof wx!=='undefined'&&'setStorageSync' in wx)wx.setStorageSync('sdvTheme',next);}catch{}},
  randomNickname(){tapHaptic();const cur=(this.data.nickname||'').trim();const pool=FUN_NAMES.filter(n=>n!==cur);const next=pool[Math.floor(Math.random()*pool.length)]||FUN_NAMES[0];this.setData({nickname:next,error:''});if(!this.devPreview){try{if(typeof wx!=='undefined'&&'setStorageSync' in wx)wx.setStorageSync('nickname',next);}catch{}}},
  joinOrScan(){if(this.data.code.trim()||this.devPreview)this.join();else this.scanInvite();},
  async officialCheckIn(){
    if(this.devPreview||this.data.loading)return;
    if(!this.ensureConsent('officialCheckIn'))return;
    const code=this.data.code.trim().toUpperCase(),epoch=this.checkInEpoch;
    if(!/^[0-9A-F]{10}$/.test(code)){this.setData({error:'请先在上方填写活动的 10 位房间码，再点裁判报到'});return;}
    this.setData({loading:true,error:''});
    try{
      const nickname=await this.prepare(),viewer=wx.getStorageSync('v2UserId');
      const current=()=>!this.unloaded&&this.checkInEpoch===epoch&&this.data.code.trim().toUpperCase()===code&&wx.getStorageSync('v2UserId')===viewer;
      if(!current())return;
      const result=await api.officialCheckIn(code,nickname);
      if(!current())return;
      if(!result.approved){this.setData({inviteHint:'已申请场外裁判，主持人同意后再次点击「裁判报到」取得配对码'});return;}
      const ticket=await api.organizerPair(code);
      if(current())require('../../utils/organizer-pair').showCode(api,ticket,current);
    }catch(e){if(!this.unloaded&&this.checkInEpoch===epoch)this.setData({error:e.message});}
    finally{if(!this.unloaded&&this.checkInEpoch===epoch)this.setData({loading:false});}
  },
  scanInvite(){if(this.data.loading||this.scanning)return;if(!this.ensureConsent('scan'))return;tapHaptic();if(this.devPreview){this.setData({error:'演示模式不使用相机，请在真实首页扫码'});return;}this.scanning=true;wx.scanCode({scanType:['qrCode'],success:r=>{if(this.unloaded)return;try{this.setData({code:invitation.readInvite(r),inviteHint:'已填邀请码，点下方加入',error:''});}catch(e){this.setData({error:e.message});}},fail:e=>{if(!this.unloaded&&!/cancel/.test(e.errMsg||''))this.setData({error:'扫码未完成，请检查相机权限'});},complete:()=>{this.scanning=false;}});},
  startEditName(){tapHaptic();this.setData({editingName:true});},
  finishEditName(){
    const clean=(this.data.nickname||'').trim();
    this.setData({nickname:clean,editingName:false});
    if(clean&&!this.devPreview&&typeof wx!=='undefined'&&'setStorageSync' in wx){
      try{wx.setStorageSync('nickname',clean);}catch{}
    }
  },
  clearCode(){tapHaptic();this.setData({code:'',inviteHint:'',error:''});},
  nameInput(e) { this.setData({ nickname:e.detail.value, editingName:true }); },
  codeInput(e) { const code=e.detail.value.toUpperCase();this.setData({ code }); },
  confirmLocPermModal(){const resolve=this._locPermResolve;this._locPermResolve=null;this.setData({locPermModalOpen:false});if(resolve)resolve('settings');},
  skipLocPermModal(){const resolve=this._locPermResolve;this._locPermResolve=null;this.setData({locPermModalOpen:false});if(resolve)resolve('skip');},
  closeLocPermModal(){const resolve=this._locPermResolve;this._locPermResolve=null;this.setData({locPermModalOpen:false});if(resolve)resolve('cancel');},
  // Ask only after the user's room action and privacy consent. No GPS read or background scope here.
  async locationPermission(epoch, resumeAction='') {
    if(typeof wx.authorize!=='function')return '';
    const ok=await new Promise(resolve=>wx.authorize({
      scope:'scope.userLocation',success:()=>resolve(true),fail:()=>resolve(false)
    }));
    if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return null;
    if(ok)return '';
    wx.hideKeyboard?.();
    const choice=(typeof this.selectComponent!=='function'&&typeof wx.showModal==='function')
      ? await new Promise(resolve=>wx.showModal({
          title:'尚未开启定位',
          content:'允许位置权限后即可选点与参与；锁屏/切后台时建议开启后台定位或保持亮屏。也可以先进入，稍后在页面顶部开启。',
          confirmText:'去设置',cancelText:'先进入',
          success:r=>resolve(r.confirm?'settings':'skip'),
          fail:()=>resolve('skip')
        }))
      : await new Promise(resolve=>{this._locPermResolve=resolve;this.setData({locPermModalOpen:true});});
    if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return null;
    if(choice==='skip')return '&locDenied=1';
    if(choice!=='settings')return null;
    if(typeof wx.openSetting!=='function'){
      this.setData({error:'请在微信的小程序设置中允许使用位置信息。'});
      return null;
    }
    this._pendingResumeAfterPerm=resumeAction||null;
    const granted=await new Promise(resolve=>wx.openSetting({
      success:r=>resolve(!!r?.authSetting?.['scope.userLocation']),
      fail:()=>{if(this.active)this.setData({error:'请在微信的小程序设置中允许使用位置信息。'});resolve(null);}
    }));
    if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return null;
    this._pendingResumeAfterPerm=null;
    if(granted===true)return '';
    if(granted===false)this.setData({error:'尚未开启位置权限，开启后可继续创建或加入'});
    return null;
  },
  async prepare() { if(this.devPreview)return this.data.nickname.trim() || '演示成员';let nickname=this.data.nickname.trim(); if (!nickname){nickname=FUN_NAMES[Math.floor(Math.random()*FUN_NAMES.length)]||FUN_NAMES[0];this.setData({nickname,editingName:false});} wx.setStorageSync('nickname',nickname); await api.session(); return nickname; },
  async create() {
    if(!this.ensureConsent('create'))return;
    if(this.devPreview){wx.navigateTo({url:'/pages/room/room?devPreview=create'});return;}
    if (this.data.loading || this._navigating) return;
    const epoch=this.checkInEpoch;
    this.setData({loading:true,error:''});
    try {
      const permission=await this.locationPermission(epoch,'create');
      if(permission===null||this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      this._navigating=true;
      let nickname=this.data.nickname.trim();
      if (!nickname){nickname=FUN_NAMES[Math.floor(Math.random()*FUN_NAMES.length)]||FUN_NAMES[0];this.setData({nickname,editingName:false});}
      try{wx.setStorageSync('nickname',nickname);}catch{}
      if(typeof api.session==='function'){try{const p=api.session();if(p&&typeof p.catch==='function')p.catch(()=>{});}catch{}}
      wx.navigateTo({url:'/pages/room/room?mode=create'+permission,complete:()=>{this._navigating=false;}});
    } catch(e) {
      if(this.active&&this.checkInEpoch===epoch)this.setData({error:'无法打开权限设置，请检查微信定位权限后重试'});
    } finally {
      if(this.active&&this.checkInEpoch===epoch)this.setData({loading:false});
    }
  },
  async join() {
    if(!this.ensureConsent('join'))return;
    if(this.devPreview){wx.navigateTo({url:'/pages/room/room?devPreview=ready'});return;}
    if (this.data.loading || this._navigating) return;
    const epoch=this.checkInEpoch;
    this.setData({loading:true,error:''});
    try {
      const code=this.data.code.trim();
      if (!/^[0-9A-F]{10}$/.test(code)) throw Error('请输入10位房间码');
      const permission=await this.locationPermission(epoch,'join');
      if(permission===null||this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      const nickname=await this.prepare();
      if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      const joined=await api.join(code,nickname);
      if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      const id=joined?.roomId||code;wx.setStorageSync('v2RoomId',id);
      const target=joined?.status?'/pages/map/map?roomId=':'/pages/room/room?roomId=';
      this._navigating=true;
      wx.navigateTo({url:target+encodeURIComponent(id)+permission,complete:()=>{this._navigating=false;}});
    }
    catch(e) { if(!this.unloaded&&this.checkInEpoch===epoch){this.setData({error:e.message || '加入失败'});api.reportFailure?.('加入房间',e);} }
    finally { if(!this.unloaded&&this.checkInEpoch===epoch)this.setData({loading:false}); }
  },
  restore() {
    if(this.devPreview||this._navigating)return;
    const id=wx.getStorageSync('v2RoomId'); if(!id || this.data.resumeKind==='checking')return;
    tapHaptic();
    if(this.data.resumeKind==='unavailable'){this.onShow();return;}
    this._navigating=true;
    wx.navigateTo({url:(this.data.resumeKind==='room'?'/pages/room/room?roomId=':'/pages/map/map?roomId=')+encodeURIComponent(id),complete:()=>{this._navigating=false;}});
  },
  openDev(){if(preview.enabled())wx.navigateTo({url:'/pages/dev/dev'});},
  openHistory(){tapHaptic();wx.navigateTo({url:'/room-tools/pages/history/history'});},
  openVenue(){tapHaptic();wx.navigateTo({url:'/pages/venue/venue'});},
  backToDev(){if(this.devPreview)wx.reLaunch({url:'/pages/dev/dev'});}
});
