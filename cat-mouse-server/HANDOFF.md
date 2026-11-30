# 猫鼠行动接手指南

## 当前集成主线

日常开发从 `main` 开始。首页、房间、比赛和设置沿用同事版的页面，原生、美术与九龙湖 3D 地图共用服务端视野。参赛房主能够为自己或他人改队、恢复出局成员，参赛手机按本队视野显示。配对电脑的地图和轨迹按房间授权，可查看本场双方。房主在手机退赛转为场外裁判后也可查看全场。 [合并版本与验证](../RELEASE.md) · [组织者接口与地图](ORGANIZER-HANDOFF.md)

## 步行补给功能分支发布记录

`codex/feature-supply-zones` 的运行提交 `2e93c70` 已同时部署到 122 并上传微信 `0.6.4`。用户已在微信公众平台确认该版本标为体验版。122 公网 `/catmouse/api/version` 中 `capabilities.supplyZones` 为 `supply-v1`。本地启动方法见下文，检出此功能时把示例中的分支名换成 `codex/feature-supply-zones`。一猫一鼠可验证同点领取和隐身，标准试点继续使用 8 人场。 [现场设置和三级道具](balance/items-v1/SUPPLY.md) · [数据库、安全与负载验证](balance/items-v1/SUPPLY-VERIFICATION.md) · [上线核对](../RELEASE.md)

## 上一轮共享视野版本（2026-11-29）

