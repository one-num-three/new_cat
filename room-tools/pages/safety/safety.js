const presentation = require('../../../utils/presentation');
Page({
  data:{navHeight:64,safeBottom:0,fontScale:1,themeMode:'day',nightMode:false},
  onShow() { this.setData(presentation.metrics()); },
  onResize(event) { this.setData(presentation.resize(event)); }
});
