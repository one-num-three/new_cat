const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib'),crypto=require('node:crypto');
const markers=require('../../utils/map-markers');
const root=path.resolve(__dirname,'../..');
// Decode the alpha of shipped RGBA PNGs without an image-library test dependency.
function rgba(bytes){
 assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
 const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20),chunks=[];
 assert.equal(bytes[24],8);assert.equal(bytes[25],6);assert.equal(bytes[28],0);
 for(let pos=8;pos<bytes.length;){const size=bytes.readUInt32BE(pos);if(bytes.toString('ascii',pos+4,pos+8)==='IDAT')chunks.push(bytes.subarray(pos+8,pos+8+size));pos+=size+12;}
 const raw=zlib.inflateSync(Buffer.concat(chunks)),stride=width*4,out=Buffer.alloc(stride*height);assert.equal(raw.length,(stride+1)*height);
 const paeth=(a,b,c)=>{const p=a+b-c,x=Math.abs(p-a),y=Math.abs(p-b),z=Math.abs(p-c);return x<=y&&x<=z?a:y<=z?b:c;};
 for(let y=0;y<height;y++){const filter=raw[y*(stride+1)];assert.ok(filter<=4);for(let x=0;x<stride;x++){const i=y*stride+x,a=x>=4?out[i-4]:0,b=y?out[i-stride]:0,c=y&&x>=4?out[i-stride-4]:0;out[i]=(raw[y*(stride+1)+1+x]+[0,a,b,Math.floor((a+b)/2),paeth(a,b,c)][filter])&255;}}
 return {width,height,data:out};
}

