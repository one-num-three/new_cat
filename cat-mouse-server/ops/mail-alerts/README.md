# 猫鼠 API 邮件告警

122 的 catmouse-alerts.timer 每分钟启动一次独立进程。它只查询 catmouse-api.service 的日志，记录 HTTP 5xx、计时异常、启动失败及 systemd 标记的进程失败。它不检查手机本地错误、HTTP 4xx、Nginx 自身错误或整机宕机。业务服务不依赖邮件服务。

## 发送与重试

首次检查默认回看约 80 秒。检测到异常即尝试发送。成功后 10 分钟内的新事件合并为下一封，按操作和状态码分组，最多展开 12 组。每组给出最近一次可用的追踪码，能关联到的异常类别和文件行号也会显示。收件地址只保存在服务器的加密配置中。

SMTP 确认接受后标记已发送，不能据此确认进了收件箱。失败时由定时器自动重试，退避从 1 分钟到最多 1 小时。发生网络中断或进程在邮件接受后、写入状态前终止时仍可能重复发送。暂存上限为 7 天或最近 50,000 条事件，包含未发送事件。只能补读系统日志中尚未轮转清除的记录。

## Agent 接入

只读文件 `/var/lib/catmouse-alerts/events.jsonl`。每分钟原子替换，最新在前，最多 2,000 条。没有异常时为空。每次重新打开文件读取，按 eventId 去重。不要只跟随旧文件句柄。字段包括 schema、service、time（UTC+8）、code、action、detail、requestId 和 smtpAcceptedAt。没有请求的异常以事件编号和时间定位。

给独立的 Agent 进程配置附加组 catmouse-alerts 即可读取该文件。不要让 Agent 使用告警账户、root 或 systemd-journal 组。发件凭据和 SQLite 队列不对附加组开放。先做只读分析，任何修复、重启或部署另行授权。

## 运维

```sh
systemctl status catmouse-alerts.timer
journalctl -u catmouse-alerts.service -n 40 --no-pager
cd /opt/catmouse-alerts && python3 -B test_alerts.py
```

收到追踪码后，管理员可使用完整 UUID 搜索 catmouse-api 的 journal。告警服务没有权限修改业务服务。停止定时检查可执行 `systemctl disable --now catmouse-alerts.timer`，已有记录会保留。

共用发件邮箱通过阿里云 SMTP 465 端口发送，验证 TLS 证书。更换共用邮箱密码后，管理员需在 122 以 root 运行 `python3 -IB /opt/catmouse-alerts/configure.py 收件邮箱地址`，将最后一个参数替换成已批准的 QQ 收件邮箱。下次运行自动读取新配置。此命令从 pingshixi 的配置选取 SMTP 项，使用 systemd 的本机密钥加密，写入 /etc/catmouse-alerts/smtp.cred。它不能防护拥有服务器 root 权限的用户或整机磁盘泄露。不要把配置或密钥复制进仓库。
