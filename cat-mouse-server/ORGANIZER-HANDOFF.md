# 猫鼠行动组织者地图交接

## 从哪里进入

- 在活动工作台，运营输入单独交付的运营密码，可在地图左上切换活动、查看位置与轨迹、调整积分、广播和添加模拟玩家。运营直接在浏览器打开工作台。场外裁判在小程序首页报到，经主持人批准后领取本场配对码；组织者另行提供裁判页地址，配对码两分钟内可用一次。 [活动工作台](https://seu-link.fit/catmouse/organizer/)
- 参赛房主手机按本队视野显示。配对电脑能查看本人管理场次的双方位置、轨迹和抓捕现场。手机暂停或被捕时收起受限位置，被捕的房主仍可裁决自己。场外主持可查看全场轨迹、精度、最后有效定位、积分、步数、抓捕现场与道具状态。给个人加减分需要填写理由。
- 从地图进入「主持台」可准备、开局、暂停、恢复、裁决、换规则、授权场外裁判、生成或撤销投屏，并导出赛后报告。授权场外裁判以专用裁判页面进入。投屏链接由主持台生成，投影浏览器只获取公开计分板。
- 本机在 `cat-mouse-server` 运行 `npm ci`、`npm run organizer:demo`，打开[本机选房页](http://127.0.0.1:4178/organizer/)。服务器演练经 SSH 转发后打开[服务器选房页](http://127.0.0.1:4198/organizer/)。登录或刷新后先选房。可在地图中返回房间列表，查看其他活动或点开往期场次复盘。场外裁判从同一实例的 `/rehearsal/` 选择「进入场外裁判席」。
- 双房演练的 `GET /api/v2/organizer/entry` 返回 `directEntry: true`。浏览器首次进入时，同源请求 `POST /api/v2/organizer/rehearsal-session`，传 JSON `{}` 和 `X-Organizer-Request: 1`，浏览器通过 HttpOnly Cookie 读取房间并订阅实时更新。演练使用独立数据库，默认玄武湖 20 人、九龙湖 10 人。

## 正式运营密码入口

| 方法和路径 | 调用方式 | 结果 |
| --- | --- | --- |
| GET `/api/v2/organizer/entry` | 未登录也可读取 | 配置完成的实例返回 `passwordEntry: true`。 |
| POST `/api/v2/organizer/password-session` | 同源 HTTPS、JSON `{"password":"…"}`、`X-Organizer-Request: 1` | 成功返回 `role: "operator"`、到期时间与有效期最长 8 小时的 Secure / HttpOnly Cookie。错密为 401，超频为 429。 |
| GET `/api/v2/organizer/workspace` | 携带工作台 Cookie | 返回可管理房间。选择房间后沿用原有地图、实时订阅和控场接口。 |
| GET `/api/v2/organizer/workspace/archive` | 有效房主或运营工作台会话 | 最近 25 场，按结束时间和场次 ID 倒序。查看更多时传末条的 `before=<endedAt>&match=<matchId>`。运营可查全部，房主仅可查归档归属自己的场次。已归档场次在房间删除后仍可读取。 |
| POST `/api/v2/organizer/logout` | 携带 Cookie、JSON `{}`、`X-Organizer-Request: 1` | 撤销本浏览器的运营会话。 |

对外网关前缀为 `/catmouse`。正式服务单独读取受权限保护的 `/opt/cat-mouse/organizer-password.env`，其中 `ORGANIZER_PASSWORD_ACTOR` 是专用运营 UUID，`ORGANIZER_PASSWORD_HASH` 是 scrypt 校验值，格式为 `scrypt:v1:<salt>:<key>`。salt 为 16 个随机字节，key 为 32 字节，两者采用不带填充的 base64url。派生参数为 N=32768、r=8、p=1。轮换时使用新盐和新密码生成校验值，重启服务使旧密码会话失效。两项配置同时移除并重启即可关闭该入口；微信房主与裁判的配对授权独立保留。

## 自定义场地底图

自定义场地的主持地图按当前可见区域显示实际道路、建筑和水体。服务端从 OpenFreeMap 获取公开矢量瓦片，浏览器将瓦片、场地边界和玩家位置绘制到同一投影。比赛裁决和定位记录继续使用 GCJ-02。覆盖玄武湖、九龙湖或四牌楼的区域可优先显示已打包的本地底图；网络失败时页面提供重试。

自定义房的工作台浏览器沿用授权 Cookie 请求 `GET /api/v2/organizer/workspace/rooms/:id/basemap/:z/:x/:y.pbf`。上游只接收公开瓦片编号，浏览器直接从工作台所在站点取图。版权信息在地图上可见。[地理数据来源与署名](https://openfreemap.org/)

使用 `python organizer-evidence/custom-map-browser.py --live --out <输出目录>` 可重跑上海自定义准备房的浏览器验收。普通 Chrome 从同源接口加载实际矢量瓦片，点击「添加模拟玩家」后，地图可见带「测试模拟」标签的新成员。[上海陆家嘴准备房实测截图](organizer-evidence/custom-lobby-map.png)

## 删除房间与无人在线清理

房间管理也在地图的「控场」菜单。房主或运营可点「删除当前房间」，核对房名、房号后确认。若确认期间换场或房间状态有更新，需要重新确认。进行中的比赛会结束并归档，投屏和该房间实时连接会关闭。若删除的是登录配对所用的房间，该配对会话也随之失效。

服务器按房间记录最后一次真人活动。玩家在该房间操作、连着实时地图的房主或运营、正在使用裁判台的授权裁判均可续期。连续两小时无人在线后，服务器在下一次清理时删除房间。清理每 30 秒巡检，活动记录按 10 秒窗口合并。模拟玩家、公开投屏和只浏览房间目录都不续期。首次上线时，已存在的房间从迁移时间开始计时；后续重启沿用数据库时间戳。

| 房间接口 | 权限与用法 |
| --- | --- |
| DELETE `/api/v2/organizer/workspace/rooms/:id` | 当前房主或运营，需工作台 Cookie、JSON 和 `X-Organizer-Request: 1`。传确认时地图快照的 `expectedVersion` 与 `expectedMatchId`（大厅为 null）。成功返回 `deleted: true`、`roomId`。 |
| GET `/api/v2/organizer/workspace/rooms/:id/history`、`/api/v2/organizer/workspace/rooms/:id/reports/:match` | 用有效工作台会话查看房间已归档场次。运营可查全场，房主按归档的房主身份授权。微信房主仍可通过原有比赛报告接口读取。 |

## 随时添加测试模拟玩家

未开局的房间也能补人。在组织者地图点击准备人数旁的「添加模拟玩家」，或在经典主持台的「开始活动」旁添加。新版小程序的房主可在「活动准备 → 成员」中添加。模拟人在场地内取得定位后会自动签到，并按房间的阵营分配进入本场。

房主或已授权的赛事运营在当前房间地图点 **控场 → 添加模拟玩家**。每点一次增加一人。准备时会自动定位和签到，活动中按服务端的补入规则分配阵营。暂停时可添加，已经结算的场次保持原赛果，新成员进入下一轮大厅。大厅满编时可为测试成员增加一席，每房玩家席位上限为 60。模拟成员会实际占位、参与目标计算和计分。

地图标记、找人名单、玩家详情和赛后成员列表使用服务端的 `simulated` 布尔值展示「测试模拟」。存量真人默认按普通玩家显示。预置演练成员也带有该标识。投屏继续只提供房间汇总。

| 方法和路径 | 权限 | 请求和响应 |
| --- | --- | --- |
| POST `/api/v2/organizer/workspace/rooms/:id/simulated-players` | 当前房主或授权运营的工作台 Cookie | `{"commandId":"<UUID>"}` → `{"playerId":"<UUID>","name":"…"}`。使用 JSON 和 `X-Organizer-Request: 1`，同一操作者在同一房间重试须沿用同一 UUID。 |
| POST `/api/v2/rooms/:id/simulated-players` | 微信小程序房主的 Bearer | 发送相同的 `commandId` 格式；仅当前房主可操作，小程序普通成员与场外裁判按原有权限查看成员。 |
| GET `/api/v2/organizer/workspace/rooms/:id` 与对应 WebSocket | 同上 | 成员带 `simulated`，位置、质量和状态随房间快照更新。 |

服务器能力 `organizerSimulatedPlayers=room-bots-v1` 表示支持此入口。模拟成员由服务端驱动，生产环境继续使用原来的微信身份认证。桌面浏览器验证可在隔离演练运行 `python organizer-evidence/simulated-players-browser.py http://127.0.0.1:4178`。

实测中，玄武湖房间从 20 人增至 21 人，九龙湖房间保持 10 人。新加入的「模拟玩家 01」自动上报了 5 个不同位置和 8 步，个人面板标明「模拟计步」。[查看实测截图](organizer-evidence/simulated-player.png)

## 2026-11-30 首次上线交接

[发布 PR #5](https://github.com/one-num-three/new_cat/pull/5) 已合入 `main`。首次发布的 Node 服务使用提交 `286e8ea5f632b572a37436d6f945d399a3b9db63`，生产目录为 `/opt/cat-mouse/release-20261130-organizer-286e8ea5f`。工作台入口已用外网 Chrome 验证，HTML、CSS、JavaScript 均为 200，输入框显示「一次性配对码」。

| 验收项 | 实测结果 |
| --- | --- |
| 发布版接口 | 本机组织者、既有裁判与补给 27/27 通过。本机 PostgreSQL 17.12 组织者接口 9/9 通过。 |
| 目标服务器 | 服务器隔离库和裁判集成检查 13/13 通过，生产备份已恢复到临时库验证。切换前进行中比赛为 0，切换到就绪耗时 2.63 秒，8 张既有业务表的留存行摘要一致。 |
| 公网网关 | HTTPS 地图、静态资产及就绪接口可读。匿名工作台目录和投屏均为 401。组织者 WS 的 Upgrade 请求已到达 Node 鉴权，匿名握手为 401。生产测试身份接口为 403，演练路径为 404。 |
| 服务器演练 | 独立实例通过已配对的浏览器订阅实时地图，收到 16 帧房间快照。房间切换 20 → 10 → 20 人，模拟扫码成功后，从被抓记录定位到抓捕点。 |
| 15 分钟演练 | 真实经过 903.604 秒。改规到所有 20 个玩家最长 977 ms，到主持地图 280 ms，到大屏 870 ms。弱定位 ±76 m 被过滤，保留的上次有效精度为 ±12 m。断线 30.391 秒后恢复，报告核账一致。 |
| 微信页面 | WCC 已编译 25 个 WXML，WCSC 已编译 34 个 WXSS。内部测试身份及模拟步数只用于演练。真实手机微信登录、运动授权和现场 GPS 仍需真机验收。 |

[脱敏发布回执](organizer-evidence/production-release.json) · [公网登录页截图](organizer-evidence/production-login.png) · [服务器模拟抓捕截图](organizer-evidence/server-practice-map.png) · [实时验证记录](organizer-evidence/map-live.json)

### 网关与回滚

服务器使用 `/etc/nginx/snippets/catmouse.conf`。除通用 HTTP 反代以外，保留玩家的 `/catmouse/api/v2/live`，并将 `/catmouse/api/v2/organizer/live` 精确转发到 `http://127.0.0.1:4000/api/v2/organizer/live`，传递 HTTP/1.1、Upgrade、Connection、原始 Host 和 HTTPS 协议。本仓库的 [Nginx 模板](../scripts/nginx-catmouse.conf) 含完整声明。该主机本次实际监听 443 的 Nginx master 以 HUP 平滑重载，生效前已通过 `nginx -t`。

私有运维回执位于 `/opt/cat-mouse/.stage-organizer-286e8ea5f/deployment.json`，保留 `backup`、`unitBackup`、`previous`、切换计数和健康结果。上版是 `/opt/cat-mouse/release-20261130-referee-supply`。需要回滚时先核对当前运行目录与活动中场次，使用该回执的 `unitBackup` 恢复 `catmouse-api.service`，执行 `systemctl daemon-reload`、`systemctl restart catmouse-api.service` 并核对 `/ready` 与上版能力。网关单独备份在同一暂存目录的 `nginx-before-organizer-ws-*.conf`。应用回滚保留 PostgreSQL 现场数据。

### 服务器模拟房

本次已启动独立的 `catmouse-organizer-rehearsal.service`，监听服务器 `127.0.0.1:4198`，使用内存数据库，90 分钟自动退出。交付电脑当前已连接 [服务器双房演练](http://127.0.0.1:4198/rehearsal/)。地点切换、弱定位、积分、扫码抓捕和道具操作均指向模拟房间。

模拟轨迹由每位玩家的独立行走状态生成。角色在可走区域选择短程目的地，逐步加速、转弯、短暂停留；猫会向附近的鼠靠近，鼠在近距离有机会避开。场地边界、水域、建筑、水渠和实体墙限制移动，公园开放地和校园空地可自由穿行。暂停和断线后的首次更新限制移动时间，已捕获的玩家停止行走。计步按实际模拟行程累计。正式玩家的轨迹使用服务端已接受的原始 GPS 采样。

在后端运行 `node --test v2/organizer-walking.test.js` 可重放固定种子的双房 10 分钟行走。每 5 秒取一点，统计距已登记道路或步道中心线超过 6 米的占比。该固定样本的玄武湖为 66%，九龙湖为 45%。套件同时核验停步、转弯、用地、位移连续性与断线恢复速度上限。

重新连接时，维护者可在有 SSH 权限的电脑运行以下命令，网页地址始终使用 `127.0.0.1:4198`，方便演练入口校验 Host。

```sh
ssh -N -L 127.0.0.1:4198:127.0.0.1:4198 <运维账号>@seu-link.fit
```

临时服务到期后，服务器管理员可按需重新启动。每次启动重新生成两场演练。

```sh
cd /opt/cat-mouse/organizer-rehearsal-current
systemd-run --collect --unit=catmouse-organizer-rehearsal \
  --property=User=catmouse --property=Group=catmouse \
  --property=NoNewPrivileges=yes --property=PrivateTmp=yes \
  --property=ProtectSystem=strict --property=ProtectHome=yes \
  --property=RuntimeMaxSec=5400 --property=WorkingDirectory="$PWD" \
  /usr/bin/node v2/organizer/map-rehearsal.cjs 4198
```

## 服务器接口

HTTPS 基址为 `https://seu-link.fit/catmouse`。表内路径均以该基址为起点。时间戳为 Unix 毫秒，坐标系为 GCJ-02。房间目录的 `id` 是 UUID，`code` 是玩家可读入场码，`matchId` 每轮更新。

| 方法和路径 | 身份 | 请求与返回 |
| --- | --- | --- |
| POST `/api/v2/rooms/:id/organizer/pair` | 微信 Bearer，房主或已授权裁判 | JSON 空对象 → `{code,expiresAt,role}`。同一主体的新码替换待用旧码。 |
| POST `/api/v2/rooms/:id/organizer/check-in` | 微信 Bearer | 场外裁判提交 `{nickname}`，房主批准后可配对。 |
| POST `/api/v2/staff/operator-pair` | 微信 Bearer，服务端显式配置的运营 UUID | 发放跨房间运营配对码。配置项 `ORGANIZER_OPERATOR_IDS`。 |
| POST `/api/v2/organizer/login`、`/logout` | 一次性码或工作台 Cookie | 登录体 `{code}`，退出体为空对象。登录返回角色与到期时间，发放 HttpOnly、SameSite=Strict 的 `catmouse_desk`。HTTPS 使用 Secure。有效期最长 8 小时，受原微信会话到期时间限制。 |
| GET `/api/v2/organizer/workspace` | 房主或指定运营 | 返回 `role,paired,rooms[]`。房主只见本人管理的房间。 |
| GET `/api/v2/organizer/workspace/rooms/:id` | 同上，逐房授权 | 房主配对电脑与运营工作台均返回 `mapScope=field`，可查看最新有效位置及采样时间。`quality` 含 `level,accuracy,at,accepted`。WebSocket 遵守相同规则。 |
| GET `/api/v2/organizer/workspace/rooms/:id/players/:player?match=<matchId>&after=<ms>` | 同上 | `points[],captures[],steps,item`。传末点的 `at` 续读轨迹。配对房主可查当前场次双方的轨迹和抓捕坐标。参赛期间仅可查本人道具状态。 |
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
- 定位卡独立展示在线状态和 GPS 质量。精度 ≤10 米为良好，≤25 米为一般，更大为较弱，超过 5 秒为过期。服务端接受微信报告的 0–150 米水平精度，包含 150 米。超过上限时地图保留最后有效点。玩家定位或网络中断后保留身份，计时继续。上表 15 分钟演练记录采用当时的旧门槛。
- PostgreSQL `events` 是裁决、抓捕与规则变更的时间线，`operation_commands` 去重，`match_results` 固化赛果。精确位置单独存储于 `match_track_points` 与 `match_capture_sites`，步数增量存储于 `match_steps`。轨迹、抓捕地和步数按已有七日窗口清理。大屏只从聚合白名单生成。

## 启动、验收与回滚

后端需要 Node.js 和 PostgreSQL，沿用现网的 `DATABASE_URL`、微信登录配置和反向代理。启动命令 `node v2/server.js`。部署内容包含 `shared/`、服务端 `v2/`、`v2/organizer/web/`、后端包锁；浏览器成品已提交。修改 Vue 后在 `organizer-ui` 执行 `npm ci` 和 `npm run build`。

检查 `GET /health`、`/ready`、`/api/version`。版本能力要求 `organizerMap=room-map-v1`、`organizerConsole=organizer-v1`、`refereeConsole=true`、`supplyZones=supply-v1`。线上 `/api/v2/organizer/entry` 的 `rehearsal` 应为 false。系统服务为 `catmouse-api.service`。发布前保存数据库和 systemd 单元，在隔离 PostgreSQL 库验证后切换版本目录；回滚时恢复该次留存的旧单元、执行 `systemctl daemon-reload` 并重启服务，然后复验旧版本健康。保留赛事数据库和新增的可兼容表。

功能回归运行 `node --test v2/organizer.test.js v2/referee-console.test.js`。浏览器回归入口为 `organizer-evidence/map-browser.py`，15 分钟双房实时时序证据位于 `organizer-evidence/map-live.json`，可通过 `npm run organizer:soak` 重跑。设备现场验收另需两台真实微信设备，用同一场次核对授权、实际定位误差及微信运动步数。