test('compact self markers share a centred, zoom-independent hit area with only the known course rotated',()=>{
 const board=markers.board, point=board.guidePoint({lat:32,lng:118,accuracy:4},'我');
 const images=['fix','fix-course','fix-weak','fix-out','fix-cloak'];
 for(const name of images){
  const im=rgba(fs.readFileSync(path.join(root,'assets/board-pieces',name+'.png')));
  assert.equal(im.width,132);assert.equal(im.height,132);
  const cx=im.width/2,cy=im.height/2;
  assert.equal(im.data[(cy*im.width+cx)*4+3],255);
  let x1=im.width,y1=im.height,x2=0,y2=0;
  for(let y=0;y<im.height;y++)for(let x=0;x<im.width;x++)if(im.data[(y*im.width+x)*4+3]){
   x1=Math.min(x1,x);y1=Math.min(y1,y);x2=Math.max(x2,x);y2=Math.max(y2,y);
  }
  assert.equal((x2-x1+1)/3,18);
  assert.equal((y2-y1+1)/3,name==='fix-course'?26:18);
 }
 for(const scale of [3,17,20]){
  const [m]=board.native([point],scale,0).markers;
  assert.equal(m.iconPath,'/assets/board-pieces/fix.png');assert.equal(m.width,44);assert.equal(m.height,44);
  assert.deepEqual(m.anchor,{x:.5,y:.5});assert.equal(m.label,undefined);
  assert.deepEqual(board.native([point],scale,1000).markers,[m]);
 }
 point.piece.heading=73;
 assert.equal(board.native([point],17,0).markers[0].rotate,73);
 for(const scale of [.5,1,4]){
  const [p]=board.layout([{...point,x:100,y:100,headingTip:{x:110,y:100}}],scale);
  assert.equal(p.rotation,90);assert.equal(p.left,-22);assert.equal(p.top,-22);
  assert.equal(p.sprite,'/assets/board-pieces/fix-course.png');
 }
 for(const state of ['weak','out']){
  point.piece.state=state;
  const [p]=board.native([point],17,0).markers;
  assert.equal(p.rotate,0);assert.equal(p.iconPath,'/assets/board-pieces/fix-'+state+'.png');
 }
 assert.equal(board.guidePoint({accuracy:35},'我').piece.state,'weak');
 const view={godView:true,serverTime:10,match:{phase:'CHASING',myStatus:'captured',myRole:'mouse',capturedSpectate:true},
  roster:[],allPositions:[{id:'me',role:'mouse',status:'captured',lat:32,lng:118}]};
 const spectator=board.scene(view,'me').points;
 assert.equal(spectator.length,1);
 assert.equal(board.native(spectator,17,10).markers[0].iconPath,'/assets/board-pieces/fix-out.png');
});
test('generated runtime sprites retain true alpha, visible tips and locked source hashes',()=>{
 const designDir=process.env.CAT_MOUSE_DESIGN_DIR ||
   [path.join(root,'design'),path.resolve(root,'../design')].find(dir=>fs.existsSync(path.join(dir,'2026-10-16/map-markers-v2/manifest.json')));
 assert.ok(designDir,'Set CAT_MOUSE_DESIGN_DIR to the original design directory in a sparse checkout');
 const bundle=path.join(designDir,'2026-10-16/map-markers-v2');
 const manifestText=fs.readFileSync(path.join(bundle,'manifest.json'),'utf8').replace(/\r\n/g,'\n');
 assert.equal(crypto.createHash('sha256').update(manifestText).digest('hex'),'577020de3d0e140f3d74cee72b9d960d0acbb5004dfc4f129cb2fad7a317c896','use the original v2 marker manifest');
 const manifest=JSON.parse(manifestText);let total=0;
 for(const entry of manifest.entries){
  const bytes=fs.readFileSync(path.join(root,entry.runtime)),im=rgba(bytes),s=markers.sprite(entry.role);total+=bytes.length;
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),entry.runtimeSha256);
  const original=fs.readFileSync(path.join(bundle,entry.role+'-original.png'));
  assert.equal(crypto.createHash('sha256').update(original).digest('hex'),entry.originalSha256);
  assert.equal(im.width,192);assert.equal(im.height,192);let empty=0,solid=0;
  for(let i=3;i<im.data.length;i+=4){if(im.data[i]===0)empty++;if(im.data[i]>=200)solid++;}
  assert.ok(empty>im.width*im.height*.5);assert.ok(solid>2000);
  for(const [x,y] of [[0,0],[191,0],[0,191],[191,191]])assert.equal(im.data[(y*192+x)*4+3],0);
  // Declared geographic contact is within two source-resampled pixels of visible ink.
  const x=Math.round(s.anchor.x*192),y=Math.round(s.anchor.y*192);let contact=false;
  for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)if(im.data[((y+dy)*192+x+dx)*4+3]>=200)contact=true;
  assert.ok(contact,entry.role+' foot must meet coordinate');
 }
 assert.ok(total<75*1024,'small shared local assets, no image downloads');
});
test('shared sprite geometry keeps the visible tip on its map coordinate at every uniform zoom',()=>{
 for(const role of ['self','ally','venue','enemy']){const p=markers.overlay({tone:role,x:210,y:320,label:'测试'}),s=markers.sprite(role);
  assert.equal(s.width,s.height);assert.equal(p.sprite,s.iconPath);
  for(const scale of [.52,1,1.25,4]){const screen={x:-35+p.x*scale,y:20+p.y*scale},inv=1/scale;
   assert.ok(Math.abs(screen.x+(p.left+s.width*s.anchor.x)*inv*scale-screen.x)<1e-9);
   assert.ok(Math.abs(screen.y+(p.top+s.height*s.anchor.y)*inv*scale-screen.y)<1e-9);
   assert.equal(s.width*scale*inv,role==='enemy'?40:48);
  }
 }
 assert.match(markers.overlay({tone:'enemy',x:1,y:1}).sprite,/role-cat/);assert.equal(markers.sprite('unknown'),null);
 const a=markers.sprite('self');a.anchor.x=0;assert.notEqual(markers.sprite('self').anchor.x,0);
 assert.ok(markers.sprite('venue').anchor.x<.4,'flag pole, not flag canvas centre');
});
test('v3 Stardew pixel marker suite keeps valid RGBA alpha, anchored tips and compact main budget',()=>{
 const suite=[
  ['self','/assets/map-markers-v3/self.png',48],
  ['ally','/assets/map-markers-v3/ally.png',48],
  ['enemy','/assets/map-markers-v3/role-cat-marker.png',40],
  ['venue','/assets/map-markers-v3/venue.png',48],
  ['vertex','/assets/map-markers-v3/vertex.png',34],
  ['vertexSelected','/assets/map-markers-v3/vertex-selected.png',38],
  ['trackCat','/assets/map-markers-v3/track-cat.png',38],
  ['trackMouse','/assets/map-markers-v3/track-mouse.png',38],
  ['trackEnd','/assets/map-markers-v3/track-end.png',34]
 ];
 let total=0;
 for(const [tone,expectedPath,size]of suite){
  const s=markers.sprite(tone);assert.ok(s,'missing sprite '+tone);
  assert.equal(s.iconPath,expectedPath);assert.equal(s.width,size);assert.equal(s.height,size);
  const bytes=fs.readFileSync(path.join(root,s.iconPath.slice(1))),im=rgba(bytes);total+=bytes.length;
  for(const [cx,cy]of [[0,0],[im.width-1,0],[0,im.height-1],[im.width-1,im.height-1]])assert.equal(im.data[(cy*im.width+cx)*4+3],0);
  const ax=Math.round(s.anchor.x*im.width),ay=Math.round(s.anchor.y*im.height);let contact=false;
  for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){const x=ax+dx,y=ay+dy;if(x>=0&&x<im.width&&y>=0&&y<im.height&&im.data[(y*im.width+x)*4+3]>=200)contact=true;}
  assert.ok(contact,tone+' tip must hit opaque pixels');
  const c=markers.callout(tone,'测试');assert.ok(c&&c.content==='测试'&&c.borderWidth>=1&&c.bgColor);
 }
 assert.ok(total<60*1024,'v3 marker suite must stay under 60 KB');
});
