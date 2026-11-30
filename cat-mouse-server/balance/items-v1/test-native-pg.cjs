'use strict';
// Starts a disposable loopback-only database. Takes the bin directory of a local PostgreSQL installation.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawnSync}=require('node:child_process'),{randomBytes}=require('node:crypto'),{Client}=require('pg');
const backend=path.resolve(__dirname,'../..'),toolDir=process.argv[2];
if(!toolDir)throw Error('Usage: node balance/items-v1/test-native-pg.cjs PATH_TO_POSTGRES_BIN [--load]');
function run(binary,args,options={}){
  const result=spawnSync(binary,args,{cwd:backend,windowsHide:true,encoding:'utf8',timeout:180000,...options});
  if(result.status!==0)throw Error(path.basename(binary)+' failed: '+(result.stderr||result.stdout||result.error?.message||result.status));
  return result.stdout;
}
const exe=name=>path.resolve(toolDir,name+(process.platform==='win32'?'.exe':''));
async function main(){
  const version=run(exe('postgres'),['--version']).trim();console.log(version);
  const listener=net.createServer();await new Promise((ok,fail)=>listener.once('error',fail).listen(0,'127.0.0.1',ok));
  const port=listener.address().port;await new Promise(ok=>listener.close(ok));
  const cleanup=process.argv.includes('--room-cleanup'),organizer=process.argv.includes('--organizer')||cleanup,dbName=organizer?'catmouse_organizertest':'catmouse_supplytest';
  const tmp=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(tmp,'catmouse-supply-pg-'));
  const cluster=path.join(root,'cluster'),account='supply_fixture',password=randomBytes(32).toString('base64url');
  const url=name=>'postgresql://'+account+'@127.0.0.1:'+port+'/'+name;
  const env={...process.env,PGPASSWORD:password};
  try{
    const setupPassword=path.join(root,'init-password');
    fs.writeFileSync(setupPassword,password+'\n',{mode:0o600,flag:'wx'});
    try{run(exe('initdb'),['-D',cluster,'-U',account,'-A','scram-sha-256','--no-locale','-E','UTF8','--pwfile='+setupPassword],{env});}
    finally{fs.unlinkSync(setupPassword);}
    // On Windows the detached postgres child can inherit pipe handles from pg_ctl.
    run(exe('pg_ctl'),['-D',cluster,'-l',path.join(root,'server.log'),'-o','-h 127.0.0.1 -p '+port,'-w','start'],{env,stdio:'ignore'});
    console.log('Disposable loopback cluster ready');
    const admin=new Client({host:'127.0.0.1',port,user:account,database:'postgres',password,connectionTimeoutMillis:5000});
    await admin.connect();
    try{
      await admin.query('CREATE DATABASE '+dbName);
      if(process.argv.includes('--load'))await admin.query('CREATE DATABASE catmouse_supply_loadtest');
    }finally{await admin.end();}
    const test=cleanup?'v2/room-idle.test.js':organizer?'v2/organizer.test.js':'v2/supply-flow.test.js';
    const databaseEnv=cleanup?'ROOM_IDLE_TEST_DATABASE_URL':organizer?'ORGANIZER_TEST_DATABASE_URL':'SUPPLY_TEST_DATABASE_URL';
    console.log(run(process.execPath,['--test',test],{env:{...env,[databaseEnv]:url(dbName)}}));
    if(process.argv.includes('--load'))console.log(run(process.execPath,['v2/load60.cjs','balance/items-v1/supply-native-load60.json'],{
      env:{...env,LOAD_DATABASE_URL:url('catmouse_supply_loadtest'),LOAD_ISOLATED_DB:'true',LOAD_SUPPLY_ZONES:'true'}}));
  }finally{
    if(fs.existsSync(path.join(cluster,'postmaster.pid')))run(exe('pg_ctl'),['-D',cluster,'-m','fast','-w','stop'],{env});
    if(path.dirname(root)===tmp&&path.basename(root).startsWith('catmouse-supply-pg-'))fs.rmSync(root,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
