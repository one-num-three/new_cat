Component({
  properties:{signal:{type:Object,value:null},fontScale:{type:Number,value:1},passive:{type:Boolean,value:false}},
  methods:{
    explain(){
      const sig=this.data.signal;
      if(!sig)return;
      this.triggerEvent('explain',{signal:sig});
      if(this.data.passive)return;
      if(typeof wx!=='undefined'&&typeof wx.showModal==='function'){
        wx.showModal({
          title:'定位信号：'+(sig.text||'定位中'),
          content:sig.detail||'请保持微信在前台运行，并尽量在户外开阔处使用。',
          showCancel:false,
          confirmText:'知道了'
        });
      }
    }
  }
});
