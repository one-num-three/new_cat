const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const source = name => fs.readFileSync(path.join(root, name), 'utf8');

test('both public notice links are usable before consent and point to the same reader', () => {
  const url = '/room-tools/pages/safety/safety';
  const app = JSON.parse(source('app.json'));
  assert.ok(app.subPackages.find(p => p.root === 'room-tools').pages.includes('pages/safety/safety'));
  const link = source('pages/index/index.wxml').match(/<navigator[^>]+>户外安全与用户隐私须知<\/navigator>/)[0];
  assert.ok(link.includes('url="' + url + '"'));
  assert.doesNotMatch(link, /wx:if|open-type|bindtap/);
  const guide = source('components/rules-guide/rules-guide.wxml');
  assert.match(guide, /id="guideSafety"[^>]+data-section="safety"[^>]+bindtap="toggleSection"/);
  assert.match(guide, /wx:if="{{section==='safety'}}"[^>]*><safety-copy /);
  const home = source('pages/index/index.wxml');
  const homeLink = home.indexOf('id="homeSafety"');
  assert.ok(homeLink > 0 && homeLink < home.indexOf('class="guideSourceCredit"'));
  assert.match(home, /bindconfirm="confirmConsent"/);
  assert.match(home, /agreePrivacyAuthorization/);
  assert.ok(!app.subPackages.some(p => p.pages.includes('pages/guide/guide')));
  for (const page of ['pages/index/index', 'pages/map/map', 'room-tools/pages/safety/safety']) {
    assert.ok(source(page + '.wxml').includes('<safety-copy '), page);
  }
});

test('rule buttons open and dismiss in place on home, lobby and live map', () => {
  for (const name of ['index','room','map']) {
    const file='pages/'+name+'/'+name;
    let page;
    vm.runInNewContext(source(file+'.js'), {Page:p=>{page=p;}, wx:{}, require:()=>({create:()=>({}),options:[],get:()=>({})})});
    const changes=[];
    const view={setData:change=>changes.push(JSON.stringify(change))};
    page.openGuide.call(view);
    page.closeGuide.call(view);
    assert.deepEqual(changes,['{"guideOpen":true}','{"guideOpen":false}']);
    const template=source(file+'.wxml');
    assert.match(template,/bindtap="openGuide"/);
    assert.match(template,/<rules-guide [^>]*wx:if="{{guideOpen}}"[^>]+bindclose="closeGuide"/);
    assert.doesNotMatch(template,/pages\/guide\/guide/);
  }
});

test('reading the field notice only changes its display and never starts an authorization or room command', () => {
  let page;
  const context = {Page:value=>{page=value;}, wx:{}, require:()=>({create:()=>({})})};
  vm.runInNewContext(source('pages/map/map.js'), context);
  const fields = [];
  const match = {id:'match-before',phase:'CHASING'};
  const view = {data:{match,drawerTab:'rules'}, setData(patch){fields.push(...Object.keys(patch));Object.assign(this.data,patch);}};
  page.openSafetyNotice.call(view);
  assert.equal(view.data.readingSafety,true);
  page.closeSafetyNotice.call(view);
  assert.deepEqual(fields,['readingSafety','readingSafety']);
  assert.equal(view.data.match,match);
  assert.equal(view.data.drawerTab,'rules');
  assert.equal(view.data.readingSafety,false);
});
