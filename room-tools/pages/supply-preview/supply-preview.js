const samples=require('./samples');
const preview=require('../../../utils/dev-preview');
const coord=p=>({latitude:p.lat,longitude:p.lng});
const icons='/assets/map-markers-v3/';
Page({
 data:{mapNames:samples.map(v=>v.name),mapIndex:0,layoutIndex:0,wave:0,markers:[],circles:[],roads:[],showRoads:true,ready:false},
 onLoad(){
  if(!preview.enabled()){wx.reLaunch({url:'/pages/index/index'});return;}
  this.render(0,0,0);
 },
 changeMap(e){this.render(Number(e.detail.value),0,0);},
 changeLayout(e){this.render(this.data.mapIndex,Number(e.detail.value),0);},
 next(){this.render(this.data.mapIndex,this.data.layoutIndex,(this.data.wave+1)%3);},
 toggleRoads(){this.setData({showRoads:!this.data.showRoads});},
 render(mapIndex,layoutIndex,wave){
  const venue=samples[mapIndex],layout=venue.scenarios[layoutIndex],result=layout.waves[wave];
  const site=result&&venue.sites.find(p=>p.id===result.siteId);
  const markers=site?[{id:100+Number(site.id),...coord(site),iconPath:icons+'venue.png',
   width:30,height:30,anchor:{x:.5,y:1},
   callout:{content:'本轮补给 · 候选 '+site.id,display:'BYCLICK',padding:4}}]:[];
  layout.players.forEach((p,i)=>markers.push({id:i+1,...coord(p),iconPath:icons+(p.role==='cat'?'track-cat.png':'track-mouse.png'),
   width:19,height:19,anchor:{x:.5,y:.5},callout:{content:'模拟'+(p.role==='cat'?'猫':'鼠')+' '+(i+1),display:'BYCLICK',padding:4}}));
  const circles=[{...coord(venue),radius:venue.venueRadius,color:'#677760BB',fillColor:'#FFFFFF00',strokeWidth:1},
   ...venue.sites.filter(s=>s!==site).map(s=>({...coord(s),radius:5,color:'#27495BFF',fillColor:'#FFF9DEFF',strokeWidth:2})),
   ...(site?[{...coord(site),radius:venue.radius,color:'#A7580CFF',fillColor:'#FFA82840',strokeWidth:2}]:[])];
  const patch={mapIndex,layoutIndex,wave,ready:true,layoutNames:venue.scenarios.map(s=>s.label),label:layout.label,
   hasSite:!!site,siteId:site?.id||null,siteCount:venue.sites.length,nearest:result?.nearest??null,edge:result?.edge??null,publicCount:layout.publicCount,
   markers,circles,reason:layout.publicCount===0?'两队互不可见，本轮只按道路和上轮落点选择。':
    '按双方可见位置选点，优先让最近的人走一小段再进圈。'};
  if(!this.data.ready || this.data.mapIndex!==mapIndex){
   patch.latitude=venue.lat;patch.longitude=venue.lng;
   const lines=(paths,color,width)=>paths.map(line=>({points:line.map(([longitude,latitude])=>({longitude,latitude})),color,width}));
   patch.roads=[...lines(venue.mainRoads,'#BC793FFF',4),...lines(venue.roads,'#367E76FF',3)];
   const delta=venue.venueRadius/111195;
   patch.fitPoints=[{latitude:venue.lat-delta,longitude:venue.lng-delta/Math.cos(venue.lat*Math.PI/180)},
    {latitude:venue.lat+delta,longitude:venue.lng+delta/Math.cos(venue.lat*Math.PI/180)}];
  }
  this.setData(patch);
 }
});
