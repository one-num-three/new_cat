Component({
  properties: {night:Boolean, contractName:{type:String,value:'微信隐私保护指引'}},
  methods: {
    openContract() {
      const unavailable = () => wx.showToast({title:'暂时无法打开微信隐私指引，请稍后重试', icon:'none'});
      if (typeof wx.openPrivacyContract !== 'function') return unavailable();
      wx.openPrivacyContract({fail:unavailable});
    }
  }
});
