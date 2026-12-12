const config = require('./config');
let sessionPromise = null;
const messages={LEFT_MATCH:'你已退出本轮，请等待下一轮',UNAUTHENTICATED:'登录失效，请返回首页重新进入',NOT_MEMBER:'你不在这个房间，请重新加入',ROOM_FULL:'房间已满',ROOM_NOT_FOUND:'房间码无效或房间已关闭',INVALID_PRESET:'总人数请填写 2–60 人',INVALID_TEAMS:'猫鼠人数需各至少1人，且相加等于总人数',INVALID_TARGET:'捕鼠目标需在 1 到鼠队人数之间',BELOW_ROSTER:'总人数不能少于当前已进房人数，请先移出多余成员',INVALID_VENUE:'请重新确认场地',INVALID_BOUNDARY:'请重新框选3–16个顶点',BOUNDARY_INTERSECTS:'范围边界交叉，请调整顶点',BOUNDARY_POINTS_CLOSE:'顶点至少相距5米',BOUNDARY_TOO_SMALL:'活动面积至少400平方米',BOUNDARY_TOO_LARGE:'活动范围过大',MEETING_OUTSIDE:'集合点需要在活动范围内',VERSION_CONFLICT:'房间已更新，请重新检查',COMMAND_CONFLICT:'指令内容已变化，请返回房间重试',MAP_REVISION_MISMATCH:'地图版本不一致，请更新小程序后重试',INVALID_VENUE_MAP:'场地地图无效，请重新选择',VENUE_MAP_MISMATCH:'集合点不在所选校区范围，请到场后确认',CALIBRATION_IMAGE_OR_CRS:'图片或坐标系不匹配，请从当前房间重新进入标定',NOT_READY:'至少需 2 名成员完成定位准备（房主参战时需先准备）',LOCATION_REQUIRED:'定位不新鲜或精度不足，请停下刷新定位',INVALID_LOCATION:'定位质量不足，请到开阔处重试',STALE_LOCATION:'位置已更新，请稍后重试',LOCATION_JUMP:'定位跳变过大，请等待稳定',OUTSIDE_VENUE:'已离开活动区域，请返回集合范围',INVALID_TOKEN:'抓捕码失效，请对方刷新后重试',ALREADY_CAPTURED:'这名鼠已被捕',NOT_CHASING:'当前不能抓捕，请查看本局状态',TOKEN_UNAVAILABLE:'当前无法展示抓捕码，请返回地图',FORBIDDEN:'没有此操作权限',IN_PROGRESS:'本局正在进行',NO_ACTIVE_MATCH:'本局已结束或不存在',LOGIN_UNAVAILABLE:'微信登录尚未配置'};
function requestError(res) {
  const status=res.statusCode, raw=res.data?.error;
  const code=typeof raw==='string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(raw)
    ?raw:status===401?'UNAUTHENTICATED':'HTTP_'+status;
  const headers=res.header||{},key=Object.keys(headers).find(k=>k.toLowerCase()==='x-request-id');
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const requestId=[res.data?.requestId,headers[key]].find(id=>typeof id==='string'&&uuid.test(id))||'';
  const reason=status>=500
    ?(res.data?.detailCode==='VISION_UNAVAILABLE'?'服务端无法生成地图视野。请把追踪码发给管理员。':'服务器处理异常。请先刷新房间确认状态，避免重复提交。')
    :messages[code]||'请求未完成，请核对房间信息后重试';
  const details=reason+'\n'+code+' · HTTP '+status+'\n'+(requestId?'追踪码 '+requestId:'未收到服务器追踪码');
  return Object.assign(new Error(status>=500?details:messages[code]||code),{code,status,requestId,details});
}
// Explicit actions only. Polls and location updates must not repeatedly interrupt the player.
function reportFailure(action,e,complete) {
  if(!e?.details||typeof wx.showModal!=='function')return;
  const title=action+'未完成';
  wx.showModal({title,content:e.details,confirmText:'复制详情',cancelText:'关闭',...(complete?{complete}:{}),
    success:r=>{if(r.confirm)wx.setClipboardData({data:title+'\n'+e.details});}});
}
function request(method, path, data, timeout=10000) {
  return new Promise((resolve, reject) => {
    const token = wx.getStorageSync('v2Token'), viewer=wx.getStorageSync('v2UserId');
    const success = res => {
      const curToken=wx.getStorageSync('v2Token')||'',curViewer=wx.getStorageSync('v2UserId')||'';
      const origToken=token||'',origViewer=viewer||'';
      if((curToken&&curToken!==origToken)||(curViewer&&curViewer!==origViewer)){const e=new Error('状态已更新，请稍后重试');e.code='STALE_SESSION';reject(e);return;}
      const cleared=(!curToken&&origToken)||(!curViewer&&origViewer);
      if(res.statusCode===401){if(!cleared){wx.removeStorageSync('v2Token');wx.removeStorageSync('v2UserId');}reject(requestError(res));return;}
      if(cleared){const e=new Error(messages.UNAUTHENTICATED);e.code='UNAUTHENTICATED';e.status=401;reject(e);return;}
      if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data);
      else reject(requestError(res));
    };
    const header = { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const fail=err=>{
      const type=/timeout/i.test(err?.errMsg||'')?'NETWORK_TIMEOUT':'NETWORK_ERROR';
      const hint='未收到服务器响应，请检查网络并刷新房间确认状态。';
      // No HTTP response: preserve transport retry semantics and never invent a server ID.
      reject(Object.assign(new Error(hint),{errMsg:err?.errMsg,details:hint+'\n'+type+'\n无服务器追踪码'}));
    };
    if (config.mode === 'cloud') wx.cloud.callContainer({ config: { env: config.cloudEnv }, path, method, data: data || {}, header: { ...header, 'X-WX-SERVICE': config.cloudService }, success, fail });
    else wx.request({ url: config.baseUrl + path, method, data: data || {}, header, success, fail, timeout });
  });
}
function session() {
  const token=wx.getStorageSync('v2Token'), id=wx.getStorageSync('v2UserId');
  if(token && id) return Promise.resolve();
  if(sessionPromise) return sessionPromise;
  if(token || id){wx.removeStorageSync('v2Token');wx.removeStorageSync('v2UserId');}
  sessionPromise=(async()=>{
    let s;
    if (config.localTestIdentities) s = await request('POST', '/api/v2/session/test', {});
    else { const login = await new Promise((resolve, reject) => wx.login({ timeout: 10000, success: resolve, fail: reject })); if(!login.code)throw Error('微信登录未返回授权码'); s = await request('POST', '/api/v2/session/wechat', { code: login.code }); }
    if(!s?.token || !s?.id)throw Error('服务端会话无效');
    wx.setStorageSync('v2Token', s.token); wx.setStorageSync('v2UserId', s.id);
  })().finally(()=>{sessionPromise=null;});
  return sessionPromise;
}
const p = id => `/api/v2/rooms/${encodeURIComponent(id)}`;
messages.POSTER_MAP_UNAVAILABLE='海报底图暂不可用，请稍后重试';messages.POSTER_MAP_NOT_CONFIGURED='服务器尚未配置海报底图';messages.POSTER_MAP_EMPTY='本场缺少可用于地图的定位记录';
messages.TRACK_NOT_AVAILABLE='这局未记录轨迹，请使用新版开始新一局';messages.TRACK_EXPIRED='轨迹已超过7天保存期限';messages.MATCH_NOT_FINISHED='本局尚未结算，不能读取轨迹';messages.INVALID_TRACK_SCOPE='轨迹范围无效';
messages.INVALID_NAME='请输入有效的成员称呼（1–20字）';messages.INVALID_CONFIG='活动参数无效，请检查后重试';messages.NOT_PAUSED='当前未处于暂停状态';messages.LOGIN_FAILED='微信登录校验失败，请重试';messages.PAUSE_LIMIT_REACHED='每名成员每场最多触发1次紧急暂停';messages.JOIN_BUSY='当前补入人数较多，请稍后重试';messages.RATE_LIMITED='操作过于频繁，请稍后再试';messages.RESULT_NOT_FOUND='未找到本场结算记录';messages.ALREADY_REFEREE='当前已是裁判控场模式';messages.INVALID_RULING='判罚指令无效，请重试';messages.INVALID_BROADCAST='通知指令无效，请重试';messages.INVALID_COMMAND='操作指令无效，请重试';messages.EXTEND_LIMIT_REACHED='单场最多延长 30 分钟';messages.INVALID_EXTEND='加时参数无效';messages.LATE_JOIN_DISABLED='本局已关闭中途补入';messages.ROOM_LIMIT_REACHED='房间数量已达上限，请先关闭旧房间';
Object.assign(messages,{
  VISION_POLICY_FIXED:'视野规则已由活动版本统一锁定，不可切换旧版共享',
  OFFICIAL_SEAT:'你已登记为本场场外裁判，不可再以玩家身份占座',
  SUPPLY_DROP_CHANGED:'补给已换点或本轮已结束，请查看最新地图。',
  SUPPLY_NO_WALKABLE_ROAD:'范围内未找到可确认的公共主路人行道。请调整活动范围，包含一段大路边的人行道后再开启。',
  SUPPLY_ROADS_UNAVAILABLE:'场地道路数据暂时无法读取，请稍后再开启道具。',
  SUPPLY_SITE_REQUIRED:'当前服务版本尚未支持沿路自动补给，请更新服务后重试。',
  SUPPLY_UNAVAILABLE:'当前阶段不能使用道具',SUPPLY_EMPTY:'请先到青色补给圈停留10秒',SUPPLY_POINTS:'本局剩余点数不足',
  SUPPLY_CHANGED:'背包已更新，请重新选择这件道具',SUPPLY_COOLDOWN:'道具冷却中',MATCH_CHANGED:'对局已更新，请查看新一轮状态'
});
const supplySettings=(id,d)=>request('PUT',p(id)+'/supply',d,d.action==='enable'?25000:10000);
module.exports = {
  reportFailure,
  officialCheckIn:(id,nickname)=>request('POST',p(id)+'/organizer/check-in',{nickname}),
  organizerReport:id=>request('GET','/api/v2/matches/'+encodeURIComponent(id)+'/organizer-report'),
  organizerPair:id=>request('POST',p(id)+'/organizer/pair',{}),
  resolveSos:(id,d)=>request('POST',p(id)+'/sos/resolve',d),
  addSimulatedPlayer:(id,commandId)=>request('POST',p(id)+'/simulated-players',{commandId}),
 config, session, request, supplySettings, supply:supplySettings, relocateSupply:(id,d)=>request('POST',p(id)+'/supply/relocate',d), useSupply:(id,d)=>request('POST',p(id)+'/items/use',d), settings:(id,d)=>request('PUT',p(id)+'/settings',d),teams:(id,d)=>request('PUT',p(id)+'/teams',d),tracks:(id,scope='self')=>request('GET',`/api/v2/matches/${encodeURIComponent(id)}/tracks?scope=${encodeURIComponent(scope)}`), posterMap:id=>request('POST',`/api/v2/matches/${encodeURIComponent(id)}/poster-map`,{},25000), maps:()=>request('GET','/api/v2/maps'),invite:id=>request('GET',p(id)+'/invite'),venue:(id,d)=>request('PUT',p(id)+'/venue',d), calibration:(id,d)=>request('PUT',p(id)+'/calibration',d), room: id => request('GET', p(id)), create: d => request('POST','/api/v2/rooms',d), join: (id,nickname) => request('POST',p(id)+'/join',{nickname}), kick: (id,playerId) => request('POST',p(id)+'/kick',{playerId}), location: (id,d) => request('POST',p(id)+'/location',d), ready: (id,ready) => request('POST',p(id)+'/ready',{ready}), start: id => request('POST',p(id)+'/start',{}), lobbySwap: (id,d) => request('POST',p(id)+'/lobby-swap',d), becomeReferee: id => request('POST',p(id)+'/become-referee',{}), ruling: (id,d) => request('POST',p(id)+'/ruling',d), broadcast: (id,d) => request('POST',p(id)+'/broadcast',d), extendTime: (id,d) => request('POST',p(id)+'/extend',d), finishNow: (id,d) => request('POST',p(id)+'/finish',d), token: id => request('POST',p(id)+'/token',{}), capture: (id,d) => request('POST',p(id)+'/capture',d), pause: (id,reason) => request('POST',p(id)+'/pause',{reason}), resume: id => request('POST',p(id)+'/resume',{}), cancel: id => request('POST',p(id)+'/cancel',{}), leave: id => request('POST',p(id)+'/leave',{}), deleteRoom: id => request('DELETE',p(id)) };
