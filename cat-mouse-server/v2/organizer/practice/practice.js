'use strict';
const msg=document.getElementById('message'), buttons=[...document.querySelectorAll('button')];
const post=async (path,body)=>{
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Request':'1'},body:JSON.stringify(body)});
  const data=await r.json();
  if(!r.ok)throw Error(({NOT_CHASING:'请先开始活动，等待 60 秒躲藏阶段结束。',STAFF_PENDING:'已提交场外裁判申请，请主持人同意，再点此处进入。',REHEARSAL_STARTING:'演练房正在准备，请稍后重试。'})[data.error]||data.error);
  return data;
};
fetch('./status').then(r=>r.json()).then(s=>{document.getElementById('room').textContent=s.ready?'房间 '+s.roomCode:'正在准备房间…';});
buttons.forEach(btn=>btn.onclick=async()=>{
  buttons.forEach(b=>b.disabled=true);
  try{
    if(btn.dataset.role){
      const {code}=await post('./pair',{role:btn.dataset.role});
      await post('../api/v2/organizer/login',{code});location.assign('../organizer/desk.html');
    }else{const r=await post('./capture',{});msg.textContent='服务端已核验，累计 '+r.captured+' 次抓捕。';}
  }catch(err){msg.textContent=err.message;}finally{buttons.forEach(b=>b.disabled=false);}
});
