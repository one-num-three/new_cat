'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const tap=(dataset={})=>({currentTarget:{dataset}});
const code='A1B2C3D4E5';
function load(file,opts={}){
 const loc=path.join(root,file+'.js');
 const jobs=[],store={v2UserId:'me',nickname:'原昵称',...opts.store},urls=[];
 const wx={getStorageSync:k=>store[k],setStorageSync:(k,v)=>{store[k]=v;},nextTick:f=>f(),
   navigateTo(o){urls.push(o.url);o.complete?.();},showToast(){},getAccountInfoSync:()=>({miniProgram:{envVersion:'release'}}),...opts.wx};
 const api={session:async()=>{},join:async(c,n)=>{jobs.push([c,n]);return {roomId:'r'};},...opts.api};
 let p;
 const read=n=>n.endsWith('/v2')?api:n.endsWith('/location-v2')?{stop(){},syncMatch(){}}:require(path.resolve(path.dirname(loc),n));
 vm.runInNewContext(fs.readFileSync(loc,'utf8'),{Page:x=>p=x,wx,require:read,console,Date,Math,Error,Promise,setTimeout,clearTimeout,setInterval,clearInterval,getCurrentPages:()=>opts.stack||[]},{filename:loc});
 p.setData=(patch,callback)=>{
  for(const [key,value] of Object.entries(patch)){
   const [group,sub]=key.split('.');
   if(sub)p.data[group][sub]=value;else p.data[group]=value;
  }
  assert.ok(!(p.data.consentOpen&&p.data.locPermModalOpen),'two permission screens');
  callback?.call(p);
 };
 p.selectComponent=()=>null;
 return {p,jobs,store,wx,urls,api};
}
const map='pages/map/map';
test('pending verification uses the primary button without launching another camera or creating another command',async()=>{
 const {p}=load(map,{wx:{scanCode:()=>assert.fail('camera reopened')}});
 const request={roomId:'r',matchId:'m',commandId:'original'};
 let retries=0;
 p.pendingCapture=request;p.setData({canScan:true,captureRetry:true,loading:false,offline:false});
 p.submitCapture=()=>{assert.equal(p.pendingCapture,request);retries++;};
 p.scan();assert.equal(retries,1);
 const xml=fs.readFileSync(path.join(root,map+'.wxml'),'utf8');
 assert.match(xml,/captureRetry\?'重试核验'/);
 assert.doesNotMatch(xml,/captureRetryBar/);
});
test('a pause while collecting a scan fix prevents a delayed capture command',async()=>{
 let unlock;
 const capture=require('../../utils/capture-flow').create({capture:()=>assert.fail('late capture')},
   {once:()=>new Promise(resolve=>{unlock=resolve;})},{getStorageSync:()=> 'me'});
 const p={...capture,active:true,pendingCapture:{roomId:'r',matchId:'m',viewerId:'me'},
   data:{canScan:true,roomId:'r',match:{id:'m'}},setData(v){Object.assign(this.data,v);}};
 const job=p.submitCapture();
 p.emergencyRequest='m';unlock();await job;
 assert.equal(p.data.captureRetry,true);assert.equal(p.data.checkingCode,false);
});
test('the legacy standalone code closes to an existing same-room map, otherwise replaces itself with the correct map',async()=>{
 for(const same of [true,false]){
  const calls=[];
  const {p}=load('pages/qrcode/qrcode',{stack:[{route:'pages/map/map',data:{roomId:same?'r':'other'}},{}],
    wx:{redirectTo:o=>calls.push(o.url),navigateBack:o=>calls.push(o.delta)},
    api:{room:async()=>({roomId:'r',viewerId:'me',match:{id:'m',phase:'FINISHED',myStatus:'captured'}})}});
  p.active=true;p.data.roomId='r';p.lifecycle=1;p.data.image='old-token';
  await p.checkStatus();await p.checkStatus();
  assert.deepEqual(calls,[same?1:'/pages/map/map?roomId=r']);assert.equal(p.data.image,'');
  assert.equal(p.data.captureMoments.length,0);
 }
});
test('share link keeps the same room code and old independent routes remain reachable',()=>{
 const {p}=load('pages/room/room');p.data.code=code;
 assert.equal(p.onShareAppMessage().path,'/pages/index/index?roomCode='+code);
 const app=JSON.parse(fs.readFileSync(path.join(root,'app.json'),'utf8'));
 const all=[...app.pages,...app.subPackages.flatMap(pkg=>pkg.pages.map(page=>pkg.root+'/'+page))];
 for(const key of ['pages/calibrate/calibrate','pages/qrcode/qrcode','room-tools/pages/invite/invite']){
  assert.equal(all.filter(n=>n===key).length,1);
  for(const suffix of ['.js','.json','.wxss','.wxml'])assert.ok(fs.existsSync(path.join(root,key+suffix)));
 }
});
test('emergency pause goes to server immediately during a busy scan, no premature win or duplicate requests',async()=>{
 const calls=[];let finish;
 const {p,api}=load(map,{api:{pause:(id,why)=>{calls.push([id,why]);return new Promise(ok=>finish=ok);}}});
 p.active=true;p.poll=async()=>{};
 p.setData({match:{id:'m',phase:'CHASING',myStatus:'active'},roomId:'test',drawer:true,offline:false,
   loading:true,checkingCode:true,captureMoments:[{key:'prev'}]});
 p.promptEmergency();
 assert.equal(p.data.captureMoments.length,0);
 const first=p.onConfirmModal();
 assert.deepEqual(calls,[['test','emergency']]);
 assert.equal(p.data.drawer,false);
 assert.equal(p.data.match.phase,'CHASING');
 await p.emergency();assert.equal(calls.length,1);
 finish();await first;
 p.setData({loading:false,owner:false,canManage:false});
 p.promptFinishNow();assert.equal(p.data.confirmModal.visible,false);
 await p.leave();assert.equal(p.data.confirmModal.action,'leave');assert.match(p.data.confirmModal.content,/不可撤销/);
 p.closeConfirmModal();
 p.setData({owner:true,canManage:true});p.promptFinishNow();assert.match(p.data.confirmModal.content,/计胜负/);
 let submits=0;
 api.finishNow=api.cancel=async()=>{submits++;};
 p.data.match.id='new';
 await p.onConfirmModal();assert.equal(p.data.error||'','');
 p.data.match.phase='PAUSED';await p.cancel();
 assert.match(p.data.confirmModal.content,/不可恢复.*不计胜负/);
 p.data.owner=false;await p.onConfirmModal();
 assert.equal(p.data.error||'','');assert.equal(submits,0);
});
test('successful rule writes notify parent once, retain draft on failure and retry navigation without a second write',async()=>{
 let fail=true,backs=0;const events=[],writes=[];
 const {p}=load('room-tools/pages/settings/settings',{stack:[{},{}],wx:{navigateBack:o=>{if(++backs===1)o.fail();}},
  api:{room:async()=>({owner:true,version:4,rules:{},settings:{mouseTeamVision:false}}),settings:async(_,input)=>{
   writes.push({...input});if(fail)throw Error('断网');return {version:5,rules:{chasingMs:600000}};
  }}});
 p.getOpenerEventChannel=()=>({emit:(name,d)=>events.push([name,d.version])});
 p.onLoad({roomId:'r'});p.active=true;await p.load();
 p.setData({dirty:true,chaseMinutes:10});
 await p.save();assert.equal(backs,0);assert.equal(p.data.dirty,true);assert.equal(p.data.chaseMinutes,10);
 fail=false;await Promise.all([p.save(),p.save()]);assert.deepEqual(writes[0],writes[1]);
 assert.equal(p.data.dirty,false);assert.match(p.data.error,/返回/);
 await p.save();assert.equal(backs,2);assert.equal(writes.length,2);assert.deepEqual(events,[['settingsSaved',5]]);
});
test('room return restores both scroll positions, highlights only confirmed cards and rejects another room',()=>{
 let nav;
 const {p}=load('pages/room/room',{wx:{navigateTo:o=>{nav=o;}}});
 p.active=true;p.applyRoom=patch=>p.setData(patch);p.refresh=()=>{};
 p.setData({roomId:'r',mapId:'native-gcj02-v1',owner:true,matchVersion:2,roster:[{ready:true}]});
 p.rememberRoomScroll({detail:{scrollTop:112}});p.rememberRosterScroll({detail:{scrollTop:52}});
 p.openSettings();nav.events.settingsSaved({version:1});assert.ok(!p.editorReturn);
 nav.events.settingsSaved({version:3,rules:{total:8}});p.restoreEditorPosition();
 assert.equal(p.data.roomScrollTop,112);assert.equal(p.data.rosterScrollTop,52);
 assert.equal(p.data.updatedCard,'settings');p.clearEditorHighlight({detail:{animationName:'ruleUpdated'}});
 assert.equal(p.data.updatedCard,'');
 p.openVenueEditor();nav.events.venueSaved({venue:{mapId:p.data.mapId}});p.restoreEditorPosition();
 assert.equal(p.data.updatedCard,'venue');assert.equal(p.data.roster[0].ready,false);
 p.openSettings();p.data.roomId='other';nav.events.settingsSaved({version:9});assert.ok(!p.editorReturn);
});
test('replay navigates to the lobby and allows retry on navigation error without submitting start',()=>{
 let times=0;
 const {p}=load(map,{wx:{redirectTo:o=>{assert.equal(o.url,'/pages/room/room?roomId=a%26b');if(++times===1)o.fail();}}});
 p.setData({canReplay:true,roomId:'a&b'});p.replay();assert.match(p.data.replayError,/重试/);p.replay();p.replay();
 assert.equal(times,2);
});
test('closing map code restores a manually chosen viewport on native, art and model; never crosses match',()=>{
 for(const mode of ['native','art','model']){
  const {p}=load(map);p.devPreview=true;p.active=true;
  const old={latitude:31.8,longitude:118.83,mapScale:17.2};
  p.setData({canShowCode:true,match:{id:'m'},offline:false,artMode:mode==='art',modelMode:mode==='model',mapScale:16});
  p.nativeViewport={...old};
  let restored=0;
  p.selectComponent=()=>({getView:()=>old,restoreView:v=>{assert.deepEqual(v,old);restored++;}});
  p.showCode();assert.equal(p.data.codeOpen,true);
  p.nativeViewport={latitude:99,longitude:70,mapScale:12};p.closeCode();
  assert.equal(p.data.codeOpen,false);
  if(mode==='native')for(const k of Object.keys(old))assert.equal(p.data[k],old[k]);else assert.equal(restored,1);
  p.showCode();p.data.match.id='another';p.nativeViewport={mapScale:11};p.closeCode();
  assert.equal(p.nativeViewport.mapScale,11);assert.equal(restored,mode==='native'?0:1);
 }
});
const home='pages/index/index';
test('share, clipboard and scanner only prefill; explicit confirmation joins once, failure restores edit focus',async()=>{
 for(const source of ['scan','paste','share']){
  const {p,wx,jobs,urls,api}=load(home,{store:{sdvSafetyPrivacyV1:'1'}});
  p.onLoad(source==='share'?{roomCode:code}:{});await p.onShow();
  if(source==='paste'){
   wx.getClipboardData=o=>o.success({data:'房间 '+code.toLowerCase()});p.readClipboardCode();
  }
  if(source==='scan'){
   wx.scanCode=o=>{o.success({result:JSON.stringify(require('../../utils/qr-protocol').invite(code))});o.complete();};p.scanInvite();
  }
  assert.equal(p.data.code,code);assert.equal(p.data.codePulse,true);assert.equal(p.data.joinLabel,'加入 · D4E5');
  assert.equal(jobs.length,0);assert.equal(urls.length,0);
  const join=api.join;
  api.join=async()=>{throw Error('房间不存在');};await p.join();
  assert.equal(p.data.codeFocus,true);assert.equal(p.data.code,code);assert.equal(p.data.loading,false);
  p.codeInput({detail:{value:'ABCDEF1234'}});assert.equal(p.data.error,'');assert.equal(p.data.joinLabel,'加入 · 1234');
  api.join=join;await Promise.all([p.join(),p.join(),p.join()]);
  assert.deepEqual(jobs,[['ABCDEF1234','原昵称']]);assert.deepEqual(urls,['/pages/room/room?roomId=r']);
 }
});
test('consent > denied > defer or cancel, with no premature ready or stacked permissions',async()=>{
 for(const action of ['create','join']){
  for(const skip of [true,false]){
   const {p,wx,jobs,urls,api}=load(home);
   api.ready=()=>assert.fail('entry must never mark anyone ready');
   let requests=0;
   wx.authorize=o=>{requests++;assert.equal(p.data.consentOpen,false);o.fail();};
   p.onLoad({roomCode:code});await p.onShow();
   await p[action]();assert.equal(requests,0);assert.equal(p.data.consentOpen,true);
   p.confirmConsent();p.confirmConsent();await tick();
   assert.equal(requests,1);assert.equal(p.data.locPermModalOpen,true);
   assert.equal(p.data.locSkipText,action==='create'?'先设置活动':'先看房间，稍后定位');
   assert.match(p.data.locHelp,/准备/);
   if(skip)p.skipLocPermModal();else p.closeLocPermModal();
   await tick();
   assert.equal(p.data.loading,false);
   assert.equal(jobs.length,skip&&action==='join'?1:0);
   assert.equal(urls.length,skip?1:0);
   if(skip)assert.match(urls[0],/&locDenied=1$/);
  }
 }
});
test('returning from settings in either callback order preserves form and resumes once only on grant',async()=>{
 for(const beforeShow of [true,false])for(const grant of [true,false]){
  const {p,wx,jobs,urls}=load(home,{store:{sdvSafetyPrivacyV1:'1'}});
  let setting;
  wx.authorize=o=>o.fail();
  wx.openSetting=o=>{assert.equal(p.data.locPermModalOpen,false);setting=o;p.onHide();};
  const reply={authSetting:{'scope.userLocation':grant}};
  wx.getSetting=o=>o.success(reply);
  p.onLoad({roomCode:code});await p.onShow();p.nameInput({detail:{value:'未保存昵称'}});
  const joining=p.join();await tick();p.confirmLocPermModal();await tick();
  if(beforeShow)setting.success(reply);
  await p.onShow();setting.success(reply);await joining;
  assert.equal(p.data.nickname,'未保存昵称');assert.equal(p.data.code,code);
  assert.equal(jobs.length,grant?1:0);assert.equal(urls.length,grant?1:0);
  if(!grant)assert.match(p.data.error,/未开启/);
 }
});
test('only explicit track metadata grants access; no invented reason for an unknown track',()=>{
 const {trackAccess}=require('../../utils/presentation');
 const now=Date.now(),a={endedAt:now,myRole:'cat',owner:true,trackVersion:'tracks-v1'};
 for(const [record,self,all] of [[a,true,true],[{...a,owner:false},true,false],[{...a,myRole:'referee'},false,true],
   [{...a,canExportSelf:false,canExportAll:false},false,false],[{...a,endedAt:now-7*86400000},true,true]]){
  const r=trackAccess(record,now);assert.equal(r.canTrackSelf,self);assert.equal(r.canTrackAll,all);
 }
 for(const [change,reason] of [[{endedAt:now-7*86400000-1},/过期/],[{trackVersion:null},/未记录/],[{trackVersion:undefined},/暂不可用/],[{trackVersion:'new-format'},/暂不可用/]]){
  const r=trackAccess({...a,...change},now);assert.equal(r.trackValid,false);assert.match(r.trackNotice,reason);
 }
});
test('history ignores forged scope and stale identities; participant-host may explicitly choose either',()=>{
 const row={viewerId:'me',myRole:'mouse',owner:true,endedAt:Date.now()-2000,trackVersion:'tracks-v1'};
 const records=[{...row,matchId:'host'},{...row,matchId:'new-owner',canExportAll:false},{...row,myRole:'referee',matchId:'ref',canExportSelf:false}];
 const {p,urls,store}=load('room-tools/pages/history/history',{store:{v2MatchHistory:records}});
 p.onLoad();p.onShow();
 for(const id of ['host','new-owner','ref'])for(const scope of ['all','self'])p.openTracks(tap({id,scope}));
 assert.deepEqual(urls.map(u=>u.split('?')[1]),['matchId=host&scope=all','matchId=host&scope=self','matchId=new-owner&scope=self','matchId=ref&scope=all']);
 store.v2UserId='other';p.openTracks(tap({id:'host',scope:'all'}));assert.equal(urls.length,4);
});
test('no-point and malformed all-player results never enable export; share cancellation preserves the same map and file',async()=>{
 const point={lat:32,lng:118,accuracy:5,sampledAt:1000,recordedAt:1000,phase:'CHASING',segment:0};
 const data={schema:'tracks-v1',matchId:'m',scope:'all',coordinateSystem:'gcj02',canExportAll:true,players:[{id:'me',role:'mouse',nickname:'小鼠',points:[]}]};
 let share,reads=0;
 const {p,store}=load('room-tools/pages/tracks/tracks',{api:{tracks:async()=>{reads++;return structuredClone(data);}},
  wx:{shareFileMessage:o=>{share=o;},getFileSystemManager:()=>({writeFileSync(){},unlinkSync(){}}),env:{USER_DATA_PATH:'/tmp'}}});
 p.onLoad({matchId:'m',scope:'all'});p.onShow();await tick();
 assert.match(p.data.notice,/无可用轨迹点/);p.openExportSheet();assert.equal(p.data.exportSheetOpen,false);
 data.canExportAll=false;await p.load();assert.equal(p.raw,null);assert.equal(p.data.loaded,false);
 data.canExportAll=true;data.players[0].points=[point,{...point,sampledAt:3000,recordedAt:3000,lat:32.00002}];
 await p.load();assert.equal(p.data.loaded,true);
 await p.exportFile(tap({format:'csv'}));const oldPath=p.exportPath,lines=p.data.polylines,oldReads=reads;
 const job=p.sendFile();p.onHide();share.fail({errMsg:'cancel'});await job;p.onShow();
 assert.equal(reads,oldReads);assert.equal(p.exportPath,oldPath);assert.equal(p.data.polylines,lines);assert.match(p.data.error,/取消/);
 store.v2UserId='other';p.onHide();assert.equal(p.raw,null);assert.equal(p.data.players.length,0);p.onUnload();
});
