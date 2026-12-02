'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
function page(file){
 let def,url='';const wx={navigateTo:o=>{url=o.url;},getStorageSync:()=> 'me'};
 const stub={create:()=>({}),metrics:()=>({})};
 vm.runInNewContext(fs.readFileSync(path.join(root,file),'utf8'),{Page:p=>def=p,wx,require:()=>stub,Set,Promise,Error,Number,Date,setTimeout,clearTimeout,setInterval,clearInterval,encodeURIComponent});
 const p={...def,data:JSON.parse(JSON.stringify(def.data)),setData(v){Object.assign(this.data,v);}};
 return {p,getUrl:()=>url};
}
test('finished game carries the actual selected map layer into the track page',()=>{
 for(const [modelMode,artMode,expected] of [[false,false,'standard'],[false,true,'pixel'],[true,false,'model']]){
  const f=page('pages/map/map.js');Object.assign(f.p.data,{modelMode,artMode,offline:false,owner:true,match:{id:'a&b',phase:'FINISHED',trackVersion:'tracks-v1'}});f.p.openTracks({currentTarget:{dataset:{scope:'self'}}});
  assert.match(f.getUrl(),/matchId=a%26b/);assert.match(f.getUrl(),new RegExp('&mapLayer='+expected+'$'));
 }
});
test('track page passes the selected layer to the personal poster and validates input',()=>{
 for(const [layer,suffix] of [['standard','&mapLayer=standard'],['pixel','&mapLayer=pixel'],['model','&mapLayer=model'],['unknown',''],[undefined,'']]){
  const f=page('room-tools/pages/tracks/tracks.js');f.p.onLoad({matchId:'m',mapLayer:layer});Object.assign(f.p,{active:true,raw:{},viewer:'me'});f.p.openPoster();assert.equal(f.getUrl(),'/room-tools/pages/share/share?matchId=m'+suffix);
 }
});
