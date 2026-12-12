const {metrics,resize}=require('../../utils/presentation');
Component({
 options:{styleIsolation:'apply-shared'},
 properties:{pinned:{type:Boolean,value:false},title:{type:String,value:'猫鼠行迹'},back:{type:Boolean,value:false},preview:{type:Boolean,value:false},custom:{type:Boolean,value:false},appearance:{type:String,value:'day'}},
 data:{statusHeight:20,barHeight:44},
 observers:{appearance(){if(this.navVisible)this.syncStatusInk();}},
 lifetimes:{attached(){this.navVisible=true;this.syncMetrics();this.syncStatusInk();},detached(){this.navVisible=false;}},
 pageLifetimes:{show(){this.navVisible=true;this.syncMetrics();this.syncStatusInk();},hide(){this.navVisible=false;},resize(e){this.syncMetrics(e);}},
 methods:{
  syncStatusInk(){
   if(typeof wx==='undefined'||typeof wx.setNavigationBarColor!=='function')return;
   const mode=this.data.appearance,dark=mode==='night'||mode==='dusk';
   wx.setNavigationBarColor({frontColor:dark?'#ffffff':'#000000',backgroundColor:mode==='night'?'#0b0f18':mode==='dusk'?'#263057':'#7bc4ec'});
  },
  syncMetrics(e){const m=e?resize(e):metrics(),next={...m,barHeight:Math.max(40,m.navHeight-m.statusHeight)};if(Object.keys(next).some(k=>this.data[k]!==next[k]))this.setData(next);},
  goBack(){if(this.data.preview)wx.reLaunch({url:'/pages/dev/dev'});else if(getCurrentPages().length>1)wx.navigateBack({delta:1,fail:()=>wx.reLaunch({url:'/pages/index/index'})});else wx.reLaunch({url:'/pages/index/index'});}
 }
});

