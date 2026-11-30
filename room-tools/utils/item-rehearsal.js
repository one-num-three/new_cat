'use strict';

// Design values for the isolated rehearsal, from balance/items-v1/model.cjs.
// This renderer has no access to a room, position stream, inventory or game commands.
const ITEMS={
  quiet:{name:'静步靴',team:'猫',seconds:[12,20,26],hint:'脚印沿走过的路线淡出，仅自己可见。'},
  cloak:{name:'隐身斗篷',team:'鼠',seconds:[16,26,34],hint:'本人留下发光轮廓，猫方的精确点和线索圈一起消失。'},
  eagle:{name:'鹰眼',team:'猫',seconds:[24,24,24],range:[350,395,435],locked:true,hint:'扫描线经过演示目标时，目标外圈亮一次。'},
  listen:{name:'听风铃',team:'鼠',seconds:[24,24,24],range:[245,285,320],locked:true,hint:'声波向外扩散，波纹在本级半径处消失。'},
  gold:{name:'金身',team:'鼠',seconds:[8,14,20],windup:4,locked:true,hint:'先有 4 秒前摇，再出现保护壳与剩余时间环。'}
};
const artRoot='/assets/item-tokens/';
const PATHS={map:'/room-tools/assets/item-field.jpg',self:'/assets/board-pieces/self-1.png',target:'/assets/board-pieces/mouse.png'};
for (const id of [...Object.keys(ITEMS),'paw','spark','ray','tick','ripple','shell','ghost','lock']) PATHS[id]=artRoot+id+'.png';
const TAU=Math.PI*2;

function paint(ctx,size,imgs,kind,level,elapsed,opponent=false) {
  const rule=ITEMS[kind], duration=rule.seconds[level-1], prep=rule.windup||0;
  const t=Math.max(0,elapsed), remaining=Math.max(0,Math.ceil(duration+prep-t));
  const active=t>=prep && remaining>0, radius=(rule.range?.[level-1]||0)*size/1000;
  const center=size/2, angle=t*TAU/4, px=Math.max(.72,Math.min(1.30,size/330));
  const font=(n)=>'bold '+Math.round(n*px)+'px sans-serif';
  function sprite(key,x,y,w,h=w,rot=0,alpha=1) {
    const img=imgs[key];if(!img)return;
    ctx.save();ctx.translate(x,y);ctx.rotate(rot);ctx.globalAlpha=alpha;
    ctx.imageSmoothingEnabled=false;ctx.drawImage(img,-w/2,-h/2,w,h);ctx.restore();
  }
  function arc(x,y,r,color,line=2,end=TAU,start=0) {
    if(r<=0 || end<=start)return;
    ctx.beginPath();ctx.arc(x,y,r,start,end);ctx.lineWidth=line;ctx.strokeStyle=color;ctx.stroke();
  }
  ctx.clearRect(0,0,size,size);
  ctx.imageSmoothingEnabled=true;ctx.drawImage(imgs.map,0,0,size,size);
  ctx.fillStyle='rgba(248,232,192,.15)';ctx.fillRect(0,0,size,size);
  // The rectified artwork spans 1000 m. Distances scale with the viewport.
  const x=kind==='quiet'?center+Math.sin(t*.54)*size*.16:center;
  const y=kind==='quiet'?center-Math.sin(t*.81)*size*.055:center;
  if(active && kind==='eagle'){
    ctx.beginPath();ctx.moveTo(x,y);ctx.arc(x,y,radius,angle-.42,angle);ctx.closePath();
    ctx.fillStyle='rgba(255,190,55,.18)';ctx.fill();arc(x,y,radius,'#5c3925',3*px);arc(x,y,radius,'#ffe198',1.4*px);
    for(let i=0;i<12;i++){const a=i*TAU/12;sprite('tick',x+Math.cos(a)*radius,y+Math.sin(a)*radius,4*px,8*px,a+Math.PI/2);}
    sprite('ray',x+Math.cos(angle)*radius/2,y+Math.sin(angle)*radius/2,radius,7*px,angle);
    const a=.78,tx=x+Math.cos(a)*radius*.67,ty=y+Math.sin(a)*radius*.67;
    if(angle>=a){sprite('target',tx,ty,31*px);const since=(angle-a)*4/TAU;
      if(since<.8)arc(tx,ty,(15+10*since)*px,'rgba(255,243,191,'+(1-since/.8)+')',3*px);}
  }
  if(active && kind==='listen'){
    arc(x,y,radius,'rgba(246,245,208,.80)',px);
    for(let i=0;i<3;i++){const phase=(t/3+i/3)%1,r=radius*phase;
      arc(x,y,r,'rgba(35,86,117,'+(.68*(1-phase))+')',3.5*px);
      arc(x,y,r,'rgba(178,237,246,'+(.97*(1-phase))+')',1.7*px);
      if(phase>.24)for(let j=0;j<6;j++){const a=TAU*j/6+i*.3;sprite('ripple',x+Math.cos(a)*r,y+Math.sin(a)*r,13*px,5*px,a+Math.PI/2,1-phase);}
    }
  }
  if(active && kind==='quiet')for(let i=3;i>0;i--){const pt=Math.max(0,t-i*.37);
    if(pt<t && t>i*.37)sprite('paw',center+Math.sin(pt*.54)*size*.16,center-Math.sin(pt*.81)*size*.055,13*px,13*px,Math.sin(pt*.54)*.5,.85-i*.17);}
  // The opposing view drops all effects belonging to the cloaked target.
  const hidden=active&&opponent&&kind==='cloak';
  if(!hidden){
    sprite(active&&kind==='cloak'?'ghost':'self',x,y-9*px,44*px,44*px,0,active&&kind==='quiet'?.53:1);
    if(active&&kind==='cloak')sprite('spark',x+15*px,y-21*px,13*px,13*px,0,.35+.55*(1+Math.sin(t*5))/2);
    if(active&&kind==='gold'){sprite('shell',x,y-11*px,62*px,54*px);
      arc(x,y-9*px,33*px,'#5a3827',3*px);
      arc(x,y-9*px,33*px,'#ffe3a1',2*px,-Math.PI/2+TAU*Math.max(0,(duration+prep-t)/duration),-Math.PI/2);}
    if(remaining>0){
      const label=active?remaining+'s':Math.ceil(prep-t)+'s';
      ctx.font=font(11);ctx.textAlign='center';ctx.textBaseline='middle';const w=ctx.measureText(label).width+9*px;
      ctx.fillStyle='#513426';ctx.fillRect(x+9*px,y+2*px,w,16*px);
      ctx.strokeStyle='#ffedc2';ctx.lineWidth=1;ctx.strokeRect(x+9*px,y+2*px,w,16*px);
      ctx.fillStyle='#fff3d0';ctx.fillText(label,x+9*px+w/2,y+10*px);
    }
  }
  const left=12*px,bottom=size-14*px;
  ctx.fillStyle='rgba(51,38,26,.82)';ctx.fillRect(left-5*px,bottom-17*px,size/10+12*px,24*px);
  ctx.fillStyle='#fff3d0';ctx.fillRect(left,bottom,size/10,2*px);ctx.font=font(9);ctx.textAlign='left';ctx.textBaseline='bottom';ctx.fillText('100 m',left,bottom-2*px);
  return remaining;
}
module.exports={ITEMS,PATHS,paint};
