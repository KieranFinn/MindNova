import type { Instance } from './model.ts';
import type { Mesh } from './mesh.ts';
import type { Camera } from './space.ts';
import type { Palette } from '../contract.ts';
import { studio } from './appearance.ts';

const vertex=`#version 300 es
precision highp float;
layout(location=0) in vec3 vertex;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 x;
layout(location=3) in vec3 y;
layout(location=4) in vec3 z;
layout(location=5) in vec3 origin;
layout(location=6) in vec4 tint;
layout(location=7) in vec2 finish;
uniform vec4 projection;
uniform vec2 lens;
out vec3 N;
out vec4 coat;
out vec2 surface;
out vec3 localPoint;
void main() {
  vec3 p=mat3(x,y,z)*vertex + origin;
  float w=max(.45,1.-p.z*lens.y);
  gl_Position=vec4(p.xy*projection.xy+projection.zw*w,-p.z*lens.x,w);
  vec3 n=mat3(cross(y,z),cross(z,x),cross(x,y))*normal;
  N=length(n)>1e-12 ? normalize(n) : vec3(0.,0.,1.);
  coat=tint;surface=finish;localPoint=vertex;
}`;

const fragment=`#version 300 es
precision highp float;
in vec3 N;
in vec4 coat;
in vec2 surface;
in vec3 localPoint;
uniform float dark;
uniform vec3 keyLight;
uniform vec3 fillLight;
uniform vec3 paper;
uniform vec3 shade;
uniform vec3 ink;
uniform vec3 focusTone;
uniform vec3 quietTone;
out vec4 outColor;
float sat(float x){return clamp(x,0.,1.);}
void main() {
  vec3 n=normalize(N);
  if(n.z<0.)n=-n;
  vec3 view=vec3(0,0,1);
  vec3 key=normalize(vec3(-.55,.86,.72));
  vec3 fill=normalize(vec3(.8,.18,-.31));
  float sky=n.y*.5+.5;
  float rim=pow(1.-sat(n.z),3.3);
  float finish=mod(surface.x,4.);
  bool metal=abs(finish-1.)<.2;
  bool glow=abs(finish-2.)<.2;
  bool glass=abs(finish-3.)<.2;
  float lit=.37+.14*sky+.53*sat(dot(n,key))+.15*sat(dot(n,fill));
  vec3 base=coat.rgb*(lit+.06*dark);
  float shine=pow(sat(dot(n,normalize(view+key))),metal?68.:32.);
  float sheen=pow(sat(dot(n,normalize(view+fill))),metal?28.:14.);
  vec3 reflected=reflect(-view,n);
  if (metal) {
    float strip=pow(sat(1.-abs(reflected.y-.43)),8.);
    base+=keyLight*(strip*.30+shine*.40)+fillLight*.1*smoothstep(-.18,.16,reflected.y);
  }
  base+=keyLight*shine*(glass?.56:.19)+fillLight*(sheen*.16+rim*(glass?.52:.22));
  base+=coat.rgb*rim*.10;
  if(glow)base=mix(base,coat.rgb,.72)+keyLight*(.065+shine*.32);
  // 浅底的浅材质和深底的深材质都保留边缘，不重写物体固有色。
  base=mix(base,ink,rim*mix(.23,.11,dark));
  if(surface.x>=4.){
    // 局部参考线随物体转动。对称截面的自转也可辨认。
    vec3 p=localPoint;
    float edge=abs(p.y-.17*p.z-.085*p.x);
    float w=max(.0015,fwidth(edge));
    float mask=(1.-smoothstep(.012,.012+w,edge))*smoothstep(.12,.24,p.x);
    base=mix(base,mix(paper,shade,step(.58,dot(base,vec3(.21,.72,.07)))),mask*.82);
  }
  if(surface.y>0.)base=mix(base,1.08*base+focusTone*(.08+rim*.12),surface.y);
  if(surface.y<0.){
    vec3 quiet=mix(vec3(dot(base,vec3(.21,.72,.07))),quietTone,.38);
    base=mix(base,quiet,-surface.y*.63);
  }
  float alpha=coat.a;
  if(glass)alpha=mix(alpha,min(1.,alpha+.38),rim);
  outColor=vec4(clamp(base,0.,1.),alpha);
}`;

function link(gl: WebGL2RenderingContext) {
  const p=gl.createProgram();
  if (!p)throw Error('无法分配图形程序');
  for (const [kind,text] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]] as const) {
    const shader=gl.createShader(kind);
    if(!shader){gl.deleteProgram(p);throw Error('无法编译图形程序');}
    gl.shaderSource(shader,text);gl.compileShader(shader);gl.attachShader(p,shader);gl.deleteShader(shader);
  }
  gl.linkProgram(p);
  if(!gl.getProgramParameter(p,gl.LINK_STATUS)) {gl.deleteProgram(p);throw Error('无法链接图形程序');}
  return p;
}
const stride=18;
type Resource = {
  vao: WebGLVertexArrayObject; vertex: WebGLBuffer; index: WebGLBuffer; stream: WebGLBuffer;
  stamp:number; capacity:number; size:number; used:number;
};
export type DrawItem = Instance & {selection:number; depth:number};

