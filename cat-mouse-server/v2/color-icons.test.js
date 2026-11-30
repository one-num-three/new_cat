'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'../..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const iconDir='assets/ui-icons';

function luminance(color){
  const linear=color.slice(1).match(/../g).map(channel=>{
    const c=parseInt(channel,16)/255;
    return c<=0.04045?c/12.92:((c+0.055)/1.055)**2.4;
  });
  return 0.2126*linear[0]+0.7152*linear[1]+0.0722*linear[2];
}
function contrast(a,b){
  const lo=Math.min(luminance(a),luminance(b)),hi=Math.max(luminance(a),luminance(b));
  return (hi+0.05)/(lo+0.05);
}

test('each selectable glyph contains two self-contained colour frames with contrasting outlines',()=>{
  let definition;
  vm.runInNewContext(read('components/map-icon/map-icon.js'),{Component:c=>{definition=c;}});
  const files=fs.readdirSync(path.join(root,iconDir)).filter(f=>f.endsWith('.svg'));
  for(const file of files){
    const name=file.slice(0,-4),svg=read(iconDir+'/'+file);
    let asset;
    definition.observers.kind.call({setData:data=>{asset=data.asset;}},name);
    assert.equal(asset,'/'+iconDir+'/'+file);
    assert.match(svg,/viewBox="0 0 24 48"/);
    assert.doesNotMatch(svg,/<image\b|<script\b/);
    const frames=Array.from(svg.matchAll(/<use\b[^>]+>/g),m=>m[0]);
    assert.equal(frames.length,2,name);
    for(const frame of frames)assert.match(frame,/xlink:href="#art"/);
    assert.doesNotMatch(frames[0],/\by=/);
    assert.match(frames[1],/\by="24"/);
    const inks=frames.map(frame=>frame.match(/\bcolor="(#[0-9a-f]{6})"/)[1]);
    assert.ok(contrast(inks[0],'#f7e3b5')>=3,name+' on paper');
    assert.ok(contrast(inks[1],'#1b1917')>=3,name+' at night');
    assert.notEqual(inks[0],inks[1],name);
  }
  const markup=read('components/map-icon/map-icon.wxml');
  assert.equal((markup.match(/<image\b/g)||[]).length,1);
  assert.doesNotMatch(markup,/wx:for/);
});

test('GPS bars convey all five levels by filled shape in both appearances',()=>{
  for(let level=0;level<=4;level++){
    const svg=read(iconDir+'/signal'+level+'.svg');
    assert.equal((svg.match(/<path stroke="currentColor"/g)||[]).length,level);
    assert.equal((svg.match(/<path fill="none" stroke="currentColor"/g)||[]).length,4-level);
  }
});
