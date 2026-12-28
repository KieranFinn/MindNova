import assert from 'node:assert/strict';
import test from 'node:test';
import type { Body, Frame, Model, Surface } from '../../src/features/interactive/contract.ts';
import { Assembly } from '../../src/features/interactive/scene/model.ts';
import { Annotations } from '../../src/features/interactive/scene/annotations.ts';
import { createScene } from '../../src/features/interactive/scene/index.ts';
import { camera, compose, dot, length, point, vector } from '../../src/features/interactive/scene/space.ts';
import { pickSolid } from '../../src/features/interactive/scene/projection.ts';
import { motion, palette, piece } from '../graphics.ts';

const frame=(width=560,height=320):Frame=>({
  width,height,dpr:2,step:0,time:0,playing:false,params:{rate:1},
  view:{x:0,y:0,pitch:0,yaw:0,zoom:1,selected:-1},palette,
});
const dots:Body[]=Array.from({length:9},(_,i)=>{
  const angle=(i-1)*Math.PI/4;
  return {...piece,id:'star'+i,name:'星'+i,pos:[i?3*Math.cos(angle):0,i?3*Math.sin(angle):0,0],size:[.5,.5,.5]};
});
const sky:Model={...motion,objects:dots};
function project(assembly:Assembly,f:Frame) {
  const cam=camera(f,assembly.source.camera,assembly.fit,assembly.reference);
  const items=assembly.frame(f.time,f.params,palette).map(it=>({...it,selection:0,depth:0,matrix:compose(cam.matrix,it.matrix)}));
  return {cam,items};
}
function labelPen(){
  const labels:{name:string;x:number;y:number}[]=[];
  let calls=0;
  const pen=new Proxy({
    measureText:(s:string)=>{calls++;return {width:Array.from(s).length*10};},
    fillText:(name:string,x:number,y:number)=>{if(name.startsWith('星'))labels.push({name,x,y});},
  },{get:(target,key)=>Reflect.has(target,key)?Reflect.get(target,key):()=>{}});
  return {ctx:pen as unknown as CanvasRenderingContext2D,labels,measurements:()=>calls};
}

test('重复绘制优先复用标注宽度，镜头缩放时保持文字，选中和改变窗口后重新计算',()=>{
  const spec={...sky,objects:dots.map((o,i)=>({...o,name:'星'+i+'轨迹上的移动物体（测试长名称和末尾省略）'}))};
  const assembly=new Assembly(spec), marks=new Annotations(spec), f=frame();
  const pen=labelPen();
  const draw=()=>{
    const {items,cam}=project(assembly,f);
    marks.draw(pen.ctx,f,items,cam);
  };
  draw();
  const first=pen.measurements();
  assert.ok(first>0 && first<=9*8);
  assert.ok(pen.labels.every(l=>l.name.endsWith('…')));
  f.view.zoom=.95;
  for(let i=0;i<60;i++)draw();
  assert.equal(pen.measurements(),first);
  f.view.selected=0;
  draw();
  const second=pen.measurements();
  assert.ok(second>first);
  f.width=300; draw();
  assert.ok(pen.measurements()>second);
});

test('九个球体在窄屏和宽屏上可点选，标注按可用空间避让并优先显示所选对象',()=>{
  const model=new Assembly(sky);
  for(const [w,h] of [[288,224],[350,246],[566,300],[640,285],[1180,762]]){
    const f=frame(w,h),marks=new Annotations(sky);
    const {cam,items}=project(model,f);
    assert.equal(items.length,9);
    const {ctx,labels}=labelPen();
    f.view.selected=3;
    marks.draw(ctx,f,items,cam);
    assert.ok(labels.length>=(w<345?4:w<500?6:8));
    assert.ok(labels.some(l=>l.name==='星3'));
    for(const item of items){
      const p=cam.project(item.matrix.o),r=cam.scale*.25;
      assert.ok(p.x>r && p.x+r<w && p.y>r && p.y+r<h);
      assert.equal(pickSolid(items,cam,p.x,p.y),item.body);
    }
    for(const a of labels) {
      assert.ok(a.x>15 && a.x<w-15 && a.y>10 && a.y<h-10);
      assert.equal(marks.pick(items,cam,a.x,a.y),Number(a.name.slice(1)));
      for(const b of labels) if(a!==b) assert.ok(Math.abs(a.y-b.y)>=21 || Math.abs(a.x-b.x)>=34);
    }
    assert.equal(marks.pick(items,cam,-200,-200),-1);
  }
});

