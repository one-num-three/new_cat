"""Read only catmouse-api's journal. SMTP is independent of the request process."""
import datetime as dt
import hashlib
import json
import os
import re
import smtplib
import sqlite3
import ssl
import subprocess
import sys
import time
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr
from pathlib import Path

DAY = 86400
UUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', re.I)
ACTIONS = {'rooms':'创建房间','join':'加入房间','ready':'准备','start':'开局',
           'pause':'暂停','resume':'恢复','capture':'抓捕','location':'更新位置',
           'cancel':'取消','teams':'调整阵营','supply':'补给','settings':'房间设置',
           'wechat':'微信登录','tracks':'轨迹','replay':'新一轮','token':'动态码'}

def stamp(t):
    return dt.datetime.fromtimestamp(t,dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds')

def normalize(row,details):
    message=row.get('MESSAGE')
    if not isinstance(message,str):return
    rid=None
    try:
        obj=json.loads(message)
    except ValueError:
        obj={}
    if not isinstance(obj,dict):return
    if obj.get('error')=='INTERNAL' and UUID.fullmatch(str(obj.get('requestId',''))):
        safe=['INTERNAL']
        if obj.get('detailCode')=='VISION_UNAVAILABLE':safe.append('视野计算不可用')
        if obj.get('kind') in ('TypeError','ReferenceError'):safe.append(obj['kind'])
        if re.fullmatch(r'(?:service|server|visibility|rules|store|tracks|activity|supply-zones)\.js:\d{1,6}:\d{1,5}',str(obj.get('origin',''))):
            safe.append(obj['origin'])
        if len(details)>=2048:details.clear()
        details[obj['requestId'].lower()]=' · '.join(safe)
        return
    status=obj.get('status')
    if type(status) is int and 500<=status<600:
        kind='HTTP_'+str(status)
        route=str(obj.get('path','')).partition('?')[0]
        if route.startswith('/api/v2/rooms/') and route.count('/')==4:
            action='访问房间'
        else:
            action=ACTIONS.get(route.rsplit('/',1)[-1],'接口请求')
        candidate=obj.get('requestId')
        if isinstance(candidate,str) and UUID.fullmatch(candidate):rid=candidate.lower()
    elif message.startswith(('room clock error','clock error')):
        kind,action='CLOCK_FAILED','对局计时'
    elif message.startswith('startup failed'):
        kind,action='STARTUP_FAILED','服务启动'
    elif row.get('UNIT')=='catmouse-api.service' and 'Failed with result' in message:
        kind,action='PROCESS_FAILED','服务异常退出'
    else:
        return
    event_id=rid or hashlib.sha256(row['__CURSOR'].encode()).hexdigest()[:32]
    return (event_id,int(row['__REALTIME_TIMESTAMP'])//1000000,kind,action,rid,details.pop(rid,None))

def init(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, t INTEGER, code TEXT, action TEXT, rid TEXT, detail TEXT, sent INTEGER);
        CREATE INDEX IF NOT EXISTS time_index ON events(t);
        CREATE TABLE IF NOT EXISTS state(k TEXT PRIMARY KEY, v INTEGER);
    """)

def get(db,key,default=0):
    row=db.execute('SELECT v FROM state WHERE k=?',(key,)).fetchone()
    return row[0] if row else default

def put(db,key,value):
    db.execute('INSERT OR REPLACE INTO state VALUES (?,?)',(key,value))

def read_journal(db, now):
    # Overlap avoids boundary loss. Stable IDs prevent duplicates across restarts.
    start=max(now-7*DAY,min(get(db,'read',now-60)-20,now-20))
    args=['journalctl','--no-pager','-q','-u','catmouse-api.service','-o','json',
          '--since=@'+str(start),'--until=@'+str(now)]
    details={}
    with db, subprocess.Popen(args,stdout=subprocess.PIPE,text=True,encoding='utf8') as proc:
        for line in proc.stdout:
            event=normalize(json.loads(line),details)
            if event:db.execute('INSERT OR IGNORE INTO events VALUES(?,?,?,?,?,?,NULL)',event)
        if proc.wait()!=0:raise RuntimeError('journal unavailable')
        put(db,'read',now)
        db.execute('DELETE FROM events WHERE t<?',(now-7*DAY,))
        db.execute('DELETE FROM events WHERE rowid IN (SELECT rowid FROM events ORDER BY t DESC,rowid DESC LIMIT -1 OFFSET 50000)')

def export(db,root):
    tmp=root/'events.pending'
    with tmp.open('w',encoding='utf8') as f:
        for i,t,code,action,rid,detail,sent in db.execute('SELECT * FROM events ORDER BY t DESC,rowid DESC LIMIT 2000'):
            data=dict(schema=1,service='catmouse-api',eventId=i,time=stamp(t),code=code,
                      action=action,requestId=rid,detail=detail,smtpAcceptedAt=stamp(sent) if sent else None)
            f.write(json.dumps(data,ensure_ascii=False)+'\n')
    tmp.chmod(0o640)
    tmp.replace(root/'events.jsonl')

def mail(subject,body):
    cfg=json.loads((Path(os.environ['CREDENTIALS_DIRECTORY'])/'smtp').read_text())
    sender=parseaddr(cfg['SMTP_FROM'])[1]
    recipient=cfg['recipient']
    if cfg['SMTP_HOST']!='smtpdm.aliyun.com' or int(cfg['SMTP_PORT'])!=465:
        raise ValueError('unsupported transport')
    if any(not re.fullmatch(r'[\w.+-]+@[\w.-]+',addr,re.ASCII) for addr in (sender,recipient)):
        raise ValueError('invalid address')
    m=EmailMessage()
    m['Subject']='[猫鼠行动 · 122] '+subject
    m['From']=sender
    m['To']=recipient
    m['Date']=formatdate(localtime=True)
    m['Message-ID']=make_msgid(domain=sender.split('@')[1])
    m.set_content(body)
    client=smtplib.SMTP_SSL(cfg['SMTP_HOST'],465,timeout=12,context=ssl.create_default_context())
    try:
        client.login(cfg['SMTP_USER'],cfg['SMTP_PASSWORD'])
        if client.send_message(m,from_addr=sender,to_addrs=[recipient]):raise RuntimeError('recipient refused')
    finally:
        client.close()
    print('smtp_accepted',m['Message-ID'],flush=True)

def deliver(db,now,send):
    if now<get(db,'next'):return
    groups=db.execute('SELECT code,action,count(*),min(t),max(t) FROM events WHERE sent IS NULL GROUP BY code,action ORDER BY count(*) DESC').fetchall()
    if not groups:return
    count=sum(g[2] for g in groups)
    lines=['猫鼠 API 收到 '+str(count)+' 条异常记录。时间为北京时间。','']
    for code,action,n,first,last in groups[:12]:
        row=db.execute('SELECT rid,id,detail FROM events WHERE sent IS NULL AND code=? AND action=? ORDER BY t DESC,rowid DESC LIMIT 1',(code,action)).fetchone()
        lines += [f'{action} · {code} · {n} 次',stamp(first)+' 至 '+stamp(last),
                  '最近请求追踪码 '+row[0] if row[0] else '事件编号 '+row[1]+'（没有请求追踪码）',row[2] or '','']
    if len(groups)>12:lines.append('其余类别请查看服务器事件记录。')
    lines.append('在服务器 catmouse-api 日志中按追踪码或时间查详情。')
    lines.append('脱敏事件文件 /var/lib/catmouse-alerts/events.jsonl')
    try:
        send(groups[0][1]+'异常 · 共 '+str(count)+' 条','\n'.join(lines))
    except Exception:
        with db:
            failures=min(7,get(db,'failures')+1)
            put(db,'failures',failures)
            put(db,'next',now+min(3600,60*2**(failures-1)))
        raise
    with db:
        db.execute('UPDATE events SET sent=? WHERE sent IS NULL',(now,))
        put(db,'failures',0)
        put(db,'next',now+600)

def run():
    os.umask(0o077)
    if sys.argv[1:]==['--test']:
        mail('测试邮件 · 无需处理',
             '这封邮件用于确认猫鼠 API 的异常通知通道，没有触发线上故障。\n'
             '真实告警会列出异常操作、时间、次数和可用的请求追踪码。\n'+stamp(time.time()))
        return
    root=Path(os.environ['STATE_DIRECTORY'])
    db=sqlite3.connect(root/'queue.sqlite')
    try:
        init(db)
        now=int(time.time())
        read_journal(db,now)
        try:deliver(db,now,mail)
        finally:export(db,root)
    finally:db.close()

if __name__=='__main__':
    try:run()
    except Exception as exc:
        # Never log provider responses, SMTP arguments or the raw journal.
        print('alert_failed',type(exc).__name__,getattr(exc,'smtp_code',''),file=sys.stderr)
        sys.exit(1)
