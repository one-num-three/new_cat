# 猫鼠行动服务端

[接手指南](HANDOFF.md)包含当前维护分支、本地启动、前端联调、视野代码入口和真机验收步骤。

单进程 Express + 原生 WebSocket。`npm start` 启动 `v2/server.js`；旧 `server.js` 只供追溯审计，不再接管服务。环境变量见 `.env.example`，本地运行和试点说明见仓库根目录 `README.md` 与 `RELEASE.md`。

本地默认用持久化 PGlite；生产用 `DATABASE_URL` 连接 PostgreSQL。`/health` 检查进程，`/ready` 检查数据库查询。测试身份仅在 `NODE_ENV=test` 与 `ENABLE_LOCAL_TEST_IDENTITIES=true` 同时设置时可创建；真实微信登录需要服务端持有 AppID 与密钥。

主要接口：`POST /api/v2/session/{test,wechat}`、`POST /api/v2/rooms`、`POST /api/v2/rooms/:id/join`、`GET /api/v2/rooms/:id`、`POST /api/v2/rooms/:id/{location,ready,start,token,capture,pause,resume,cancel,leave}`、`GET /api/v2/matches/:id/result`。所有房间接口使用 `Authorization: Bearer <session token>`；WebSocket 握手也使用该请求头。`capture` 需要 UUID `commandId`、`matchId` 和扫码 token。

本地回归：`npm test`。PGlite 与 PostgreSQL 共用 SQL 和事务路径，但仍须在目标 PostgreSQL 上做部署验证。

## 个人轨迹海报

为后端申请高德「Web 服务」Key，设置服务环境变量 `AMAP_WEB_SERVICE_KEY` 并重启服务。如果启用 IP 白名单，填入后端的公网出口 IP。高德返回 10009 时检查 Key 的服务平台。未配置高德的部署可用 `TENCENT_MAP_KEY`。接口 `POST /api/v2/matches/:id/poster-map` 验证会话和本人轨迹权限，按中心点与缩放级别取 800 × 800 静态图，并返回 `provider` 标识。个人轨迹在手机绘制。[高德静态地图](https://lbs.amap.com/api/webservice/guide/api/staticmaps) · [腾讯静态图](https://lbs.qq.com/service/staticV2/staticGuide/staticDoc)

普通、像素、3D 对局的个人海报均使用服务端选定的静态图。高德版按 941 × 1672 像素的模板原尺寸导出。地图等比铺满宽度并置于标题与统计卡下方，原图署名和审图号一起绘在海报左下角最上层。缺少 Key 或取图失败时显示原因，CSV 与 GeoJSON 可独立导出。从「近期活动」进入有定位记录的已结束对局，可核对地图、起终点与署名，再测试保存与转发。

## 试点规则 pilot-0.5

- 猫队和鼠队各自共享精准视野。追逐时，任何一只猫看到 300 米内的鼠，全体在场猫都收到该点位。鼠全程共享任何一名队友在 200 米内看到的猫。近距提醒按本人的位置触发。
- 开局 60 秒猫端没有鼠的位置或线索。追逐时，猫队无人看到某只鼠的精准点，且确认该鼠离所有在场猫都超过 200 米，猫队才收到同一个圆。任一猫重新发现该鼠后，全队切回精准点。
- 只有在场队友的新鲜位置能触发共享。暂停、结束或退出时停发相应视野，已出局或尚未入场的成员也没有共享视野。在场猫的定位缺失时暂时隐藏圆。圆的 80 米半径和偏移策略沿用上一版。

## 历史试点规则 pilot-0.4

- 新开的每一轮有 60 秒躲藏和 6 分钟追逐。躲藏时，猫端没有任何鼠位置或线索。鼠全程可看到自己半径 200 米内的猫。
- 追逐时，猫看到自己半径 300 米内的鼠。更远的鼠须离每只在场猫都超过 200 米，猫端才收到圆形线索。在场猫定位不新鲜时隐藏线索，恢复定位后重新判断。
- 线索半径 80 米，生成时圆心从采样位置随机偏移 25–55 米。同一只鼠的圆心对所有有权查看的猫一致。每 30 秒或鼠跑出原圆后，用新的有效样本重新生成。定位失效时隐藏线索。客户端收到圆心、半径和过期时间。
- 已按此历史版本开局的对局继续使用个人距离视野。目前没有道具修改视距的入口。

## 安全回归范围

- 服务端从 Bearer 会话确定身份，并检查房间成员资格。HTTP 和原生 WebSocket 都调用同一份按观看者裁剪的状态投影。验证匿名和房外身份无法读取，尝试改成旧共享模式会被拒绝。
- 检查两队距离的边界，以及躲藏截止前后、暂停、出局、退出、结束、定位过期和断线重连。圆形线索只包含展示所需的数据。在定位写入通过事务提交前，快照不使用该样本。
- 距离按服务端收到的有效定位样本计算。真机 GPS 误差、弱网、生产 PostgreSQL 和公网反代需单独验证。

视野专项运行 `node --test v2/range-vision.test.js`。测试启动临时内存数据库和本机回环端口，可验证 HTTP、WebSocket 和多人状态同步。
