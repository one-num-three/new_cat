'use strict';
const fs=require('node:fs'),{simulate,NO_ITEMS}=require('./model.cjs');
const count=Number(process.argv[2]||800),firstSeed=Number(process.argv[3]||311000);
if(!Number.isSafeInteger(count)||count<2||!Number.isSafeInteger(firstSeed))throw Error('Use integer count >=2 and seed');
const upfront={economy:'upfront',kit:'quiet+cloak',order:'mixed'};
const designs={off:NO_ITEMS,free:upfront,walking:{...upfront,zones:'rotating'},encounter:{...upfront,zones:'encounter'},blind:{...upfront,zones:'blind'},single:{...upfront,zones:'single'}};
const scenarios={
  compact:{nodes:5,spacing:42,seeking:.55},wideBridges:{nodes:7,spacing:50,bridges:true,seeking:.55},
  uncertainGps:{nodes:5,spacing:42,error:18,drop:.16,seeking:.55},
  everyoneSeeks:{nodes:5,spacing:42,seeking:1},noDetours:{nodes:5,spacing:42,seeking:0}
};
const avg=a=>a.reduce((n,x)=>n+x,0)/a.length;
function metrics(r){
  const mice=r.players.filter(p=>p.role==='mouse'),slow=mice.filter(p=>p.band===0),fast=mice.filter(p=>p.band===2);
  const mean=(group,f)=>avg(group.map(f));
  return {catWin:r.win,slowMouseSeconds:mean(slow,p=>p.seconds),fastMouseSeconds:mean(fast,p=>p.seconds),
    slowMouseCaught:mean(slow,p=>p.caught),fastMouseCaught:mean(fast,p=>p.caught),
    slowCatSuccess:mean(r.players.filter(p=>p.role==='cat'&&p.band===0),p=>+(p.catches>0)),
    slowMouseReceived:mean(slow,p=>+(p.awards>0)),fastMouseReceived:mean(fast,p=>+(p.awards>0)),
    catReceived:mean(r.players.filter(p=>p.role==='cat'),p=>+(p.awards>0)),
    usesPerPlayer:mean(r.players,p=>p.uses)};
}
function rounded(v){return +v.toFixed(5);}
function describe(xs){
  const mean=avg(xs),sd=Math.sqrt(xs.reduce((s,x)=>s+(x-mean)**2,0)/(xs.length-1)),margin=1.96*sd/Math.sqrt(xs.length);
  return {mean:rounded(mean),ci95:[rounded(mean-margin),rounded(mean+margin)]};
}
const output={model:'supply-v1',countPerArm:count,firstSeed,scenarios,totalGames:0,results:{}};
for(const [name,scene] of Object.entries(scenarios)){
  const variants=name==='compact'?Object.keys(designs):['off','walking','encounter'];
  const results=Object.fromEntries(variants.map(v=>[v,[]]));
  for(let seed=firstSeed;seed<firstSeed+count;seed++)for(const v of variants){
    results[v].push(metrics(simulate(seed,scene,designs[v])));output.totalGames++;
  }
  const baseline=results.off,summary={};
  for(const v of variants){
    summary[v]={};
    for(const key of Object.keys(baseline[0])){
      const values=results[v].map(r=>r[key]),diff=values.map((x,i)=>x-baseline[i][key]);
      summary[v][key]={mean:rounded(avg(values)),pairedVsOff:describe(diff)};
    }
  }
  output.results[name]=summary;
}
const json=JSON.stringify(output,null,2)+'\n';
if(process.argv[4])fs.writeFileSync(process.argv[4],json);else process.stdout.write(json);
