const presentation=require('../../utils/presentation');
const preview = require('../../utils/dev-preview');
Page({
  onResize(e) { this.setData(presentation.resize(e)); },
  data:{cases:[],available:false,themeMode:'day',nightMode:false},
  onLoad(){this.setData(presentation.metrics());const available=preview.enabled();this.setData({available,cases:available?preview.cases:[],groups:available?preview.groups:[]});if(!available)wx.reLaunch({url:'/pages/index/index'});},
  onShow(){try{if(typeof wx!=='undefined'&&'getStorageSync' in wx){const raw=wx.getStorageSync('sdvTheme'),mode=raw==='night'||raw==='dusk'?raw:'day',n=mode!=='day';if(mode!==this.data.themeMode||n!==!!this.data.nightMode)this.setData({themeMode:mode,nightMode:n});}}catch{}},
  openSupplyPreview(){if(preview.enabled())wx.navigateTo({url:'/room-tools/pages/supply-preview/supply-preview'});},
  openVenueEditor(){if(!preview.enabled())return;wx.navigateTo({url:'/field-editor/pages/edit/edit?devPreview=venueEditor&mapId=seu-jiulonghu-v1'});},
  openCalibration(){wx.navigateTo({url:'/pages/calibrate/calibrate?devPreview=calibrate'});},
  home(){wx.reLaunch({url:'/pages/index/index'});},
  openCampus(e){if(!preview.enabled())return;wx.navigateTo({url:'/pages/map/map?devPreview=mouse&mapId='+encodeURIComponent(e.currentTarget.dataset.map)});},
  openVenue(){wx.navigateTo({url:'/pages/venue/venue'});},
  simulateJiulonghu(){if(!preview.enabled())return;wx.navigateTo({url:'/pages/venue/venue?mapId=seu-jiulonghu-v1&simPosition=jiulonghu-meiyuan7b'});},
  simulateJiulonghuBoundary(){if(!preview.enabled())return;wx.navigateTo({url:'/pages/venue/venue?mapId=seu-jiulonghu-v1&simPosition=jiulonghu-northeast'});},
  open(e){if(!preview.enabled())return;const item=preview.cases.find(x=>x.id===e.currentTarget.dataset.id);if(item)wx.navigateTo({url:item.path});}
});
