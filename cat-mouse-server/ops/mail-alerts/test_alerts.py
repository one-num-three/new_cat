import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4
import alerts as a

def entry(message,**extra):
    return dict(MESSAGE=json.dumps(message) if isinstance(message,dict) else message,
                __CURSOR='fixture',__REALTIME_TIMESTAMP='1700000000000000',**extra)

class Alerts(unittest.TestCase):
    def test_private_fields_and_trace(self):
        rid=str(uuid4()); details={}
        self.assertIsNone(a.normalize(entry(dict(error='INTERNAL',requestId=rid,kind='TypeError',
            origin='service.js:657:33',detailCode='VISION_UNAVAILABLE',message='SECRET')),details))
        event=a.normalize(entry(dict(status=500,path='/api/v2/rooms/SECRET/start?lat=SECRET',
                                   requestId=rid,location='SECRET')),details)
        self.assertEqual(event[2:5],('HTTP_500','开局',rid))
        self.assertIn('service.js:657:33',event[5])
        self.assertNotIn('SECRET',str(event))
        for status in [200,400,401,403,404,429]:
            self.assertIsNone(a.normalize(entry({'status':status}),{}))
    def test_background_faults(self):
        for label in ['room clock error','startup failed','Failed with result']:
            row=entry(label+' SECRET',UNIT='catmouse-api.service')
            event=a.normalize(row,{})
            self.assertNotIn('SECRET',str(event))
            self.assertIsNone(event[4])
            self.assertEqual(event,a.normalize(row,{}))
    def test_burst_retry_restart_and_feed(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);db=sqlite3.connect(root/'q')
            a.init(db);seen=[]
            send=lambda s,b:seen.append((s,b))
            def add():
                val=a.normalize(entry(dict(status=500,path='/api/v2/rooms/SECRET/start',requestId=str(uuid4()))),{})
                db.executemany('INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?,NULL)',[val,val])
                db.commit()
            for _ in range(16):add()
            def fail(*args):raise OSError()
            with self.assertRaises(OSError):a.deliver(db,100,fail)
            db.close();db=sqlite3.connect(root/'q')
            a.deliver(db,159,send);self.assertFalse(seen)
            a.deliver(db,160,send);self.assertEqual(len(seen),1)
            self.assertIn('16 次',seen[0][1])
            add();a.deliver(db,759,send);self.assertEqual(len(seen),1)
            a.deliver(db,760,send);a.deliver(db,2500,send)
            self.assertEqual(len(seen),2)
            a.export(db,root)
            lines=(root/'events.jsonl').read_text('utf8').splitlines()
            self.assertEqual(len(lines),17)
            self.assertNotIn('SECRET',str(lines))
            self.assertTrue(all(json.loads(x)['smtpAcceptedAt'] for x in lines))
            db.close()
if __name__=='__main__':unittest.main()
