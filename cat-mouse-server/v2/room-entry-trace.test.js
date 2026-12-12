const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=f=>fs.readFileSync(path.join(__dirname,'../..',f),'utf8');

function home(authorize,opts={}) {
  const calls=[],wx={authorize:q=>{calls.push(q.scope);authorize(q);},
    showModal:q=>q.success({confirm:false}),setStorageSync:()=>{},
    navigateTo:q=>{calls.push(q.url);q.complete?.();}};
  const api={session:async()=>{},join:async()=>{calls.push('join');return {roomId:'id'};}};
  let page;
  vm.runInNewContext(source('pages/index/index.js'),{Page:p=>page=p,wx,require:key=>key.endsWith('/v2')?api:{}});
  page.setData=patch=>Object.assign(page.data,patch);
  page.setData({consentAccepted:true,code:'123456789A',nickname:'演示',...opts});
  page.active=true;page.checkInEpoch=1;
  return {page,calls,wx,api};
}
test('referee check-in displays and copies only an approved room-scoped code',async()=>{
  const {page,wx,api}=home();
  const code='1234ABCD5678', copied=[];
  let modal, approved=false, role='referee', requests=0;
  wx.getStorageSync=()=>'viewer';
  wx.showModal=options=>{modal=options;};
  wx.setClipboardData=options=>copied.push(options.data);
  api.officialCheckIn=async()=>({approved});
  api.organizerPair=async()=>{requests++;return {role,code};};
  await page.officialCheckIn();
  assert.equal(requests,0);
  assert.equal(modal,undefined);
  approved=true;
  for (role of ['host','operator']) {
    await page.officialCheckIn();
    assert.equal(modal,undefined);
  }
  role='referee';
  await page.officialCheckIn();
  assert.match(modal.content,/1234 ABCD 5678/);
  assert.doesNotMatch(modal.content,/https?:|organizer|工作台|中控台/);
  modal.success({confirm:true});
  page.onHide();
  modal.success({confirm:true});
  assert.deepEqual(copied,[code]);
  for(const name of ['room','map']){
    assert.doesNotMatch(source(`pages/${name}/${name}.wxml`),/pairDesk|工作台配对码|\/organizer\//);
  }
});
test('consent and valid room code precede the foreground authorization; no tracking on entry',async()=>{
  const {page,calls}=home(q=>q.success(),{consentAccepted:false});
  await page.create();assert.equal(calls.length,0);assert.equal(page.data.consentOpen,true);
  page.setData({consentAccepted:true,code:'?'});
  await page.join();assert.equal(calls.length,0);
  await page.create();assert.deepEqual(calls,['scope.userLocation','/pages/room/room?mode=create']);
  calls.length=0;page.setData({code:'123456789A'});
  await page.join();assert.deepEqual(calls,['scope.userLocation','join','/pages/room/room?roomId=id']);
});
test('denial allows deferred recovery; navigation or repeat taps cannot cause late joins',async()=>{
  const declined=home(q=>q.fail());await declined.page.join();
  assert.match(declined.calls[2],/&locDenied=1$/);
  let finish;
  const {page,calls}=home(q=>finish=q.success);
  const job=page.join();await page.join();page.onHide();finish();await job;
  assert.deepEqual(calls,['scope.userLocation']);
});
test('location settings stay outside the scrolling body of both room and editor',()=>{
  for(const [base,body] of [['pages/room/room','class="createContent"'],['field-editor/pages/edit/edit','class="fieldMap']]){
    const xml=source(base+'.wxml');
    const at=xml.indexOf('class="locationAccess"');
    assert.ok(at>0&&at<xml.indexOf(base.startsWith('field')?'<map id=':body));
    assert.match(source(base+'.wxss'),/\.locationAccess \.sdvBtn\{[^}]*min-height:44px/);
  }
});
test('mixed visibility releases cannot start or touch recovery state',async()=>{
  const v=require('./visibility'),saved=v.retainSight;
  try {v.retainSight=undefined;await assert.rejects(require('./server').createServer({}),/VISION_MODULE_MISMATCH/);}
  finally{v.retainSight=saved;}
});
test('a backend exception has the same copyable ID in body and header; no raw exception is shared',async()=>{
  const ctx=await require('./server').createServer({env:{NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:'memory://'}});
  const old=global.wx,api=require('../../utils/v2');
  try {
    await new Promise(done=>ctx.server.listen(0,'127.0.0.1',done));
    const base='http://127.0.0.1:'+ctx.server.address().port+'/api/v2/';
    const {token}=await (await fetch(base+'session/test',{method:'POST'})).json();
    ctx.service.create=()=>{throw new TypeError('visibility.retainSight is not a function PRIVATE_LOCATION');};
    const r=await fetch(base+'rooms',{method:'POST',headers:{Authorization:'Bearer '+token}});
    assert.equal(r.status,500);
    const d=await r.json(),id=r.headers.get('x-request-id');
    assert.equal(d.requestId,id);assert.equal(d.error,'INTERNAL');assert.equal(d.detailCode,'VISION_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(d),/PRIVATE_LOCATION|retainSight/);
    let copied;
    global.wx={getStorageSync:()=>'',showModal:q=>q.success({confirm:true}),setClipboardData:q=>copied=q.data};
    for(const response of [{data:d},{data:{error:'INTERNAL'},header:{'X-REQUEST-ID':id}}]){
      wx.request=q=>q.success({statusCode:500,...response});
      await assert.rejects(api.request('POST','/test'),e=>{
        api.reportFailure('开始活动',e);
        return copied.includes(id)&&copied.includes('HTTP 500')&&e.requestId===id;
      });
    }
    wx.request=q=>q.fail({errMsg:'timeout'});
    await assert.rejects(api.request('POST','/test'),e=>!e.requestId&&e.details.includes('NETWORK_TIMEOUT'));
  } finally{global.wx=old;await ctx.close();}
});