- GitHub 仓库 `one-num-three/new_cat`，维护分支 `codex/general-native-map`。本机导入微信开发者工具的目录是 `D:\cat-mouse-miniprogram\wechat-current`，其他机器导入各自检出的仓库根目录。
- 2026-11-29 的前后端发布源码均来自 `fed8a3ca489e173d92c1be0063da5677d0ba2d98`。后端接口版本为 `0.6.1`，最新试点规则为 `pilot-0.5`，微信端已上传开发版 `0.6.3`。 [源码提交](https://github.com/one-num-three/new_cat/commit/fed8a3ca489e173d92c1be0063da5677d0ba2d98) · [公网版本](https://seu-link.fit/catmouse/api/version)
- 开发版与现场试点使用同一提交的前后端。对局开局时固定规则版本，验证 `pilot-0.5` 时从准备页开始新一轮。

## 检出工程

使用 Git 和 Node.js 22。以下 PowerShell 命令检出小程序运行资源、后端和接手文档。

```powershell
git clone --filter=blob:none --no-checkout --single-branch --branch main https://github.com/one-num-three/new_cat.git new_cat
Set-Location new_cat
git sparse-checkout set --no-cone '/.gitattributes' '/.gitignore' '/app.js' '/app.json' '/app.wxss' '/project.config.json' '/sitemap.json' '/assets/' '/pages/' '/components/' '/utils/' '/campus3d/' '/field-editor/' '/room-tools/' '/venue-maps/' '/venue-xuanwu/' '/cat-mouse-server/' '/scripts/check-package-budget.cjs' '/README.md' '/RELEASE.md' '/WORK_LOG.md'
git checkout main
```

微信项目入口是根目录的 `project.config.json`，页面和分包登记在 `app.json`。`campus3d/` 是小程序用的运行分包，原始设计和硬件另存于 `design/` 与 `hardware/`。历史素材测试需要额外检出对应素材。

## 本地启动后端

从仓库根目录开始，在单独的 PowerShell 窗口运行。此例用本机 PGlite 文件库和本地测试会话。

```powershell
Set-Location cat-mouse-server
npm ci
Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
$env:HOST = '127.0.0.1'
$env:PORT = '4000'
$env:DATA_DIR = './data'
$env:NODE_ENV = 'test'
$env:ENABLE_LOCAL_TEST_IDENTITIES = 'true'
npm start
```

在另一个窗口检查接口。`/health` 应返回 `ok: true`，`/ready` 应返回 `ready: true`。当前实现的 `/api/version` 应报告 `rulesVersion: pilot-0.5` 和 `capabilities.rangeVision: range-team-v1`。

```powershell
Invoke-RestMethod 'http://127.0.0.1:4000/health'
Invoke-RestMethod 'http://127.0.0.1:4000/ready'
Invoke-RestMethod 'http://127.0.0.1:4000/api/version'
```

`npm start` 进入 `v2/server.js`。配置从进程环境读取，变量示例见 [`.env.example`](.env.example)。测试身份需同时设置上述两个环境变量，且绑定本机回环地址。生产使用 `NODE_ENV=production`、`DATABASE_URL`、`WECHAT_APP_ID` 和 `WECHAT_APP_SECRET`。凭据经授权渠道交接，版本记录只保存脱敏结果。

## 微信端调试

1. 微信开发者工具导入仓库根目录，使用已有 AppID 和有权限的微信账号。首页「界面调试台」可查看开发版的静态样例状态。正常建房、加入和追逐从首页业务入口触发。
2. 工程默认连 `https://seu-link.fit/catmouse` 和对应 WSS，使用 `wx.login`。要在本机模拟器联调，在个人工作副本中临时修改 `utils/config.js` 的 `baseUrl` 为 `http://127.0.0.1:4000`、`wsUrl` 为 `ws://127.0.0.1:4000`、`localTestIdentities` 为 `true`。切换环境时清理开发工具缓存中的 `v2Token`、`v2UserId` 和 `v2RoomId`，然后重新编译并进入。提交或上传配套版本前恢复公网配置与真实登录。
3. 微信真机用同一提交的预览码或对应体验版。几台手机都先打开同一份包，再用同一个房间码汇合。体验成员和上传权限由小程序管理员配置。正式发布走独立的微信审核流程。

## 改规则时从这里找

| 改动 | 源码 |
| --- | --- |
| 开局规则版本、视距和时间 | [`v2/rules.js`](v2/rules.js)，`nextRoundRules()`、`visionFor()` |
| 同队发现、圆形线索、有效观察者 | [`v2/visibility.js`](v2/visibility.js)，`rangeSight()` |
| 房间、对局、定位新鲜度和逐人快照 | [`v2/service.js`](v2/service.js)，`start()`、`location()`、`fresh()`、`view()` |
| REST、会话、原生 WebSocket 与数据库 | [`v2/server.js`](v2/server.js)、[`v2/store.js`](v2/store.js) |
| 地图、设置、重连与快照顺序 | [`pages/map/`](../pages/map/)、[`room-tools/pages/settings/`](../room-tools/pages/settings/)、[`utils/room-live.js`](../utils/room-live.js)、[`utils/snapshot-v2.js`](../utils/snapshot-v2.js) |

`rules.vision` 是房间规则，`match.vision` 是已开局对局的规则。`pilot-0.5` 的 `teamShare` 由规则开启，`settings.mouseTeamVision` 供历史版本兼容。HTTP 与 WebSocket 共用服务端 `view()`，客户端渲染 `visiblePositions` 和 `intel`。圆形线索只带圆心、半径和过期时间。近距振动由本人的 `nearbyCat` 驱动，队友发现的远处猫只出现在地图。最新位置仅在服务进程内存，超过 5 秒停止作为有效位置，恢复对局时重新采集。

## 验证共享视野

从后端目录运行以下测试。第一个命令以四人对局跑实际本机 HTTP 和 WebSocket，使用临时 PGlite 和虚拟时钟。

```powershell
node --test v2/range-vision.test.js
node --test v2/client.test.js v2/map-first.test.js
Set-Location ..
node scripts/check-package-budget.cjs
```

现场用 2 猫 2 鼠开一局，建议四台手机全程留在对局页。按以下步骤记录各客户端画面。

| 步骤 | 预期 |
| --- | --- |
| 开局后的前 60 秒 | 两只猫都看不到鼠点或圆。任一只鼠看到 200 米内的猫，鼠队两台都显示该猫。 |
| 两只猫都离同一只鼠超过 300 米且都有有效定位 | 两只猫看到覆盖该鼠的同一个圆。圆半径 80 米，生成时随机偏心 25–55 米。 |
| 一只猫进入 300 米，另一只保持远处 | 猫队两端都从圆切换成鼠的精准点。最后一只猫离开 300 米后，满足各猫离该鼠超过 200 米与定位条件才恢复圆。 |
| 关闭一台手机网络再恢复，随后抓捕并结束 | 重连回同一身份和对局并收到当前授权快照。被捕者只看公开状态。赛后开新一轮得到新 `matchId`。 |

代码发布回归记录为本地 112 项通过，122 隔离 PostgreSQL 的视野测试 5 项与备份恢复通过。微信开发版上传包主包为 1,087,565 字节。现场多机 GPS、锁屏后台定位和实际相机扫码需用真机分别记录。

接手指南编写时，已在独立目录从锁文件安装依赖并启动本机 PGlite 文件库。指南列出的视野、客户端和地图回归 27 项通过，包体检查通过。

## 发布和恢复

1. 先固定准备发布的 Git 提交。后端产物取同一提交的 `cat-mouse-server/v2/`、`shared/` 和依赖锁，微信上传也从这个提交构建。
2. 先用隔离 PostgreSQL 跑视野专项和备份恢复，再核对生产无进行中或暂停的对局。备份数据库和 systemd 单元配置，准备独立发布目录。
3. 切换 `catmouse-api.service` 后，验证 `/health`、`/ready`、`/api/version`、`/api/v2/maps` 与公网 HTTPS。生产测试身份入口预期 403，匿名房间快照预期 401。核对规则能力和历史数据摘要后再上传配套微信开发版。
4. 切换异常时按已有单元备份和上一发布目录恢复服务，再验证健康和数据。生产已经产生新规则对局时，先在隔离库核验旧版本读取这些状态的兼容性。数据库恢复先在独立库验证。

[发布与试点记录](../RELEASE.md) · [逐轮工作日志](../WORK_LOG.md) · [后端规则说明](README.md)