/** 一个着色程序。只为变化的网格写入顶点；同一网格的重复实例一次提交。 */
export class Device {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private uniforms: Record<string,WebGLUniformLocation|null>={};
  private resources=new Map<Mesh,Resource>();
  private data=new Float32Array(stride*768);
  private frame=0;
  private palette?: Palette;
  constructor(canvas: HTMLCanvasElement) {
    const gl=canvas.getContext('webgl2',{antialias:true,depth:true,alpha:true,premultipliedAlpha:true,
      preserveDrawingBuffer:false,powerPreference:'default'});
    if(!gl || gl.isContextLost()) throw Error('三维画布不可用');
    this.gl=gl;this.program=link(gl);
    for(const k of ['projection','lens','dark','keyLight','fillLight','paper','shade','ink','focusTone','quietTone']) {
      this.uniforms[k]=gl.getUniformLocation(this.program,k);
    }
    gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0,0,0,0);
    gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
  }
  private allocate() {
    const gl=this.gl;
    const vao=gl.createVertexArray(),vertices=gl.createBuffer(),indices=gl.createBuffer(),stream=gl.createBuffer();
    if(!vao||!vertices||!indices||!stream) {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(vertices);gl.deleteBuffer(indices);gl.deleteBuffer(stream);
      throw Error('图形资源不足');
    }
    gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,vertices);
    for(let k=0;k<2;k++){
      gl.enableVertexAttribArray(k);gl.vertexAttribPointer(k,3,gl.FLOAT,false,24,k*12);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,indices);
    gl.bindBuffer(gl.ARRAY_BUFFER,stream);
    for(let k=0;k<6;k++){
      gl.enableVertexAttribArray(k+2);
      gl.vertexAttribPointer(k+2,k===4?4:k===5?2:3,gl.FLOAT,false,stride*4,(k===5?16:k*3)*4);
      gl.vertexAttribDivisor(k+2,1);
    }
    return {vao,vertex:vertices,index:indices,stream,stamp:-1,capacity:0,size:0,used:0};
  }
  private batch(mesh: Mesh,pieces: DrawItem[],start=0,end=pieces.length) {
    const gl=this.gl;
    let r=this.resources.get(mesh);
    if (!r) {r=this.allocate();this.resources.set(mesh,r);}
    r.used=this.frame;
    gl.bindVertexArray(r.vao);
    if (r.stamp!==mesh.stamp) {
      gl.bindBuffer(gl.ARRAY_BUFFER,r.vertex);
      if (r.size!==mesh.indices.length || r.stamp<0) {
        gl.bufferData(gl.ARRAY_BUFFER,mesh.vertices,gl.DYNAMIC_DRAW);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,mesh.indices,gl.STATIC_DRAW);
      } else gl.bufferSubData(gl.ARRAY_BUFFER,0,mesh.vertices);
      r.stamp=mesh.stamp;r.size=mesh.indices.length;
    }
    const data=this.data;
    let j=0;
    for(let k=start;k<end;k++){
      const {matrix:m,color,opacity,material,selection}=pieces[k];
      data.set(m.x,j);data.set(m.y,j+3);data.set(m.z,j+6);data.set(m.o,j+9);data.set(color,j+12);
      data[j+15]=opacity;data[j+16]=material;data[j+17]=selection;j+=stride;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER,r.stream);
    if (j>r.capacity) {r.capacity=Math.max(j,4*stride);gl.bufferData(gl.ARRAY_BUFFER,r.capacity*4,gl.DYNAMIC_DRAW);}
    gl.bufferSubData(gl.ARRAY_BUFFER,0,data,0,j);
    gl.drawElementsInstanced(gl.TRIANGLES,r.size,gl.UNSIGNED_INT,0,end-start);
  }
  private release(r:Resource) {
    const gl=this.gl;
    gl.deleteVertexArray(r.vao);gl.deleteBuffer(r.vertex);gl.deleteBuffer(r.index);gl.deleteBuffer(r.stream);
  }
  draw(items:DrawItem[],camera:Camera,palette:Palette) {
    const gl=this.gl,u=this.uniforms;
    if (gl.isContextLost())throw Error('图形资源暂时释放');
    ++this.frame;
    gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight);
    gl.depthMask(true);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program);
    const {width,height,center,scale,depth,perspective}=camera;
    gl.uniform4f(u.projection,2*scale/width,2*scale/height,2*center[0]/width-1,1-2*center[1]/height);
    gl.uniform2f(u.lens,depth,perspective);
    if (this.palette!==palette) {
      const room=studio(palette);
      gl.uniform1f(u.dark,palette.dark?1:0);
      gl.uniform3f(u.keyLight,...room.key);
      gl.uniform3f(u.fillLight,...room.bounce);
      gl.uniform3f(u.paper,...room.light);
      gl.uniform3f(u.shade,...room.shade);
      gl.uniform3f(u.ink,...room.ink);
      gl.uniform3f(u.focusTone,...room.focus);
      gl.uniform3f(u.quietTone,...room.muted);
      this.palette=palette;
    }
    const solid=new Map<Mesh,DrawItem[]>(),transparent:DrawItem[]=[];
    for(const item of items) {
      if (item.opacity<.995) {transparent.push(item);continue;}
      const list=solid.get(item.mesh);
      if (list)list.push(item);else solid.set(item.mesh,[item]);
    }
    gl.disable(gl.BLEND);
    for(const [mesh,parts] of solid)this.batch(mesh,parts);
    if(transparent.length) {
      gl.enable(gl.BLEND);gl.depthMask(false);
      transparent.sort((a,b)=>a.depth-b.depth);
      for(let i=0;i<transparent.length;) {
        let j=i+1;
        while (j<transparent.length&&transparent[i].mesh===transparent[j].mesh)j++;
        this.batch(transparent[i].mesh,transparent,i,j);i=j;
      }
      gl.depthMask(true);gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);
    if(this.frame%60===0)for(const [mesh,r] of this.resources)if(this.frame-r.used>90){
      this.release(r);this.resources.delete(mesh);
    }
  }
  dispose() {
    for(const r of this.resources.values())this.release(r);
    this.resources.clear();
    this.gl.deleteProgram(this.program);
  }
}
