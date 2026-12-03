'use strict';

window.activityUI = (() => {
  const $ = id => document.getElementById(id);
  const phases = {LOBBY:'准备入场',HIDING:'躲藏阶段',CHASING:'追逐阶段',PAUSED:'活动暂停',FINISHED:'本轮结束',CANCELLED:'本轮取消'};
  const outcomes = {cat_win:'猫队达成目标',mouse_win:'鼠队成功脱险',cancelled:'本轮取消'};
  const roles = {host:'主持人',referee:'裁判',player:'成员',operator:'赛事运营'};
  const teams = {cat:'猫队',mouse:'鼠队'};
  const statuses = {active:'在场',joining:'正在入场',left:'已离场',captured:'已核验'};
  const reasons = {host:'主持人暂停',referee:'裁判暂停',emergency:'成员紧急暂停',leave:'成员退出',lost_position:'等待成员恢复定位',
    server_restart:'服务重启，等待恢复',outside_venue:'成员离开场地',host_cancel:'主持人取消',host_finish:'主持人提前结算',pause_budget:'暂停超时',
    no_active_mice:'鼠队已离场',no_active_cats:'猫队已离场',capture_target:'达到捕鼠目标',all_mice_eliminated:'场上鼠队已全部核验',deadline:'追逐时间结束'};
  const errors = {UNAUTHENTICATED:'工作台登录已失效，请重新配对。',FORBIDDEN:'本账号没有此项权限。',
    INVALID_PAIR:'配对码已使用、过期或输入有误，请在小程序重新取得。',VERSION_CONFLICT:'活动记录已有更新，请核对最新状态后重新提交。',
    MATCH_CHANGED:'已切换场次，请核对本轮再操作。',MATCH_FINISHED:'本轮已结算。',INVALID_TARGET:'捕鼠目标须大于当前核验数，且不能超过本轮鼠队人数。',
    INVALID_POINTS:'请检查分值及阵营。',INVALID_REASON:'请填写 1 至 120 字的理由。',RULE_UNCHANGED:'规则与当前一致。',
    NOT_READY:'请等所有席位到齐，并在小程序内刷新定位、完成准备。',LOCATION_REQUIRED:'请等在场成员刷新定位后再恢复。',
    INVALID_TEAMS:'请检查猫鼠席位，两队均需有人，总计最多 60 人。',BELOW_ROSTER:'席位数不能少于已入场人数。',
    INVALID_PRESET:'总席位须为 2 至 60。',INVALID_MEMBER:'该成员当前不能担任裁判。',IN_PROGRESS:'当前轮次正在进行。',
    NO_ACTIVE_MATCH:'本轮已结束，请刷新。',COMMAND_CONFLICT:'指令已被使用，请刷新核对。',RESULT_NOT_FOUND:'本轮报告尚未生成。',
    ROOM_FULL:'房间人数已达上限。',JOIN_BUSY:'房间正在处理其他成员入场，请稍后再试。',RATE_LIMITED:'操作频繁，请稍后重试。',LATE_JOIN_DISABLED:'本局已关闭中途补入。',ROOM_LIMIT_REACHED:'当前创建的房间数已达上限。'};
  async function request(path, method = 'GET', body, options = {}) {
    const res = await fetch(new URL('../api/v2/'+path, location.href), {
      cache:'no-store', credentials:options.credentials || 'same-origin', method,
      headers:{...(method !== 'GET' ? {'Content-Type':'application/json','X-Organizer-Request':'1'} : {}),...options.headers},
      ...(body === undefined ? {} : {body:JSON.stringify(body)}),signal:AbortSignal.timeout(7000)
    });
    const result = await res.json();
    if (!res.ok) {
      const error = Error(errors[result.error] || '操作未完成（'+(result.error || res.status)+'）');
      error.code = result.error; error.status = res.status;
      throw error;
    }
    return result;
  }
  const time = ms => new Date(ms).toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const date = ms => ms == null ? '时间未记录' : new Date(ms).toLocaleString('zh-CN',{hour12:false});
  const clock = ms => {
    const sec = Math.ceil(Math.max(0,ms)/1000);
    return String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');
  };
  const live = phase => ['HIDING','CHASING','PAUSED'].includes(phase);
  function countdown(board, received, connected) {
    const elapsed = connected && ['HIDING','CHASING'].includes(board.phase) ? performance.now()-received : 0;
    return clock(board.remainingMs - elapsed);
  }
  function element(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }
  const signed = n => n > 0 ? '+'+n : String(n);
  function eventText(e) {
    switch (e.kind) {
      case 'START': return '本轮开始'+(e.rule ? ' · 捕鼠目标 '+e.rule.target+'，每次 '+e.rule.capturePoints+' 分' : '');
      case 'CHASING': return '进入追逐阶段';
      case 'PAUSE': return reasons[e.reason] || '活动暂停';
      case 'RESUME': return '恢复活动';
      case 'CAPTURE': return e.cat+' 核验 '+e.mouse+' · 猫队 +'+e.points+' 分';
      case 'JOIN': return e.member+' 补入'+teams[e.team]+' · 目标 '+e.beforeTarget+' → '+e.target;
      case 'JOIN_READY': return e.member+' 完成入场定位';
      case 'LEAVE': return e.member+(e.reason==='timeout'?' 失联超时自动移出':' 离场');
      case 'JOIN_EXPIRED': return e.member+' 入场超时';
      case 'RESULT': return (outcomes[e.outcome] || '已结算')+' · '+(reasons[e.reason] || '结算完成');
      case 'EXTEND': return e.minutes < 0 ? '追逐减时 '+Math.abs(e.minutes)+' 分钟' : '追逐加时 '+e.minutes+' 分钟';
      case 'BECOME_REFEREE': return e.member+' 退赛担任裁判';
      case 'BROADCAST': return '主持人广播 · '+e.text;
      case 'ROLE_CHANGE': return '裁判变更 · '+e.member+' · '+({to_cat:'转至猫队',to_mouse:'转至鼠队',revive:'复活',remove:'移出本场'}[e.action]||'调整身份')+(e.note?'（'+e.note+'）':'');
      case 'RULING': return '裁判记录 · '+(e.member?e.member+' / ':'')+teams[e.team]+' '+signed(e.delta)+' 分';
      case 'RULE_CHANGE': return '规则第 '+e.after.revision+' 版 · 目标 '+e.before.target+' → '+e.after.target+'，抓捕分 '+e.before.capturePoints+' → '+e.after.capturePoints;
      default: return e.kind;
    }
  }
  function ledger(node, rows) {
    node.replaceChildren(...rows.map(e => {
      const li = element('li'), detail=element('div');
      li.append(element('time',time(e.at)+' #'+e.seq),detail);
      detail.append(element('strong',eventText(e)));
      if (e.operator) detail.append(element('small',roles[e.role]+' · '+e.operator+' · '+e.reason));
      return li;
    }));
    if (!rows.length) node.append(element('li','暂无事件'));
  }
  return { $, phases, outcomes, roles, teams, statuses, reasons, request, time, date, clock, live, countdown, element, signed, ledger };
})();
