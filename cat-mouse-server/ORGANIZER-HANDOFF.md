# 猫鼠行动组织者地图交接

## 从哪里进入

- 正式主持地图使用 [活动工作台](https://seu-link.fit/catmouse/organizer/)。房主在带此功能的小程序房间或对局页取得「活动工作台配对码」，两分钟内在电脑输入。已发布的旧客户端也可用同一个已登录房主会话调用下方配对接口。微信小程序版本独立发布。
- 在地图左上切换本人管理的活动。点一个人查看轨迹、精度、最后有效定位、积分、微信运动步数、抓捕与被抓时间、道具状态。选抓捕记录可定位到留存的现场点。右侧个人加减分需要理由。
- 从地图进入「主持台」可准备、开局、暂停、恢复、裁决、换规则、授权场外裁判、生成或撤销投屏，并导出赛后报告。授权场外裁判以专用裁判页面进入。投屏链接由主持台生成，投影浏览器只获取公开计分板。
- 本机或测试服务器在 `cat-mouse-server` 运行 `npm ci`、`npm run organizer:demo`，打开 [双房演练](http://127.0.0.1:4178/rehearsal/)。默认玄武湖 20 人、九龙湖 10 人，各自移动、上报位置。可模拟弱定位、扫码抓捕、使用补给，观察房间切换。远程演练使用独立进程和回环端口，可通过 SSH 本地转发访问，演练数据保存在进程的独立数据库中。

## 服务器接口

HTTPS 基址为 `https://seu-link.fit/catmouse`。表内路径均以该基址为起点。时间戳为 Unix 毫秒，坐标系为 GCJ-02。房间目录的 `id` 是 UUID，`code` 是玩家可读入场码，`matchId` 每轮更新。

| 方法和路径 | 身份 | 请求与返回 |
| --- | --- | --- |
| POST `/api/v2/rooms/:id/organizer/pair` | 微信 Bearer，房主或已授权裁判 | JSON 空对象 → `{code,expiresAt,role}`。同一主体的新码替换待用旧码。 |
| POST `/api/v2/rooms/:id/organizer/check-in` | 微信 Bearer | 场外裁判提交 `{nickname}`，房主批准后可配对。 |
| POST `/api/v2/staff/operator-pair` | 微信 Bearer，服务端显式配置的运营 UUID | 发放跨房间运营配对码。配置项 `ORGANIZER_OPERATOR_IDS`。 |
| POST `/api/v2/organizer/login`、`/logout` | 一次性码或工作台 Cookie | 登录体 `{code}`，退出体为空对象。登录返回角色与到期时间，发放 HttpOnly、SameSite=Strict 的 `catmouse_desk`。HTTPS 使用 Secure。有效期最长 8 小时，受原微信会话到期时间限制。 |
| GET `/api/v2/organizer/workspace` | 房主或指定运营 | 返回 `role,paired,rooms[]`。房主只见本人管理的房间。 |
| GET `/api/v2/organizer/workspace/rooms/:id` | 同上，逐房授权 | `{id,venue,board,members,matchId,seq,at,…}`。成员的 `position` 是最后有效点。`quality` 含 `level,accuracy,at,accepted`。 |
| GET `/api/v2/organizer/workspace/rooms/:id/players/:player?match=<matchId>&after=<ms>` | 同上 | `points[],captures[],steps,item`。传末点的 `at` 续读轨迹，历史抓捕含对方称呼、时间及可用现场点。步数或道具无数据时返回 null。 |
| GET `/api/v2/organizer/workspace/rooms/:id/events` | 同上 | 最近 24 条裁决、改规、抓捕、广播和求助记录。 |
| POST `/api/v2/organizer/workspace/rooms/:id/ruling` | 同上 | `{matchId,commandId,expectedSeq,team,playerId,delta,reason}`。省略 `playerId` 时仅调整阵营，指定时同步个人与阵营。 |
| POST `/api/v2/organizer/workspace/rooms/:id/broadcast`、`/resolve` | 同上 | 广播体 `{matchId,commandId,text}`。处理求助体 `{matchId,commandId,playerId,requestId}`，匹配原求助 ID。 |
| GET `/api/v2/organizer/state` | 已配对房主或裁判 | 返回签到、阶段、计分和记录。房主可用 `X-Organizer-Room` 指定自己的另一房间。 |
| PUT `/api/v2/organizer/teams`、`/referee` | 房主 | 设置阵营或管理裁判，操作使用 `expectedVersion` 和 `commandId`。 |
| POST `/api/v2/organizer/control/:action` | 房主 | `start/pause/resume/cancel`，体为 `{matchId,commandId,phase,expectedSeq}`，初始大厅传 `matchId:null,phase:"LOBBY",expectedSeq:0`。 |
| POST `/api/v2/organizer/rule`、`/ruling` | 换规则限房主，计分也可由授权裁判执行 | 改规则体 `{matchId,commandId,expectedSeq,target,capturePoints,reason}`，抓捕分支持 1、2、3。后续抓捕使用新规则，先前积分保留。 |
| POST `/api/v2/organizer/screen` | 房主 | `{enabled,expectedScreen}`，首次传 null。开启返回独立 token 和版本，最长 12 小时，替换或关闭使旧票失效。 |
| GET `/api/v2/screen` | 仅投屏 Bearer | 返回阶段、计时、人数、抓捕目标、两队分数、规则版本和胜负。投屏页 `/organizer/screen.html#TOKEN`，读取时不发送工作台 Cookie。 |
| GET `/api/v2/organizer/history`、`/reports/:match` | 已配对场次房主 | 场次列表，或对局参与者、积分、抓捕、时长、规则时间线和 `reconciled`。玩家端房主用微信 Bearer 访问 `GET /api/v2/matches/:match/organizer-report`。 |
| POST `/api/v2/rooms/:id/steps`、`/sos` | 当前房间玩家的微信 Bearer | 步数体 `{matchId,code,encryptedData,iv}`。服务端验证微信身份、AppID 和水印，首次授权作为本轮计数基线。求助体 `{matchId,commandId}`。 |

浏览器写入一律使用 `Content-Type: application/json` 和 `X-Organizer-Request: 1`。以本轮实际快照构造加分请求，例如：

```js
const result = await fetch('../api/v2/organizer/workspace/rooms/' + room.id + '/ruling', {
  method: 'POST',
  credentials: 'same-origin',
  headers: {'Content-Type': 'application/json', 'X-Organizer-Request': '1'},
  body: JSON.stringify({
    matchId: room.matchId, expectedSeq: room.seq, commandId: crypto.randomUUID(),
    playerId: player.id, team: player.team, delta: 1, reason: '裁判核实任务完成'
  })
});
```

重发相同指令须复用原 UUID 和参数。不同参数复用 UUID 会收到 `COMMAND_CONFLICT`。收到 `VERSION_CONFLICT` 或 `MATCH_CHANGED` 应重读当前轮次和序号再让裁判确认。错误 JSON 使用 `{error}`，无会话返回 401，无权限返回 403，限流返回 429，业务冲突按现有 v2 协议返回 400。

## 实时订阅与数据边界

- 工作台 WebSocket 地址为 `wss://seu-link.fit/catmouse/api/v2/organizer/live?room=<UUID>`。浏览器携带同源工作台 Cookie，握手和推送均复核房间权限。消息为 `{"type":"ROOM","room":{…}}`。变更约 250 ms 聚合，约 1.5 s 发送完整快照兜底。切房先关闭旧连接并清空轨迹。
- 玩家沿用 `/api/v2/live?room=<UUID>` 和 Bearer 鉴权，接收自己的可见范围与 `match.score,myScore,scoringRule,announcement,mySos`。线上既有的小程序裁判 `lobby-swap,become-referee,ruling,broadcast` 路由继续使用房间前缀和原有权限。
- 定位卡独立展示在线状态和 GPS 质量。误差 ≤10 米为良好，≤25 米为一般，更大为较弱，超过 5 秒为过期，未上报或缺少精度为未知。新鲜但误差超过 50 米的报告可显示误差和时间，服务器过滤其坐标，地图保留最后有效点。
- PostgreSQL `events` 是裁决、抓捕与规则变更的时间线，`operation_commands` 去重，`match_results` 固化赛果。精确位置单独存储于 `match_track_points` 与 `match_capture_sites`，步数增量存储于 `match_steps`。轨迹、抓捕地和步数按已有七日窗口清理。大屏只从聚合白名单生成。

## 启动、验收与回滚

后端需要 Node.js 和 PostgreSQL，沿用现网的 `DATABASE_URL`、微信登录配置和反向代理。启动命令 `node v2/server.js`。部署内容包含 `shared/`、服务端 `v2/`、`v2/organizer/web/`、后端包锁；浏览器成品已提交。修改 Vue 后在 `organizer-ui` 执行 `npm ci` 和 `npm run build`。

检查 `GET /health`、`/ready`、`/api/version`。版本能力要求 `organizerMap=room-map-v1`、`organizerConsole=organizer-v1`、`refereeConsole=true`、`supplyZones=supply-v1`。线上 `/api/v2/organizer/entry` 的 `rehearsal` 应为 false。系统服务为 `catmouse-api.service`。发布前保存数据库和 systemd 单元，在隔离 PostgreSQL 库验证后切换版本目录；回滚时恢复该次留存的旧单元、执行 `systemctl daemon-reload` 并重启服务，然后复验旧版本健康。保留赛事数据库和新增的可兼容表。

功能回归运行 `node --test v2/organizer.test.js v2/referee-console.test.js`。浏览器回归入口为 `organizer-evidence/map-browser.py`，15 分钟双房实时时序证据位于 `organizer-evidence/map-live.json`，可通过 `npm run organizer:soak` 重跑。设备现场验收另需两台真实微信设备，用同一场次核对授权、实际定位误差及微信运动步数。
