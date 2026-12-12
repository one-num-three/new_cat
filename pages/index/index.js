const presentation=require('../../utils/presentation');
const api = require('../../utils/v2');
const invitation=require('../../utils/qr-protocol');
const preview = require('../../utils/dev-preview');
const tapHaptic=(type='light')=>{try{if(typeof wx!=='undefined'&&'vibrateShort' in wx)wx.vibrateShort({type});}catch{}};
const afterRender=fn=>typeof wx.nextTick==='function'?wx.nextTick(fn):fn();
const validCode=code=>/^[0-9A-F]{10}$/.test(code);
const FUN_NAMES=['小橘','田鼠','松果','青苔','风铃','溪石','橡果','星露','草帽','露珠','树莓','薄荷','山雀','麦穗','云朵','向日葵'];
Page({
  onResize(e) { this.setData(presentation.resize(e)); },
  data: { navHeight:64, statusHeight:20, viewportWidth:390, viewportHeight:844, safeBottom:0, fontScale:1, nickname:'', editingName:false, code:'', joinLabel:'扫码加入', codeFocus:false, codePulse:false, inviteHint:'', loading:false, error:'', resumeKind:'', devAvailable:false, devPreview:false, locPermModalOpen:false, themeMode:'day', nightMode:false, consentAccepted:false, consentOpen:false, needWxPrivacy:false, privacyContractName:'《猫鼠行迹小程序隐私保护指引》' },
  onLoad(options={}) {
    this.active=true;this.unloaded=false;this.devPreview=preview.accepts(options.devPreview);
    this.setData({...presentation.metrics(),devPreview:this.devPreview,devAvailable:preview.enabled()});
    const code=invitation.launch(options);
    if(code)this.fillCode(code);
    else if(options.roomCode)this.codeError('分享的房间码无效，请重新输入');
  },
  onHide(){
    this.active=false;
    if(this.settingsRequest)return;
    this.checkInEpoch=(this.checkInEpoch||0)+1;
    this._locPermResolve?.(null);this._locPermResolve=null;
    if(this.data.loading||this.data.locPermModalOpen)this.setData({loading:false,locPermModalOpen:false});
  },
  async onShow() {
    this.active=true;
    // openSetting and onShow can arrive in either order. Both complete the
    // original operation, without dispatching a second join or reloading inputs.
    const pending=this.settingsRequest;
    if(pending){
      if(pending.result!==undefined)pending.finish(pending.result);
      else if(typeof wx.getSetting==='function')wx.getSetting({success:pending.read,fail:()=>pending.finish(null)});
      return;
    }
    this.checkInEpoch=(this.checkInEpoch||0)+1;
    this._navigating=false;
    if(this.data.loading)this.setData({loading:false});
    if(this.devPreview){this.setData({resumeKind:''});return;}
    try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day',agreed=wx.getStorageSync('sdvSafetyPrivacyV1')==='1';if(mode!==this.data.themeMode||n!==!!this.data.nightMode||agreed!==!!this.data.consentAccepted)this.setData({themeMode:mode,nightMode:n,consentAccepted:agreed});}}catch{}
    const privacyRun=this.privacyRun=(this.privacyRun||0)+1;
    if(typeof wx!=='undefined'&&'getPrivacySetting' in wx){try{wx.getPrivacySetting({success:r=>{if(!this.unloaded&&this.privacyRun===privacyRun&&r)this.setData({needWxPrivacy:!!r.needAuthorization,privacyContractName:r.privacyContractName||'《猫鼠行迹小程序隐私保护指引》'});},fail:()=>{}});}catch{}}
    if(!this.loadedNickname){this.loadedNickname=true;this.setData({nickname:this.data.nickname||wx.getStorageSync('nickname')||'',editingName:false});}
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
  onUnload(){this.active=false;this.unloaded=true;this.settingsRequest?.finish(null);this._locPermResolve?.(null);this.resumeRequestId=(this.resumeRequestId||0)+1;},
  dismissResume(){tapHaptic();if(typeof wx!=='undefined'&&'removeStorageSync' in wx){try{wx.removeStorageSync('v2RoomId');}catch{}}this.setData({resumeKind:''});},
  openGuide() {
    tapHaptic();
    this.setData({guideOpen:true});
  },
  closeGuide(){this.setData({guideOpen:false});},
  openConsent(fromPrivacy){
    tapHaptic();
    if(fromPrivacy!==true)this.pendingConsentAction=null;
    if(this._locPermResolve)this.resolveLocation('cancel');
    this.setData({consentOpen:true,...(fromPrivacy===true?{needWxPrivacy:true}:{})});
  },
  closeConsent(){
    this.pendingConsentAction=null;
    const resolve=this._privacyResolve;
    this._privacyResolve=null;
    if(resolve)this.checkInEpoch=(this.checkInEpoch||0)+1;
    this.setData({consentOpen:false,loading:false});
    if(resolve)afterRender(()=>resolve({event:'disagree'}));
  },
  ensureConsent(action){
    if(this._resumingConsent||this.data.loading||this._navigating||this.scanning||this.pasting||this.settingsRequest)return false;
    if(this.devPreview||(this.data.consentAccepted&&!this.data.needWxPrivacy))return true;
    if(this.data.consentOpen)return false;
    this.pendingConsentAction=action;
    this.setData({consentOpen:true,error:''});
    return false;
  },
  confirmConsent(){
    tapHaptic();
    if(!this.data.consentOpen||this._resumingConsent)return;
    const next=this.pendingConsentAction,resolve=this._privacyResolve;
    this.pendingConsentAction=null;this._privacyResolve=null;
    this.privacyRun=(this.privacyRun||0)+1;this._resumingConsent=true;
    if(typeof wx!=='undefined'&&'setStorageSync' in wx){try{wx.setStorageSync('sdvSafetyPrivacyV1','1');}catch{}}
    this.setData({consentAccepted:true,needWxPrivacy:false,consentOpen:false,error:''});
    afterRender(()=>{
      this._resumingConsent=false;
      if(this.unloaded||!this.active){resolve?.({event:'disagree'});return;}
      resolve?.({buttonId:'agree-btn',event:'agree'});
      if(next==='create')this.create();
      else if(next==='join')this.join();
      else if(next==='officialCheckIn')this.officialCheckIn();
      else if(next==='scan')this.scanInvite();
      else if(next==='paste')this.readClipboardCode();
    });
  },
  fillCode(code){
    this.setData({code,joinLabel:'加入 · '+code.slice(-4),codeFocus:false,codePulse:false,inviteHint:'请核对房间码，点击下方按钮确认加入',error:''});
    afterRender(()=>{if(!this.unloaded&&this.data.code===code)this.setData({codePulse:true});});
  },
  codeError(message){
    this.setData({error:message,inviteHint:'',codePulse:false,codeFocus:false,editingName:false});
    afterRender(()=>{if(!this.unloaded)this.setData({codeFocus:true});});
  },
  codeBlur(){this.setData({codeFocus:false});},
  readClipboardCode(){
    if(!this.ensureConsent('paste'))return;
    tapHaptic();
    if(this.devPreview){this.fillCode('A1B2C3D4E5');return;}
    if(typeof wx==='undefined'||!('getClipboardData' in wx)){this.setData({error:'当前环境不支持读取剪贴板'});return;}
    this.pasting=true;
    wx.getClipboardData({
      success:r=>{
        this.pasting=false;
        if(this.unloaded)return;
        const m=String(r?.data||'').trim().toUpperCase().match(/\b([0-9A-F]{10})\b/);
        if(m)this.fillCode(m[1]);
        else this.codeError('剪贴板中未检测到 10 位房间码');
      },
      fail:()=>{this.pasting=false;if(!this.unloaded)this.codeError('无法读取剪贴板，请直接输入或扫码');}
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
      if(!current())return;
      if(ticket?.role!=='referee'||!/^[0-9A-F]{12}$/.test(ticket.code))throw new Error('未取得本场裁判配对码，请重新报到');
      wx.showModal({
        title:'场外裁判配对码',
        content:ticket.code.match(/.{4}/g).join(' ')+'\n仅限本场，2 分钟内可用一次。',
        confirmText:'复制码',
        cancelText:'关闭',
        success:r=>{if(r.confirm&&current())wx.setClipboardData({data:ticket.code});}
      });
    }catch(e){if(!this.unloaded&&this.checkInEpoch===epoch)this.setData({error:e.message});}
    finally{if(!this.unloaded&&this.checkInEpoch===epoch)this.setData({loading:false});}
  },
  scanInvite(){if(this.data.loading||this.scanning)return;if(!this.ensureConsent('scan'))return;tapHaptic();if(this.devPreview){this.setData({error:'演示模式不使用相机，请在真实首页扫码'});return;}this.scanning=true;wx.scanCode({scanType:['qrCode'],success:r=>{if(this.unloaded)return;try{this.fillCode(invitation.readInvite(r));}catch(e){this.codeError(e.message);}},fail:e=>{if(!this.unloaded&&!/cancel/.test(e.errMsg||''))this.codeError('扫码未完成，请检查相机权限');},complete:()=>{this.scanning=false;}});},
  startEditName(){tapHaptic();this.setData({editingName:true});},
  finishEditName(){
    const clean=(this.data.nickname||'').trim();
    this.setData({nickname:clean,editingName:false});
    if(clean&&!this.devPreview&&typeof wx!=='undefined'&&'setStorageSync' in wx){
      try{wx.setStorageSync('nickname',clean);}catch{}
    }
  },
  clearCode(){if(this.data.loading)return;tapHaptic();this.setData({code:'',joinLabel:'扫码加入',codePulse:false,codeFocus:true,inviteHint:'',error:''});},
  nameInput(e) { this.setData({ nickname:e.detail.value, editingName:true }); },
  codeInput(e) {
    const code=e.detail.value.toUpperCase();
    this.setData({code,joinLabel:validCode(code)?'加入 · '+code.slice(-4):code?'加入房间':'扫码加入',inviteHint:'',error:'',codePulse:false});
    return code;
  },
  resolveLocation(choice){
    const resolve=this._locPermResolve;
    if(!resolve)return;
    this._locPermResolve=null;
    this.setData({locPermModalOpen:false});
    afterRender(()=>resolve(choice));
  },
  confirmLocPermModal(){this.resolveLocation('settings');},
  skipLocPermModal(){this.resolveLocation('skip');},
  closeLocPermModal(){this.resolveLocation('cancel');},
  // Ask only after the user's room action and privacy consent. No GPS read or background scope here.
  async locationPermission(epoch, resumeAction='') {
    if(typeof wx.authorize!=='function')return '';
    const ok=await new Promise(resolve=>wx.authorize({
      scope:'scope.userLocation',success:()=>resolve(true),fail:()=>resolve(false)
    }));
    if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return null;
    if(ok)return '';
    if(this.data.consentOpen||this.data.needWxPrivacy)return null;
    wx.hideKeyboard?.();
    const creating=resumeAction==='create';
    const locSkipText=creating?'先设置活动':'先看房间，稍后定位';
    const locHelp=creating?'可先设置活动和场地。参赛前仍需开启定位并完成定位准备。':'可先查看房间。参赛前仍需开启定位并完成定位准备。';
    const choice=(typeof this.selectComponent!=='function'&&typeof wx.showModal==='function')
      ? await new Promise(resolve=>wx.showModal({
          title:'尚未开启定位',
          content:locHelp+' 可选择「'+locSkipText+'」。',
          confirmText:'去设置',cancelText:creating?'先设置':'先查看',
          success:r=>resolve(r.confirm?'settings':'skip'),
          fail:()=>resolve('cancel')
        }))
      : await new Promise(resolve=>{this._locPermResolve=resolve;this.setData({locPermModalOpen:true,locSkipText,locHelp});});
    if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return null;
    if(choice==='skip')return '&locDenied=1';
    if(choice!=='settings')return null;
    if(typeof wx.openSetting!=='function'){
      this.setData({error:'请在微信的小程序设置中允许使用位置信息。'});
      return null;
    }
    const granted=await new Promise(resolve=>{
      const pending=this.settingsRequest={};
      pending.finish=value=>{
        if(this.settingsRequest!==pending)return;
        if(!this.active&&!this.unloaded){pending.result=value;return;}
        this.settingsRequest=null;resolve(value);
      };
      pending.read=r=>pending.finish(!!r?.authSetting?.['scope.userLocation']);
      try{wx.openSetting({success:pending.read,fail:()=>pending.finish(null)});}
      catch{pending.finish(null);}
    });
    if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return null;
    if(granted)return '';
    this.setData({error:granted===null?'无法打开定位设置，请稍后重试':'定位仍未开启。再次点击后可选择「'+locSkipText+'」。'});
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
      if(!validCode(code))throw Error('请输入 10 位房间码，仅限数字和 A–F');
      const permission=await this.locationPermission(epoch,'join');
      if(permission===null||this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      const nickname=await this.prepare();
      if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      const joined=await api.join(code,nickname);
      if(this.unloaded||!this.active||this.checkInEpoch!==epoch)return;
      const id=joined?.roomId||code;wx.setStorageSync('v2RoomId',id);
      const target=joined?.status?'/pages/map/map?roomId=':'/pages/room/room?roomId=';
      this._navigating=true;
      wx.navigateTo({url:target+encodeURIComponent(id)+permission,fail:()=>{if(this.active)this.codeError('打开房间失败，可从首页继续进入');},complete:()=>{this._navigating=false;}});
    }
    catch(e) { if(!this.unloaded&&this.checkInEpoch===epoch){const message=e.message||'加入失败';
      this.codeError(message);
      api.reportFailure?.('加入房间',e,()=>{if(this.active&&this.checkInEpoch===epoch&&this.data.error===message)this.codeError(message);});} }
    finally { if(!this.unloaded&&this.checkInEpoch===epoch)this.setData({loading:false}); }
  },
  restore() {
    if(this.devPreview||this._navigating||this.data.loading)return;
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
