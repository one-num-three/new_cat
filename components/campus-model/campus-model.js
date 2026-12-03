const playFit=require('../../utils/play-camera-fit');
'use strict';
const camera=require('../../utils/model-camera'),model=require('../../utils/model-map'),markers=require('../../utils/map-markers');
const pixels=require('../../utils/fog-pixels');
const VERTEX='attribute vec3 aPosition;attribute vec3 aNormal;attribute vec3 aColor;attribute vec2 aUv;uniform mat4 uMatrix;varying vec3 vColor;varying vec2 vUv;void main(){gl_Position=uMatrix*vec4(aPosition*.1,1.);float light=.65+.35*max(dot(normalize(aNormal),normalize(vec3(-.4,.85,.35))),0.);vColor=aColor*light;vUv=aUv;}';
const FRAGMENT='precision mediump float;varying vec3 vColor;varying vec2 vUv;uniform sampler2D uGround;void main(){vec3 color=vUv.x>.99?vColor:texture2D(uGround,vUv).rgb;gl_FragColor=vec4(color,1.);}';
const read=(name,encoding)=>new Promise((resolve,reject)=>wx.getFileSystemManager().readFile({filePath:'campus3d/assets/'+name,...(encoding?{encoding}:{}),success:r=>resolve(r.data),fail:reject}));
function shader(gl,type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)){const message=gl.getShaderInfoLog(s);gl.deleteShader(s);throw Error(message);}return s;}
Component({
 properties:{appearance:{type:String,value:'day'},imageId:{type:String,value:'seu-jiulonghu-v1'},geoData:{type:Object,value:null},layoutKey:{type:String,value:''},compact:{type:Boolean,value:false}},
 data:{status:'loading',error:'',pins:[],omittedRegions:0,simulatorImage:false,previewSrc:''},
 observers:{'geoData,imageId':function(){this.updateWorld();},'layoutKey':function(){if(this._alive)this.measure();},appearance(){if(this._alive)this.schedule();}},
 lifetimes:{attached(){this._alive=true;this._shown=true;this._serial=0;this._gpu=[];this.setData({simulatorImage:wx.getDeviceInfo?.().platform==='devtools'});this.updateWorld();},ready(){this.initialize();},detached(){this._alive=false;this._serial++;this.cancelFrame();this.dispose();this._world=null;this._fogRings=null;this._pixelFrame=null;this._touch=null;}},
 pageLifetimes:{hide(){this._shown=false;this.cancelFrame();this._touch=null;this._world={points:[],regions:[]};this._fogRings=null;this._fogKey=null;this._pixelFrame=null;this.setData({pins:[],itemTrail:[],boardPins:[],previewSrc:''});this._output?.clearRect(0,0,this._canvas.width,this._canvas.height);},show(){this._shown=true;this.updateWorld();this.measure();}},
 methods:{
  initialize(){const run=++this._serial;this.setData({status:'loading',error:''});this.createSelectorQuery().select('#campusCanvas').fields({node:true,size:true}).exec(async r=>{
   if(!this._alive||run!==this._serial)return;
   try{const item=r[0];if(!item?.node||!item.width||!item.height)throw Error('画布尚未就绪');this.dispose();this._canvas=item.node;this._width=item.width;this._height=item.height;
    this._output=item.node.getContext('2d');this._surface=wx.createOffscreenCanvas({type:'webgl',width:Math.round(item.width*1.5),height:Math.round(item.height*1.5)});const gl=this._gl=this._surface.getContext('webgl',{alpha:false,antialias:true,preserveDrawingBuffer:true});if(!gl)throw Error('此设备暂不支持3D画布');
    // JSON is compiled as mini-program configuration, not a readable asset.
    const [text,blob]=await Promise.all([read('campus-meta.bin','utf8'),read('campus.bin')]);if(!this._alive||run!==this._serial)return;
    const meta=JSON.parse(text);if(meta.schema!=='campus-mesh-v1'||meta.stride!==16||Object.prototype.toString.call(blob)!=='[object ArrayBuffer]'||blob.byteLength<16)throw Error('模型资源不完整');
    this._program=gl.createProgram();const vs=shader(gl,gl.VERTEX_SHADER,VERTEX),fs=shader(gl,gl.FRAGMENT_SHADER,FRAGMENT);gl.attachShader(this._program,vs);gl.attachShader(this._program,fs);gl.linkProgram(this._program);gl.deleteShader(vs);gl.deleteShader(fs);if(!gl.getProgramParameter(this._program,gl.LINK_STATUS))throw Error('3D材质未能编译');
    this._parts=meta.parts.map(p=>{if(p.vertexCount>65535||p.indexCount%3||p.vertexOffset<0||p.indexOffset<0||p.vertexOffset+p.vertexCount*16>blob.byteLength||p.indexOffset+p.indexCount*2>blob.byteLength)throw Error('模型资源边界错误');const vertex=gl.createBuffer(),index=gl.createBuffer();this._gpu.push(vertex,index);gl.bindBuffer(gl.ARRAY_BUFFER,vertex);gl.bufferData(gl.ARRAY_BUFFER,new Uint8Array(blob,p.vertexOffset,p.vertexCount*16),gl.STATIC_DRAW);gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,index);gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(blob,p.indexOffset,p.indexCount),gl.STATIC_DRAW);return {vertex,index,count:p.indexCount};});
    this._attrs=['aPosition','aNormal','aColor','aUv'].map(n=>gl.getAttribLocation(this._program,n));this._matrixUniform=gl.getUniformLocation(this._program,'uMatrix');this._texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,this._texture);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,1,1,0,gl.RGB,gl.UNSIGNED_BYTE,new Uint8Array([170,189,145]));gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    const image=this._image=this._surface.createImage();await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(Error('模型地表图片加载失败'));image.src='/campus3d/assets/ground.jpg';});if(!this._alive||run!==this._serial)return;
    gl.bindTexture(gl.TEXTURE_2D,this._texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,image);
    this._camera=camera.initial(this._width,this._height);this._ready=true;this.setData({status:'ready'});this.resizeCanvas();this.updateWorld();this.triggerEvent('ready');
   }catch(e){if(this._alive&&run===this._serial)this.fail(e);}
  });},
  measure(){if(!this._ready)return;this.createSelectorQuery().select('#campusCanvas').boundingClientRect(r=>{if(!this._alive||!this._shown||!r?.width||!r.height||(r.width===this._width&&r.height===this._height))return;this._width=r.width;this._height=r.height;this.resizeCanvas();this.schedule();}).exec();},
  resizeCanvas(){const dpr=Math.min(this.data.simulatorImage?1:1.5,(wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync()).pixelRatio||1);this._canvas.width=Math.round(this._width*dpr);this._canvas.height=Math.round(this._height*dpr);this._surface.width=this._canvas.width;this._surface.height=this._canvas.height;},
  updateWorld(){if(this._shown===false)return;this._world=model.overlay(this.data.geoData,this.data.imageId);const vision=this.data.geoData?.vision,key=JSON.stringify([this.data.imageId,vision]);if(key!==this._fogKey){this._fogKey=key;this._pixelFrame=null;this._fogRings=model.visionRings(vision,this.data.imageId);}if(this._alive){this.setData({omittedRegions:this._world.omittedRegions,omittedBoundary:!!this._world.omittedBoundary});this.schedule();}},
  schedule(){if(!this._alive||!this._shown||!this._ready||this._frame)return;this._frame=this._canvas.requestAnimationFrame(()=>{this._frame=0;if(this._alive&&this._shown&&this._ready)try{if(this.data.simulatorImage&&Date.now()-(this._lastFrameAt||0)<120)this.schedule();else{this._lastFrameAt=Date.now();this.draw();}}catch(e){this.fail(e);}});},
  cancelFrame(){if(this._frame&&this._canvas)this._canvas.cancelAnimationFrame(this._frame);this._frame=0;},
  draw(){const gl=this._gl;if(gl.isContextLost())throw Error('3D画布已中断，请切换图层重试');const start=Date.now(),m=camera.matrix(this._camera,this._width,this._height);gl.viewport(0,0,this._canvas.width,this._canvas.height);gl.clearColor(.86,.90,.84,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.enable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.useProgram(this._program);gl.uniformMatrix4fv(this._matrixUniform,false,m);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,this._texture);gl.uniform1i(gl.getUniformLocation(this._program,'uGround'),0);
   for(const part of this._parts){gl.bindBuffer(gl.ARRAY_BUFFER,part.vertex);for(const [i,size,type,normalized,offset] of [[0,3,gl.SHORT,false,0],[1,3,gl.BYTE,true,6],[2,3,gl.UNSIGNED_BYTE,true,9],[3,2,gl.UNSIGNED_SHORT,true,12]]){gl.enableVertexAttribArray(this._attrs[i]);gl.vertexAttribPointer(this._attrs[i],size,type,normalized,16,offset);}gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,part.index);gl.drawElements(gl.TRIANGLES,part.count,gl.UNSIGNED_SHORT,0);}
   this.drawRegions(gl);gl.flush();this._output.drawImage(this._surface,0,0,this._canvas.width,this._canvas.height);
   if(this._fogRings)this.drawFog(m);
   // Windows simulator screenshots composite native canvases over all siblings.
   // Only devtools uses a <=9Hz image preview; phones keep direct GPU-to-2D composition.
   const screen=p=>p&&camera.project(p,m,this._width,this._height);
   if(this.data.geoData?.playMap&&this._world.boundary?.length){
     const ring=this._world.boundary.map(screen);
     if(ring.every(Boolean)){
       const ctx=this._output,ratio=this._canvas.width/this._width;
       ctx.save();ctx.scale(ratio,ratio);ctx.fillStyle='rgba(41,38,75,.20)';
       ctx.beginPath();ctx.rect(0,0,this._width,this._height);
       const area=ring.reduce((n,p,i)=>{const q=ring[(i+1)%ring.length];return n+p.x*q.y-p.y*q.x;},0);
       if(area>0)ring.reverse();
       ctx.moveTo(ring[0].x,ring[0].y);for(const p of ring.slice(1))ctx.lineTo(p.x,p.y);
       ctx.closePath();ctx.fill();
       ctx.beginPath();ctx.moveTo(ring[0].x,ring[0].y);for(const p of ring.slice(1))ctx.lineTo(p.x,p.y);
       ctx.closePath();ctx.strokeStyle='#665da5';ctx.lineWidth=2;ctx.stroke();ctx.restore();
     }
   }
   const supply=this._world.supplyRing?.map(screen);
   if(supply?.length && supply.every(Boolean)){
     const ctx=this._output,ratio=this._canvas.width/this._width;
     ctx.save();ctx.scale(ratio,ratio);ctx.beginPath();ctx.moveTo(supply[0].x,supply[0].y);
     for(const p of supply.slice(1))ctx.lineTo(p.x,p.y);
     ctx.closePath();ctx.fillStyle='rgba(33,171,156,.22)';ctx.fill();
     ctx.strokeStyle='#c3f6e7';ctx.lineWidth=5;ctx.stroke();ctx.strokeStyle='#12766e';ctx.lineWidth=3;ctx.stroke();ctx.restore();
   }
   const ring=this._world.accuracyRing||[];
   if(ring.length){
     const ctx=this._output, ratio=this._canvas.width/this._width;
     ctx.save();ctx.scale(ratio,ratio);ctx.strokeStyle='#80501f';ctx.lineWidth=2;ctx.beginPath();
     for(let i=0;i<ring.length;i+=2){const a=screen(ring[i]),b=screen(ring[(i+1)%ring.length]);if(a&&b){ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);}}
     ctx.stroke();ctx.restore();
   }
   const itemTrail=markers.items.projectTrail(this.data.geoData?.itemEffect,p=>screen(model.project(p,this.data.imageId)));
   const pins=[],pieces=[],tip=screen(this._world.headingTip);
   for(const p of this._world.points){
     const q=screen(p);
     if(!q || q.x < -48 || q.x>this._width+48 || q.y < -48 || q.y>this._height+48)continue;
     if(p.piece)pieces.push({...p,...q,...(p.tone==='self'?{headingTip:tip}:{})});
     else{const pin=markers.overlay({...p,...q});if(pin)pins.push(pin);}
   }
   this.setData({pins,itemTrail,boardPins:markers.board.layout(pieces),...(this.data.simulatorImage?{previewSrc:this._canvas.toDataURL('image/png')}:{})});this._drawCount=(this._drawCount||0)+1;this._lastDrawMs=Date.now()-start;
  },
  drawRegions(gl){for(const group of [{rings:this._world.regions,color:[.95,.31,.10]},{rings:this._world.boundary?.length?[this._world.boundary]:[],color:[.28,.5,.38]}]){if(!group.rings.length)continue;const values=[];for(const ring of group.rings)for(let i=0;i<ring.length-1;i++)for(const p of [ring[i],ring[i+1]])values.push(p.x*10,15,p.z*10);
    if(!this._regionBuffer){this._regionBuffer=gl.createBuffer();this._gpu.push(this._regionBuffer);}gl.bindBuffer(gl.ARRAY_BUFFER,this._regionBuffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(values),gl.DYNAMIC_DRAW);const [pos,normal,color,uv]=this._attrs;for(const a of [normal,color,uv])gl.disableVertexAttribArray(a);gl.vertexAttrib3f(normal,0,1,0);gl.vertexAttrib3f(color,...group.color);gl.vertexAttrib2f(uv,1,1);gl.vertexAttribPointer(pos,3,gl.FLOAT,false,0,0);gl.disable(gl.DEPTH_TEST);gl.drawArrays(gl.LINES,0,values.length/3);gl.enable(gl.DEPTH_TEST);}
  },
  drawFog(matrix){
   const ctx=this._output, width=this._canvas.width, height=this._canvas.height, colors=pixels.palette(this.data.appearance);
   ctx.save();
   ctx.fillStyle=pixels.rgba(colors.veil);ctx.fillRect(0,0,width,height);
   ctx.save();
   ctx.beginPath();
   for(const ring of this._fogRings){
    const points=ring.map(p=>camera.project(p,matrix,width,height));
    if(!points.every(Boolean))continue;
    ctx.moveTo(points[0].x,points[0].y);
    for(const pt of points.slice(1))ctx.lineTo(pt.x,pt.y);
    ctx.closePath();
   }
   if(this._fogRings.length){ctx.clip();ctx.drawImage(this._surface,0,0,width,height);}
   ctx.restore();
   const plane=camera.fogPlane(matrix,this._camera.size,width,height,this._height);
   if(plane){
    const {step,bounds}=plane,key=JSON.stringify([step,bounds]);
    if(!this._pixelFrame||this._pixelFrame.rings!==this._fogRings||this._pixelFrame.key!==key){
     const lit=pixels.clearRows(this._fogRings.map(r=>r.map(p=>[p.x/step,p.z/step])),bounds);
     this._pixelFrame={key,rings:this._fogRings,rects:pixels.shadowRects(lit,bounds),marks:pixels.speckles(lit,bounds)};
    }
    ctx.transform(...plane.transform);
    ctx.fillStyle=pixels.rgba(colors.deep);
    for(const [l,t,r,b] of this._pixelFrame.rects)ctx.fillRect(l,t,r-l,b-t);
    for(const tone of ['ink','glint']){
     ctx.fillStyle=pixels.rgba(colors[tone]);ctx.beginPath();
     for(const {x,y,motif} of this._pixelFrame.marks){
      if(motif.tone!==tone)continue;
      const [first,...rest]=motif.shape;ctx.moveTo(x+first[0],y+first[1]);
      for(const [dx,dy] of rest)ctx.lineTo(x+dx,y+dy);
      ctx.closePath();
     }
     ctx.fill();
    }
   }
   ctx.restore();
  },
  onBoardPick(e){
    if(this._dragged||!this._shown)return;
    const pin=this.data.boardPins.find(p=>p.id===Number(e.currentTarget.dataset.id));
    if(pin)this.triggerEvent('piecepick',{keys:pin.hitKeys});
  },
  onGroundTap(){if(!this._dragged && this.data.boardPins?.length)this.triggerEvent('piececlear');},
  touchCancel(){this._dragged=true;this._touch=null;},
  touchStart(e){this.triggerEvent?.('manualcamera');this._touch=camera.gesture(e.touches);this._startTouch=this._touch;this._dragged=this._touch?.count!==1;},
  touchMove(e){if(!this._ready)return;const next=camera.gesture(e.touches);if(next && this._startTouch && (next.count!==1||Math.hypot(next.x-this._startTouch.x,next.y-this._startTouch.y)>8))this._dragged=true;this._camera=camera.update(this._camera,this._touch,next,this._width,this._height);this._touch=next;this.schedule();},touchEnd(e){this._touch=camera.gesture(e.touches);},
  zoomIn(){if(this._ready){this._camera=camera.constrain({...this._camera,size:this._camera.size/1.3});this.schedule();}},zoomOut(){if(this._ready){this._camera=camera.constrain({...this._camera,size:this._camera.size*1.3});this.schedule();}},
  reset(){if(this._ready){this._camera=camera.initial(this._width,this._height);this.schedule();}},
  tilt(){if(this._ready){this._camera={...this._camera,pitch:this._camera.pitch>1.4?.88:Math.PI/2-.001};this.schedule();}},
  focusSelf(initial=false){return this.focusPoint('self',initial===true);},
  getView(){return this._ready?{...this._camera}:null;},
  entranceFrames(){
    if(!this._ready)return null;
    const to={...this._camera},wide=camera.constrain({...to,size:to.size*1.7}).size;
    return progress=>{if(this._ready&&this._shown){this._camera={...to,size:wide+(to.size-wide)*progress};this.schedule();}};
  },
  restoreView(view){
    if(!this._ready)return false;
    this._camera=camera.constrain(view);
    this.schedule();
    return true;
  },
  focusPoint(tone,initial=false,enemyKey){
    const points=this._world?.points||[],p=tone==='supply'?(this._world?.supplyRing&&model.project(this.data.geoData.supplyZone,this.data.imageId)):points.find(p=>p.tone===tone);
    if(!this._ready||this._shown===false||!p||enemyKey&&!this.data.geoData?.playMap)return false;
    let view={...this._camera,x:p.x,z:p.z};
    if(initial&&this.data.geoData?.playMap){
      const enemy=enemyKey && points.find(p=>p.tone==='enemy'&&p.piece?.key===enemyKey);
      if(enemyKey&&!enemy)return false;
      const subjects=enemy?[p,enemy]:points;
      const b=playFit.fit(subjects.map(p=>({x:p.x,y:p.z})),this._width*.72,this._height*.55,this._height/200);
      view={...view,x:b.x,z:b.y,yaw:enemy?view.yaw:0,size:enemy?Math.min(view.size,this._height/b.scale):this._height/b.scale};
    }
    this._camera=camera.constrain(view);this.schedule();return true;
  },
  fail(e){this._ready=false;this.cancelFrame();this.dispose();this.setData({status:'error',error:e?.message||e?.errMsg||'请切换图层后重试',pins:[],itemTrail:[],boardPins:[],previewSrc:''});this.triggerEvent('failure');},onCanvasError(){if(this._alive)this.fail(Error('画布初始化失败'));},fallback(){this.triggerEvent('fallback');},
  dispose(){this._output?.clearRect(0,0,this._canvas?.width||0,this._canvas?.height||0);const gl=this._gl;if(gl){for(const b of this._gpu||[])gl.deleteBuffer(b);if(this._texture)gl.deleteTexture(this._texture);if(this._program)gl.deleteProgram(this._program);try{gl.getExtension('WEBGL_lose_context')?.loseContext();}catch{}}this._gpu=[];this._texture=null;this._program=null;this._gl=null;if(this._image){this._image.onload=null;this._image.onerror=null;}this._image=null;this._parts=[];this._ready=false;if(this._surface){this._surface.width=1;this._surface.height=1;}this._output=null;this._surface=null;}
 }
});
