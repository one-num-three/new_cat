const api=require('./v2');
const invoke=(fn,options={})=>new Promise((resolve,reject)=>fn({...options,success:resolve,fail:reject}));
const active=page=>page.active&&page.data.match&&['HIDING','CHASING'].includes(page.data.match.phase)&&page.data.match.myStatus==='active';
async function syncSteps(page,manual=false){
 if(!active(page)||page._stepsBusy)return;
 const m=page.data.match,room=page.data.roomId,identity=wx.getStorageSync('v2UserId');
 if(!manual&&(page._stepMatch!==m.id||Date.now()<(page._nextSteps||0)))return;
 if(typeof wx.getWeRunData!=='function'){if(manual)wx.showToast({title:'此设备未提供微信运动',icon:'none'});return;}
 page._stepsBusy=true;page._nextSteps=Date.now()+90000;
 const current=()=>active(page)&&page.data.match.id===m.id&&page.data.roomId===room&&wx.getStorageSync('v2UserId')===identity;
 try{
   if(manual)await invoke(wx.authorize,{scope:'scope.werun'});
   const {code}=await invoke(wx.login,{timeout:10000});if(!current())return;
   const {encryptedData,iv}=await invoke(wx.getWeRunData);if(!current())return;
   await api.request('POST','/api/v2/rooms/'+encodeURIComponent(room)+'/steps',{matchId:m.id,code,encryptedData,iv});
   if(!current())return;page._stepMatch=m.id;
   if(manual)wx.showToast({title:'已同步，从首次授权时累计',icon:'none'});
 }catch{if(manual&&current())wx.showToast({title:'步数待同步，请检查微信运动授权',icon:'none'});}finally{page._stepsBusy=false;}
}
function sos(page,uuid){
 const m=page.data.match,room=page.data.roomId;if(!m||page.data.offline||page.devPreview)return;
 const onConfirm=async()=>{
   if(page.data.match?.id!==m.id)return;
   try{await api.request('POST','/api/v2/rooms/'+encodeURIComponent(room)+'/sos',{matchId:m.id,commandId:uuid()});wx.showToast({title:'求助已发送',icon:'none'});}
   catch{wx.showToast({title:'发送失败，请重试',icon:'none'});}
 };
 if(page&&typeof page.openSosModal==='function'){
   page.openSosModal({title:'向本场主持人求助？',content:'主持人将看到你的求助和最近有效定位。',confirmText:'发出求助',cancelText:'先不',confirmTone:'red',onConfirm});
   return;
 }
 wx.showModal({title:'向本场主持人求助？',content:'主持人将看到你的求助和最近有效定位。',confirmText:'发出求助',success:async result=>{
   if(!result.confirm)return;
   await onConfirm();
 }});
}
module.exports={syncSteps,sos};
