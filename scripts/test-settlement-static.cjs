'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p));
const budget=require('./check-package-budget.cjs');
const config=require('../utils/config');
const manifest=JSON.parse(read('scripts/settlement-assets-manifest.json'));
const expected={
  'result-cat-scene.png':'881f4237edc723ee90aa33636e2e3309e23067fe66e0a1a1c7997d327cd9346e',
  'result-mouse-scene.png':'608d659835380f7ed1994173739f5cfd4494b1da2753d40f369127ec5386b5b6',
  'summary-banner.png':'2061cb8618b1a4d65eeaf927a49d7138af18431c676490e007978d2afe165828'
};
const localSettlement={
  'result-cat-sdv.png':'0e009be05daed952fbbd892249e51032d035cba56d658b43be5e5263044f5cc3',
  'result-mouse-sdv.png':'7b20dcba252cfe6952cdde96c43aa1a65c728d8305909fc6e8a389ead9bd5cf7'
};
test('settlement artwork stays versioned and local settlement scenes, home banner and navigation badge ship cleanly',()=>{
  assert.equal(config.settlementAssetBase,manifest.urlBase);
  const u=new URL(config.settlementAssetBase);
  assert.equal(u.protocol,'https:');assert.equal(u.host,new URL(config.baseUrl).host);
  assert.equal(u.search,'');assert.equal(u.username,'');assert.equal(u.password,'');
  assert.deepEqual(manifest.files.map(f=>f.name).sort(),Object.keys(expected).sort());
  const result=budget.check(budget.scan(root));
  assert.ok(result.rawLocalBytes.main<1200000,'retain the existing 300,000 byte headroom');
  const stagedManifestPath=path.join(root,'output/settlement-static-v1/manifest.json');
  const hasStaged=fs.existsSync(stagedManifestPath);
  if(hasStaged)assert.deepEqual(JSON.parse(fs.readFileSync(stagedManifestPath,'utf8')),manifest);
  for(const entry of manifest.files){
    const source=read('assets/sdv-v1/'+entry.name);
    const hash=crypto.createHash('sha256').update(source).digest('hex');
    assert.equal(hash,expected[entry.name]);assert.equal(entry.sha256,hash);assert.equal(entry.bytes,source.length);
    if(hasStaged){
      const staged=read('output/settlement-static-v1/'+entry.name);
      assert.ok(source.equals(staged),'staged public artwork must exactly match the preserved original');
    }
    assert.ok(!result.files.some(f=>f.file==='assets/sdv-v1/'+entry.name));
  }
  const mapWxml=read('pages/map/map.wxml').toString();
  for(const [name,sha]of Object.entries(localSettlement)){
    const rel='assets/sdv-v1/'+name;
    const png=read(rel);
    assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(crypto.createHash('sha256').update(png).digest('hex'),sha);
    assert.ok(result.files.some(f=>f.file===rel&&f.package==='main'),'local settlement artwork must ship in main package: '+rel);
    assert.ok(mapWxml.includes(name),'map.wxml must reference active local settlement artwork: '+name);
  }
  assert.ok(!result.files.some(f=>f.file==='assets/sdv-v1/header-banner.png'));
  const homeBanner='assets/sdv-v1/home-bridge-chase.png';
  assert.ok(result.files.some(f=>f.file===homeBanner));
  const png=read(homeBanner);
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16)*4,png.readUInt32BE(20)*9);
  assert.ok(read('pages/index/index.wxml').toString().includes('src="/'+homeBanner+'" mode="widthFix"'));
  const kitten='assets/sdv-v1/team-cat.png';
  assert.ok(result.files.some(f=>f.file===kitten));
  assert.ok(read('components/nav-bar/nav-bar.wxml').toString().includes('src="/'+kitten+'"'));
});
test('an image failure affects only artwork, ignores stale callbacks, and can be retried',()=>{
  const source=read('pages/map/map.js').toString('utf8'),wxml=read('pages/map/map.wxml').toString('utf8');let page;
  const bare={create:()=>({})};
  vm.runInNewContext(source,{Page:p=>page=p,wx:{},Date,Math,Number,JSON,Promise,Error,Map,Set,
    setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){},
    require:name=>name.endsWith('/v2')?{config}:name.endsWith('/room-live')||name.endsWith('/capture-proof')||name.endsWith('/capture-flow')?bare:{}});
  const instance={active:true,data:{resultArtKey:'match-a:catWin',resultArtFailed:false,match:{id:'match-a',outcome:'cat_win'},clock:'00:00'},setData(p){Object.assign(this.data,p);}};
  page.onResultArtError.call(instance,{currentTarget:{dataset:{artKey:'old:mouseWin'}}});
  assert.equal(instance.data.resultArtFailed,false,'a stale failed image cannot replace the current result');
  page.onResultArtError.call(instance,{currentTarget:{dataset:{artKey:'match-a:catWin'}}});
  assert.equal(instance.data.resultArtFailed,true);assert.equal(instance.data.match.outcome,'cat_win');
  page.retryResultArt.call(instance);assert.equal(instance.data.resultArtFailed,false);assert.equal(instance.data.match.outcome,'cat_win');
  assert.match(wxml,/binderror="onResultArtError"/);assert.match(wxml,/bindtap="retryResultArt"/);assert.match(wxml,/本场结果已保存/);
});

test('simple team portraits and the four paired capture poses ship with the mini program',()=>{
  const packed=new Set(budget.scan(root).files.map(f=>f.file));
  for(const [file,width,height] of [['team-cat.png',96,96],['team-mouse.png',96,96],['capture-pair.png',1024,128]]){
    const name='assets/sdv-v1/'+file;
    assert.ok(packed.has(name),name);
    const data=read(name);
    assert.equal(data.readUInt32BE(16),width);
    assert.equal(data.readUInt32BE(20),height);
    assert.ok(data.includes(Buffer.from('tRNS')),file+' must preserve the transparent background');
  }
  for(const page of ['pages/map/map','pages/room/room','components/rules-guide/rules-guide']){
    const file=read(page+'.wxml').toString('utf8');
    for(const role of ['cat','mouse'])assert.ok(file.includes('/assets/sdv-v1/team-'+role+'.png'),page);
  }
  const base='components/capture-moment/capture-moment.';
  assert.match(read(base+'wxml').toString(),/capture-pair\.png/);
  const style=read(base+'wxss').toString();
  assert.match(style,/width:\s*400%/);
  assert.match(style,/prefers-reduced-motion[\s\S]*translateX\(-75%\)/);
});
