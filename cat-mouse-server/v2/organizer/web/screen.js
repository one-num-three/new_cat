'use strict';
(() => {
  const {$,phases,outcomes,request,countdown,live} = window.activityUI;
  const token = location.hash.slice(1);
  let board, received, connected = false, stopped = false;
  function renderClock() {
    if (!board) return;
    $('clock-label').textContent = board.phase==='LOBBY' ? '已就绪 / 席位' : '阶段剩余';
    $('clock').textContent = board.phase==='LOBBY' ? board.ready+' / '+board.capacity : live(board.phase) ? countdown(board,received,connected) : '—';
  }
  async function pull() {
    try {
      if (!/^[\w-]{43}$/.test(token)) { stopped=true; throw Error(); }
      board = await request('screen','GET',undefined,{credentials:'omit',headers:{Authorization:'Bearer '+token}});
      received = performance.now(); connected=true;
      $('phase').textContent = outcomes[board.outcome] || phases[board.phase];
      $('cat').textContent=board.score.cat; $('mouse').textContent=board.score.mouse;
      $('captures').textContent=board.captured+' / '+board.target;
      $('joined').textContent=board.joined+' / '+board.capacity;
      $('points').textContent=board.capturePoints+' 分 / 次';
      $('status').textContent='实时同步'; $('public-board').hidden=false; $('screen-message').hidden=true; renderClock();
    } catch (err) {
      connected=false;
      if (err.status===401 || err.status===403 || stopped) {
        stopped=true; board=null; $('public-board').hidden=true; $('screen-message').hidden=false;
        $('screen-message').textContent='投屏链接已关闭、已过期或无效，请向主持人获取新链接。';
        $('status').textContent='未连接';
      } else {
        $('status').textContent='连接中断 · 等待重连';
        $('public-board').hidden=true; $('screen-message').hidden=false;
        $('screen-message').textContent='正在重新连接活动，恢复同步后将继续显示。';
      }
    } finally { if (!stopped) setTimeout(pull,1500); }
  }
  $('fullscreen').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{}};
  document.addEventListener('fullscreenchange',()=>{$('fullscreen').textContent=document.fullscreenElement?'退出全屏':'全屏';});
  setInterval(renderClock,250); pull();
})();
