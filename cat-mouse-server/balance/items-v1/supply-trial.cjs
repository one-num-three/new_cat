'use strict';
const rules=require('../../v2/supply-zones');

// Local tangent plane of a synthetic walking grid, not measured campus GPS.
const origin={lat:32,lng:118}, meters=6371000*Math.PI/180;
const coordinate=p=>({lat:origin.lat+p.y/meters,lng:origin.lng+p.x/(meters*Math.cos(origin.lat*Math.PI/180))});

function create(players,map,scene,config,seed,noise,chaseSeconds){
  const center=map.nodes[map.center],offset=Math.min(center.x-52,center.x*.55);
  if(offset<25)throw Error('Trial needs separated walkable sites with 51 m clearance');
  const sites=[[offset,0],[-offset,0],[0,offset],[0,-offset]].map(([dx,dy],i)=>{
    const p={x:center.x+dx,y:center.y+dy};
    return {id:'road-'+i,...coordinate(p),node:map.nearest(p),...p};
  });
  if(config.zones==='single')sites.splice(1);
  const m={id:'sim',phase:'CHASING',endsAt:chaseSeconds*1000,trackSegment:0,
    supply:rules.begin({sites},chaseSeconds*1000),participants:players.map(p=>({id:p.id,role:p.role,status:'active'}))};
  let selected=null;
  const trial={
    stopDistance:Math.max(1,Math.min(18,38-scene.error)),
    sample(t){
      const now=t*1000;
      if(rules.windowDue(m,now)){
        const positions=new Map();
        for(const p of players){
          m.participants[p.id].status=p.caughtAt===null?'active':'captured';
          if(config.zones!=='blind'&&p.caughtAt===null&&p.fix&&t-p.fix.t<=5)positions.set(p.id,coordinate(p.fix));
        }
        rules.rotate(m,positions,now,n=>Math.floor(noise(seed,t,0,80)*n));
        selected=sites.find(s=>s.id===m.supply.zone.siteId);
      }
      for(const p of players){
        if(p.caughtAt!==null||p.fix?.t!==t)continue;
        p.stay=rules.observe(m,p.id,{...coordinate(p.fix),accuracy:scene.error,sampledAt:now,receivedAt:now},p.stay);
        if(p.stay?.confirmedMs>=rules.DWELL&&rules.grant(m,p.id)){p.awards++;p.stay=null;}
      }
    },
    destination(p,view,t){
      if(t<0||!selected)return;
      const w=m.supply.wallets[p.id],period=m.supply.zone.window;
      if(w&&(w.held||w.lastWindow===period||w.points<2))return;
      if(noise(seed,period,p.id,81)>scene.seeking)return;
      // Visible opponents can interrupt a detour. Teams still make physical contact at a station.
      const distance=p.role==='mouse'?42:24;
      if(view.some(v=>!v.coarse&&!v.remembered&&Math.hypot(p.x-v.x,p.y-v.y)<distance))return;
      if(config.zones==='encounter'){
        if(!p.fix||t-p.fix.t>5||Math.hypot(p.fix.x-selected.x,p.fix.y-selected.y)+scene.error>rules.RADIUS)return;
        return 'stay';
      }
      return selected.node;
    },
    spend(p,level,t){
      if(!m.supply.wallets[p.id]?.held)return false;
      rules.use(m,m.participants[p.id],level,t*1000,m.supply.wallets[p.id].lastWindow);
      return true;
    }
  };
  for(const p of players){p.supplyRound=trial;p.awards=0;}
  return trial;
}
module.exports={create};
