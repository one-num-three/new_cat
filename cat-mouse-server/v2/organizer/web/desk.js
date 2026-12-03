'use strict';
(() => {
  const {$,phases,outcomes,roles,teams,statuses,reasons,request,time,date,clock,live,countdown,element,signed,ledger}=window.activityUI;
  const selectedRoom=new URLSearchParams(location.search).get('room');
  const api=(path,method,body)=>request('organizer/'+path,method,body,selectedRoom?{headers:{'X-Organizer-Room':selectedRoom}}:{});
  let state=null, connected=false, received=0, tab='overview', epoch=0, timer, busy=false, retry=null;
  let report=null, reportRun=0, screenUrl='', screenVersion=null, rosterKey='', ledgerKey='', historyKey='', roundKey='';
  const anchors=new Map();
  const text=(id,value)=>{ $(id).textContent=value; };
  const field=(form,name)=>$(form).elements.namedItem(name);
  const stamp=()=>({matchId:state.matchId,expectedSeq:state.seq});
  const commandId=()=>crypto.randomUUID ? crypto.randomUUID() :
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=crypto.getRandomValues(new Uint8Array(1))[0]&15;return (c==='x'?n:(n&3)|8).toString(16);});

  function notice(message,canRetry=false) {
    const box=$('feedback');box.replaceChildren(element('span',message));box.hidden=!message;
    if(canRetry){const btn=element('button','重试原指令');btn.onclick=()=>submit(retry);box.append(' ',btn);}
  }
  function signedOut(message='') {
    epoch++;clearTimeout(timer);reportRun++;state=null;connected=false;screenUrl='';report=null;retry=null;busy=false;
    rosterKey=ledgerKey=historyKey=roundKey='';anchors.clear();$('desk').hidden=true;$('login').hidden=false;
    $('launch').removeAttribute('href');$('screen-links').hidden=true;
    ['roster','officials','ledger','report-people','report-ledger','round'].forEach(id=>$(id).replaceChildren());
    for(const id of ['rule-form','ruling-form','team-form'])$(id).reset();
    $('report-content').hidden=true;text('login-msg',message);notice('');
  }
  function renderClock(){
    if(!state)return;
    const b=state.board;
    text('clock-label',b.phase==='LOBBY'?'已入场 / 席位':'阶段剩余');
    text('clock',b.phase==='LOBBY'?b.joined+' / '+b.capacity:live(b.phase)?countdown(b,received,connected):'—');
  }
  function writeEnabled(){
    if(!state)return;
    const b=state.board,locked=!connected||busy||!!retry;
    document.querySelectorAll('#desk button[data-control], #roster button, #officials button, #team-form button, #issue, #revoke').forEach(btn=>btn.disabled=locked);
    $('start').disabled=locked||b.ready!==b.capacity||b.joined!==b.capacity||state.roster.some(p=>!p.isReferee&&!p.fresh);
    $('add-simulated').disabled=locked;
    const hasFreshCat=state.roster.some(p=>!p.isReferee&&p.team==='cat'&&p.status==='active'&&p.fresh);
    const hasFreshMouse=state.roster.some(p=>!p.isReferee&&p.team==='mouse'&&p.status==='active'&&p.fresh);
    $('resume').disabled=locked||!(hasFreshCat&&hasFreshMouse);
    for(const id of ['ruling-form','rule-form'])for(const c of $(id).elements)c.disabled=locked||!live(b.phase);
    const ruleHint=$('rule-hint');
    if(ruleHint)ruleHint.textContent=live(b.phase)?'新规则从下一次核验起生效，已入账的积分保留。':'当前未在进行中，请在开局后或下一轮准备阶段修改。';
  }
  function renderRoster(){
    const key=JSON.stringify([state.role,state.roster,state.officials,state.board.phase]);
    if(key===rosterKey)return;
    rosterKey=key;
    const appoint=(p,enabled,label)=>{
      const btn=element('button',label);
      btn.onclick=()=>submit(job('referee','PUT',{playerId:p.id,enabled,expectedVersion:state.version,commandId:commandId()},'裁判权限已更新'));
      return btn;
    };
    $('roster').replaceChildren(...state.roster.map(p=>{
      const row=element('div'),info=element('div');row.className='roster-item';
      const teamLabel=p.isReferee?'':p.team==='cat'?'猫队':p.team==='mouse'?'鼠队':'';
      info.append(element('strong',p.name),element('small',[p.simulated?'测试模拟':'',teamLabel,roles[p.role],live(state.board.phase)?statuses[p.status]:(p.ready?'已就绪':'未准备'),p.fresh?'定位有效':'等待定位'].filter(Boolean).join(' · ')));
      row.append(info);
      if(state.role==='host'){
        if(!live(state.board.phase)&&!p.isReferee){
          const targetRole=p.team==='cat'?'mouse':'cat';
          const swap=element('button',p.team==='cat'?'设为鼠':'设为猫');
          swap.onclick=()=>submit(job('lobby-swap','POST',{playerId:p.id,targetRole,expectedVersion:state.version},'已调整为'+(targetRole==='cat'?'猫队':'鼠队')));
          row.append(swap);
        }
        if(p.role!=='host'&&(!live(state.board.phase)||p.status!=='left')){
          row.append(appoint(p,p.role!=='referee',p.role==='referee'?'撤销裁判':'设为裁判'));
        }
      } return row;
    }));
    $('officials').replaceChildren(...state.officials.map(p=>{
      const row=element('div'),info=element('div');row.className='roster-item';
      info.append(element('strong',p.name),element('small',p.approved?'已授权 · 场外席':'待审核'));row.append(info);
      if(!p.approved)row.append(appoint(p,true,'同意'));
      row.append(appoint(p,false,p.approved?'撤销':'拒绝'));return row;
    }));
  }
  function selectTab(next) {
    if(!state)return;
    tab=next==='reports'&&state.role!=='host'?'overview':next;
    ['overview','judge','reports'].forEach(id=>$(id).hidden=id!==tab);
    document.querySelectorAll('[data-tab]').forEach(btn=>{
      if(btn.dataset.tab===tab)btn.setAttribute('aria-current','page');else btn.removeAttribute('aria-current');
    });
    text('page-title',tab==='overview'?(state.role==='host'?'主持人控制台':'裁判控制台'):tab==='judge'?'裁判与计分':'赛后复盘');
    if(tab==='reports')loadHistory();
  }
  function render() {
    const b=state.board, running=live(b.phase), host=state.role==='host';
    $('login').hidden=true;$('desk').hidden=false;
    document.querySelectorAll('[data-host]').forEach(e=>e.hidden=!host);
    text('role',roles[state.role]);text('room-code',state.code);
    const ended=['FINISHED','CANCELLED'].includes(b.phase);
    text('phase',ended?phases[b.phase]:(outcomes[b.outcome]||phases[b.phase]));
    text('phase-hint',b.phase==='LOBBY'?'成员到齐并完成定位准备后可开局。':b.phase==='PAUSED'?(reasons[state.pauseReason]||'等待主持人恢复活动。'):
      running?'本轮按第 '+b.revision+' 版规则计分。':(outcomes[b.outcome]?outcomes[b.outcome]+'，':'')+'已结算，可在赛后复盘中查看记录。');
    text('sync','已同步 '+time(b.serverTime));$('sync').classList.remove('stale');
    text('ready',b.ready+' / '+b.capacity);text('progress',b.captured+' / '+b.target);text('multiplier',b.capturePoints+' 分');
    text('cat-score',b.score.cat);text('mouse-score',b.score.mouse);renderClock();
    $('start').hidden=running;$('start').textContent=b.phase==='LOBBY'?'开始活动':'开始下一轮';
    $('add-simulated').hidden=!host||running||!state.roomId;
    let pendingAdd;try{pendingAdd=sessionStorage.getItem('organizer.addPlayer.'+state.roomId);}catch{}
    text('add-simulated',pendingAdd?'重试添加模拟玩家':'添加模拟玩家');
    $('pause').hidden=!['HIDING','CHASING'].includes(b.phase);$('resume').hidden=b.phase!=='PAUSED';$('cancel').hidden=!running;
    $('team-card').hidden=!host||running;
    text('screen-info',state.screenActive?'当前投屏链接有效，重新生成会关闭原链接。':'大屏显示阶段、时间、抓捕进度和阵营总分。');
    text('issue',state.screenActive?'更换投屏链接':'生成投屏链接');$('revoke').hidden=!state.screenActive;
    if(!state.screenActive || screenVersion!==state.screenVersion){screenUrl='';$('launch').removeAttribute('href');}
    $('screen-links').hidden=!screenUrl||!host;
    text('judge-summary',(outcomes[b.outcome]||phases[b.phase])+'　·　猫队 '+b.score.cat+' 分　/　鼠队 '+b.score.mouse+' 分　·　规则第 '+b.revision+' 版');
    const newRound=roundKey!==String(state.matchId);
    if(newRound){anchors.clear();$('rule-form').reset();$('ruling-form').reset();roundKey=String(state.matchId);}
    if(!anchors.has('team-form')){
      field('team-form','cats').value=state.teams.cat;field('team-form','mice').value=state.teams.mouse;field('team-form','target').value=state.nextTarget;
    }
    if(!anchors.has('rule-form')){
      field('rule-form','target').value=b.target;field('rule-form','capturePoints').value=b.capturePoints;
    }
    renderRoster();writeEnabled();
    const currentLedger=JSON.stringify([state.matchId,state.ledger]);
    if(ledgerKey!==currentLedger){ledgerKey=currentLedger;ledger($('ledger'),state.ledger);}
    const historyMarker=state.matchId+'/'+b.phase;
    if(tab==='reports'&&historyKey!==historyMarker)loadHistory();
    historyKey=historyMarker;
  }
  async function poll(run=epoch) {
    const ticket=++poll.serial;clearTimeout(timer);
    try{
      const next=await api('state');
      if(run!==epoch||ticket!==poll.serial)return;
      if(next?.workspace){location.replace('./');return;}
      const first=!state;state=next;connected=true;received=performance.now();render();
      if(first)selectTab('overview');
    }catch(err){
      if(run!==epoch||ticket!==poll.serial)return;
      if(err.status===401||err.status===403){signedOut(state?err.message:'');return;}
      connected=false;writeEnabled();
      if(state){text('sync','同步中断 · 正在重连');$('sync').classList.add('stale');}
      else text('login-msg','服务暂时无法连接。');
    }finally{if(run===epoch&&ticket===poll.serial)timer=setTimeout(()=>poll(run),1800);}
  }
  poll.serial=0;
  const job=(path,method,body,message,after)=>({path,method,body,message,after});
  async function submit(j) {
    if(!j||!state||busy||(!connected&&j!==retry)||(retry&&retry!==j))return;
    const run=epoch;busy=true;writeEnabled();
    try{
      const result=await api(j.path,j.method,j.body);
      if(run!==epoch)return;
      retry=null;j.clearPending?.();j.after?.(result);notice(j.message);await poll(run);
    }catch(err){
      if(run!==epoch)return;
      if(err.status&&err.status<500)j.clearPending?.();
      if(err.status===401){signedOut(err.message);return;}
      if(!err.status||err.status>=500){retry=j;notice('提交结果尚未确认，可重试原指令。',true);}
      else{retry=null;if(['VERSION_CONFLICT','MATCH_CHANGED'].includes(err.code))anchors.clear();await poll(run);if(run===epoch)notice(err.message);}
    }finally{if(run===epoch){busy=false;writeEnabled();}}
  }
  $('add-simulated').onclick=e=>{
    if(e.detail>1||!state?.roomId||state.role!=='host'||live(state.board.phase)||busy||retry)return;
    const key='organizer.addPlayer.'+state.roomId;
    let id=commandId();try{id=sessionStorage.getItem(key)||id;sessionStorage.setItem(key,id);}catch{}
    const j=job('workspace/rooms/'+state.roomId+'/simulated-players','POST',{commandId:id},'测试模拟玩家已加入，正在定位签到。');
    j.clearPending=()=>{try{sessionStorage.removeItem(key);}catch{}};
    submit(j);
  };
  for(const id of ['rule-form','ruling-form','team-form']){
    $(id).addEventListener('input',()=>{if(state&&!anchors.has(id))anchors.set(id,id==='team-form'?{expectedVersion:state.version}:stamp());});
  }
  $('login-form').onsubmit=async e=>{
    e.preventDefault();const btn=$('login-form').querySelector('button');btn.disabled=true;
    try{await api('login','POST',{code:$('pair').value.replace(/\s/g,'').toUpperCase()});$('pair').value='';epoch++;await poll();}
    catch(err){text('login-msg',err.message);}finally{btn.disabled=false;}
  };
  $('logout').onclick=async()=>{try{await api('logout','POST',{});signedOut('已退出工作台。');}catch{notice('退出尚未确认，请重试。');}};
  document.querySelectorAll('[data-tab]').forEach(btn=>btn.onclick=()=>selectTab(btn.dataset.tab));
  $('go-screen').onclick=()=>{selectTab('overview');$('screen-card').scrollIntoView({block:'center'});$('issue').focus();};
  document.querySelectorAll('[data-control]').forEach(btn=>btn.onclick=()=>{
    if(btn.dataset.control==='cancel'&&!confirm('取消当前轮次并生成取消报告？'))return;
    submit(job('control/'+btn.dataset.control,'POST',{...stamp(),phase:state.board.phase,commandId:commandId()},'阶段已更新'));
  });
  $('team-form').onsubmit=e=>{
    e.preventDefault();const n=name=>Number(field('team-form',name).value);
    submit(job('teams','PUT',{...(anchors.get('team-form')||{expectedVersion:state.version}),commandId:commandId(),total:n('cats')+n('mice'),cats:n('cats'),mice:n('mice'),target:n('target')},'开局配置已保存',()=>anchors.delete('team-form')));
  };
  for(const [id,path] of [['ruling-form','ruling'],['rule-form','rule']]){
    $(id).onsubmit=e=>{
      e.preventDefault();const value=n=>field(id,n).value;
      const change=path==='ruling'?{team:value('team'),delta:Number(value('delta'))}:{target:Number(value('target')),capturePoints:Number(value('capturePoints'))};
      submit(job(path,'POST',{...(anchors.get(id)||stamp()),...change,reason:value('reason'),commandId:commandId()},path==='ruling'?'裁决已入账':'新规则已生效',()=>{anchors.delete(id);$(id).reset();}));
    };
  }
  $('issue').onclick=()=>{
    if(state.screenActive&&!confirm('更换链接后，原大屏将停止显示。继续更换？'))return;
    submit(job('screen','POST',{enabled:true,expectedScreen:state.screenVersion},'投屏链接已生成',r=>{screenVersion=r.version;screenUrl=new URL('./screen.html',location.href).href+'#'+r.token;$('launch').href=screenUrl;}));
  };
  $('revoke').onclick=()=>{if(confirm('立即关闭这个房间的公开投屏？'))submit(job('screen','POST',{enabled:false,expectedScreen:state.screenVersion},'公开投屏已关闭',()=>{screenUrl='';$('launch').removeAttribute('href');}));};
  $('copy-screen').onclick=async()=>{try{await navigator.clipboard.writeText(screenUrl);notice('投屏链接已复制');}catch{prompt('复制投屏链接',screenUrl);}};

  async function loadHistory() {
    const run=++reportRun,owner=epoch;
    try {
      const rows=await api('history');
      if(run!==reportRun||owner!==epoch)return;
      const previous=$('round').value;
      $('round').replaceChildren(...rows.map(r=>{const o=element('option',date(r.endedAt)+' · '+(outcomes[r.outcome]||'已结束')+' · '+r.matchId.slice(0,6));o.value=r.matchId;return o;}));
      if(previous&&rows.some(r=>r.matchId===previous))$('round').value=previous;
      if(!rows.length){showReport(null);text('report-status','暂无已结算场次。结束或取消本轮后可查看报告。');return;}
      await loadReport();
    }catch(err){if(owner===epoch&&run===reportRun){showReport(null);text('report-status',err.message);}}
  }
  async function loadReport(){
    const run=++reportRun,owner=epoch,id=$('round').value;
    showReport(null);text('report-status','正在从事件记录汇总…');
    try{
      const data=await api('reports/'+encodeURIComponent(id));
      if(run!==reportRun||owner!==epoch)return;
      showReport(data);
    }catch(err){if(run===reportRun&&owner===epoch)text('report-status',err.message);}
  }
  function showReport(data){
    report=data;$('report-content').hidden=!data;$('download').disabled=!data;$('print').disabled=!data;
    if(!data)return;
    text('report-status','本轮共 '+data.timeline.length+' 条事件');text('report-title',outcomes[data.outcome]||'本轮已结算');
    text('report-dates',date(data.startedAt)+' 至 '+date(data.endedAt)+' · '+(reasons[data.reason]||'结算完成'));
    const metrics=[['猫队 / 鼠队积分',data.score.cat+' / '+data.score.mouse],['抓捕 / 目标',data.captured+' / '+data.target],['有效活动时长',data.activeMs==null?'—':clock(data.activeMs)],['抓捕所得',data.capturePoints+' 分'],['裁判调整（猫 / 鼠）',signed(data.adjustments.cat)+' / '+signed(data.adjustments.mouse)],['暂停 / 补入',data.pauses+' 次 / '+data.lateJoins+' 人']];
    $('report-metrics').replaceChildren(...metrics.map(([k,v])=>{const a=element('article');a.append(element('span',k),element('strong',v));return a;}));
    text('reconcile',data.reconciled?'事件积分、核验数与结算记录一致。':'事件汇总与结算记录存在差异，请核对下方记录。');
    $('report-people').replaceChildren(...data.participants.map(p=>{const tr=element('tr');for(const v of [p.name+(p.simulated?' · 测试模拟':''),teams[p.team],statuses[p.status]||p.status,p.captures,p.points??0])tr.append(element('td',v));return tr;}));
    ledger($('report-ledger'),data.timeline);
  }
  $('round').onchange=loadReport;$('print').onclick=()=>window.print();$('download').onclick=()=>{
    if(!report)return;const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
    const a=element('a');a.href=url;a.download='猫鼠行动-复盘-'+report.matchId+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  api('entry').then(v=>{$('practice').hidden=!v.rehearsal;}).catch(()=>{});
  setInterval(renderClock,250);poll();
})();
