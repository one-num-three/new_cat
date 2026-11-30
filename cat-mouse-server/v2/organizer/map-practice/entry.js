'use strict';
const host=document.getElementById('host'),referee=document.getElementById('referee');
async function status(){
  try{const data=await (await fetch('./status')).json();
    if(!data.ready){setTimeout(status,600);return;}
    if(!data.rooms.length){
      document.getElementById('rooms').textContent='演练房间已全部删除。';
      host.disabled=referee.disabled=true;return;
    }
    document.getElementById('rooms').textContent=data.rooms.map(r=>r.venue+' · '+r.count+' 人').join('　／　');
    host.disabled=false;referee.disabled=false;
  }catch{setTimeout(status,1000);}
}
async function enter(role){
 host.disabled=referee.disabled=true;
 try{
  const post=async(url,body)=>{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Organizer-Request':'1'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw Error(d.error);return d;};
  const {code}=await post('./pair',{role});await post('../api/v2/organizer/login',{code});
  location.assign(role==='referee'?'../organizer/desk.html':'../organizer/');
 }catch(e){document.getElementById('message').textContent=e.message;host.disabled=referee.disabled=false;}
}
host.onclick=()=>enter('host');referee.onclick=()=>enter('referee');status();