test('相机旋转正交，缩放和平移独立，改变时钟不重建静止的曲线',()=>{
  const arc:Body={...piece,id:'arc',type:'tube',curve:['a','b',0],radius:.03};
  const assembly=new Assembly({...motion,objects:[...motion.objects,arc],
    programs:{...motion.programs,a:['$u',2*Math.PI,'*','cos'],b:['$u',2*Math.PI,'*','sin']}});
  const f=frame();
  const first=project(assembly,f);
  Object.assign(f.view,{pitch:-.87,yaw:1.9,zoom:1.7,x:.2,y:-.1});
  f.time=1;f.params.rate=.5;
  const {cam,items}=project(assembly,f);
  assert.equal(cam.center[0],f.width*.7);
  assert.equal(cam.center[1],f.height*.394);
  assert.ok(Math.abs(length(vector(cam.matrix,[.2,.3,.4]))-Math.sqrt(.29))<1e-9);
  assert.ok(Math.abs(dot(cam.matrix.x,cam.matrix.y))<1e-9);
  assert.ok(Math.abs(cam.scale/first.cam.scale-1.7)<1e-9);
  assert.equal(first.items[1].mesh,items[1].mesh);
  assert.notDeepEqual(first.items[0].matrix.o,items[0].matrix.o);
});

test('每个球都能单独定位，平移到视口外不再作为缩放锚点',()=>{
  for(const w of [320,352,490,630,1120]){
    const f=frame(w,w<400?246:320), assembly=new Assembly(sky),marks=new Annotations(sky);
    const {ctx}=labelPen();
    for(const x of [0,2]){
      f.view.x=x;
      const {cam,items}=project(assembly,f);
      for(let i=0;i<9;i++){
        f.view.selected=i;
        marks.draw(ctx,f,items,cam,[i]);
        const pin=marks.selected();
        if(x===2)assert.equal(pin,undefined);
        else{
          assert.ok(pin);
          assert.equal(marks.pick(items,cam,pin.x*w,pin.y*f.height),i);
        }
      }
    }
  }
});

test('同一场景球面网格复用，各场景独立释放，球面南北方向与法向一致',()=>{
  const model=new Assembly(sky);
  const {items}=project(model,frame());
  assert.equal(new Set(items.map(it=>it.mesh)).size,1);
  assert.notEqual(project(new Assembly(sky),frame()).items[0].mesh,items[0].mesh);
  const data=items[0].mesh.vertices;
  let north=false,south=false;
  for(let i=0;i<data.length;i+=6){
    if(data[i+1]>.49){north=true;assert.ok(data[i+4]>.98);}
    if(data[i+1]<-.49){south=true;assert.ok(data[i+4]<-.98);}
  }
  assert.ok(north && south);
});

test('极端俯仰、变焦、物体顺序下均选到重合处最靠前的球体',()=>{
  const f=frame();
  for(const pitch of [-Math.PI/2,0,Math.PI/2]) for(const zoom of [.25,1,10]){
    f.view.pitch=pitch;f.view.zoom=zoom;
    const front:Body={...piece,id:'front',pos:[0,Math.sin(pitch),Math.cos(pitch)]};
    const {items,cam}=project(new Assembly({...motion,objects:[piece,front]}),f);
    const screen=cam.project(items[1].matrix.o);
    assert.equal(pickSolid(items,cam,screen.x,screen.y),1);
    assert.equal(pickSolid(items.reverse(),cam,screen.x,screen.y),1);
  }
});

test('环的投影开合随俯仰变化，环面可点选且环孔保持空白',()=>{
  const ring:Body={...piece,type:'torus',thickness:.12};
  const assembly=new Assembly({...motion,objects:[ring]});
  const f=frame();
  let prior=Infinity;
  for(const pitch of [0,.6,1.2]){
    f.view.pitch=pitch;
    const {items,cam}=project(assembly,f);
    const top=cam.project(point(items[0].matrix,[0,.44,0]));
    assert.ok(Math.abs(top.y-cam.center[1])<prior);
    prior=Math.abs(top.y-cam.center[1]);
    assert.equal(pickSolid(items,cam,top.x,top.y),0);
    assert.equal(pickSolid(items,cam,cam.center[0],cam.center[1]),-1);
  }
});

test('软件渲染时缩小容器、计算失败、切换案例或释放场景后不沿用上次的点选',()=>{
  const {ctx}=labelPen();
  const gpu=Object.assign(new EventTarget(),{ownerDocument:{createElement:()=>({
    getContext:()=>({createImageData:(w:number,h:number)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(){}}),
  })}});
  const scene=createScene({ctx,gpu,displayed:()=>false} as unknown as Surface,motion);
  const f=frame(260,186); f.view.selected=0; f.view.labels=0;
  for(const hide of [()=>scene.draw({...f,width:12}),()=>scene.draw({...f,params:{rate:Infinity}}),()=>scene.caseChanged?.(),()=>scene.dispose?.()]){
    assert.equal(scene.draw(f).renderer,'Canvas 3D');
    const pos=scene.zoomAnchor?.();
    assert.ok(pos);
    const pick=()=>scene.pick?.(pos.x*f.width,pos.y*f.height);
    assert.equal(pick(),0);
    hide();
    assert.equal(pick(),-1);
    assert.equal(scene.zoomAnchor?.(),undefined);
  }
});
