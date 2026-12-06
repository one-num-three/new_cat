const {ITEMS,PATHS,paint}=require('../../utils/item-rehearsal');
const presentation=require('../../../utils/presentation');
const choices=Object.keys(ITEMS).map(kind=>({kind,name:ITEMS[kind].name,icon:PATHS[kind]}));
Page({
  data:{choices,levels:[1,2,3],kind:'quiet',level:1,opponent:false,loading:true,error:'',status:'',themeMode:'day',nightMode:false,fontScale:1,navHeight:64,viewportWidth:390,viewportHeight:844,safeBottom:0},
  onLoad(query){this.setData(presentation.metrics());this.revise(ITEMS[query.kind]?query.kind:'quiet',1);},
  onShow(){this.visible=true;this.setData(presentation.metrics());if(this.ctx){this.started=Date.now();this.draw();}},
  onHide(){this.visible=false;clearTimeout(this.timer);},
  onUnload(){this.visible=false;this.unloaded=true;clearTimeout(this.timer);},
  onResize(e){this.setData(presentation.resize(e));},
  onReady(){this.loadCanvas();},
  loadCanvas(){
    this.setData({loading:true,error:''});
    wx.createSelectorQuery().in(this).select('#sampleField').fields({node:true,size:true}).exec(async boxes=>{
      if(this.unloaded)return;
      const info=boxes?.[0],node=info?.node;
      if(!node){this.setData({loading:false,error:'地图画布未就绪'});return;}
      try{
        const size=info.width,ratio=Math.min(3,wx.getWindowInfo?.().pixelRatio||2);
        node.width=Math.round(size*ratio);node.height=Math.round(size*ratio);
        const ctx=node.getContext('2d');ctx.scale(ratio,ratio);
        const art={};
        await Promise.all(Object.entries(PATHS).map(([key,path])=>new Promise((ok,fail)=>{
          const img=node.createImage();img.onload=()=>{art[key]=img;ok();};img.onerror=fail;img.src=path;
        })));
        if(this.unloaded)return;
        this.ctx=ctx;this.size=size;this.imgs=art;this.started=Date.now();
        this.setData({loading:false});this.draw();
      }catch(e){if(!this.unloaded)this.setData({loading:false,error:'道具图片加载失败'});}
    });
  },
  revise(kind,level){
    const item=ITEMS[kind];
    this.setData({kind,level,opponent:false,name:item.name,team:item.team,hint:item.hint,locked:!!item.locked,
      range:item.range?.[level-1]||0,seconds:item.seconds[level-1]});
    this.restart();
  },
  choose(e){this.revise(e.currentTarget.dataset.kind,this.data.level);},
  setLevel(e){this.revise(this.data.kind,Number(e.currentTarget.dataset.level));},
  changeView(){this.setData({opponent:!this.data.opponent});this.restart();},
  restart(){this.started=Date.now();this.draw();},
  draw(){
    clearTimeout(this.timer);
    if(!this.visible||!this.ctx)return;
    const {kind,level,opponent}=this.data,elapsed=(Date.now()-this.started)/1000;
    const left=paint(this.ctx,this.size,this.imgs,kind,level,elapsed,opponent);
    const phase=kind==='gold'&&elapsed<4?'准备 ': '剩余 ';
    const status=left?phase+(phase==='准备 '?Math.ceil(4-elapsed):left)+' 秒':'演示结束';
    if(status!==this.data.status)this.setData({status});
    if(left)this.timer=setTimeout(()=>this.draw(),100);
  }
});
