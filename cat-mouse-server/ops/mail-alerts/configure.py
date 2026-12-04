"""Run as root on 122 only. Keep the shared SMTP subset encrypted outside both apps."""
import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

def configure(recipient):
    if not re.fullmatch(r'\d+@qq\.com',recipient,re.ASCII):raise ValueError()
    keys={'SMTP_USER','SMTP_HOST','SMTP_PORT','SMTP_PASSWORD','SMTP_FROM'}
    config={}
    with open('/opt/pingshixi/.env',encoding='utf-8') as env:
        for line in env:
            k,_,v=line.strip().partition('=')
            if k in keys:
                v=v.strip()
                if v.startswith(("'",'"')):v,=shlex.split(v)
                config[k]=v
    if set(config)!=keys or not all(config.values()) or config['SMTP_HOST']!='smtpdm.aliyun.com' or config['SMTP_PORT']!='465':
        raise ValueError()
    config['recipient']=recipient
    os.umask(0o077)
    dest=Path('/etc/catmouse-alerts')
    dest.mkdir(mode=0o700,exist_ok=True)
    tmp=dest/'smtp.new'
    subprocess.run(['systemd-creds','encrypt','--with-key=host','--name=smtp','-',str(tmp)],
                   input=json.dumps(config).encode(),check=True)
    tmp.chmod(0o600)
    tmp.replace(dest/'smtp.cred')

if __name__=='__main__':
    try:configure(sys.argv[1])
    except Exception as e:sys.exit('configuration failed: '+type(e).__name__)
