'use strict';

// Export the mini-program entry for the loopback rehearsal. Only this generated
// project uses test identities. The maintained pilot config stays in its source.
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../../..'), output=path.join(root,'output','organizer-local-mini');
const port=Number(process.argv[2]||4178);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid port');
fs.mkdirSync(output,{recursive:true});
const files=['app.js','app.json','app.wxss','sitemap.json','assets','components','pages','utils','campus3d','field-editor','room-tools','venue-maps','venue-xuanwu'];
for(const file of files)fs.cpSync(path.join(root,file),path.join(output,file),{recursive:true});
const project=JSON.parse(fs.readFileSync(path.join(root,'project.config.json'),'utf8'));
project.appid='touristappid';
project.projectname='猫鼠行动-组织者本机演练';
project.setting={...project.setting,urlCheck:false};
fs.writeFileSync(path.join(output,'project.config.json'),JSON.stringify(project,null,2)+'\n');
const config={mode:'local',baseUrl:'http://127.0.0.1:'+port,wsUrl:'ws://127.0.0.1:'+port,cloudEnv:'',cloudService:'',localTestIdentities:true};
fs.writeFileSync(path.join(output,'utils','config.js'),'module.exports = '+JSON.stringify(config,null,2)+';\n');
console.log('微信开发者工具导入 '+output);
