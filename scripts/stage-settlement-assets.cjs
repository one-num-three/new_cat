'use strict';
// Prepare public artwork only; keep originals and never overwrite a different file.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),manifest=require('./settlement-assets-manifest.json');
const out=path.join(root,'output','settlement-static-v1');fs.mkdirSync(out,{recursive:true});
for(const f of manifest.files){
  if(!/^[a-z0-9-]+\.png$/.test(f.name))throw Error('Invalid asset name');
  const bytes=fs.readFileSync(path.join(root,'assets','sdv-v1',f.name));
  if(bytes.length!==f.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==f.sha256)throw Error('Original artwork differs: '+f.name);
  const dest=path.join(out,f.name);
  if(fs.existsSync(dest)&&!fs.readFileSync(dest).equals(bytes))throw Error('Existing staged artwork differs: '+f.name);
  if(!fs.existsSync(dest))fs.writeFileSync(dest,bytes,{flag:'wx'});
}
const dest=path.join(out,'manifest.json');
if(fs.existsSync(dest)&&JSON.stringify(JSON.parse(fs.readFileSync(dest,'utf8')))!==JSON.stringify(manifest))throw Error('Existing staged manifest differs');
if(!fs.existsSync(dest))fs.writeFileSync(dest,JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
console.log('Prepared '+manifest.files.length+' verified public artwork files at '+out);
