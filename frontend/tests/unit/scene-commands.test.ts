import assert from 'node:assert/strict';
import test from 'node:test';
import { motion, palette, piece } from '../graphics.ts';
import { between } from '../../src/features/interactive/cameraMotion.ts';
import type { Frame, Surface, View } from '../../src/features/interactive/contract.ts';
import { pan, zoom } from '../../src/features/interactive/gesture.ts';
import { createPlot } from '../../src/features/interactive/plots/index.ts';
import { Annotations } from '../../src/features/interactive/scene/annotations.ts';
import { createScene } from '../../src/features/interactive/scene/index.ts';
import { Assembly } from '../../src/features/interactive/scene/model.ts';
import { camera, compose } from '../../src/features/interactive/scene/space.ts';
import { safeView } from '../../src/features/interactive/state.ts';

const frame=(view:View):Frame=>({width:326,height:214,dpr:1,time:0,step:0,playing:false,view,palette,params:{rate:1}});
const spec={...motion,objects:[-1,1].map((x,i)=>({...piece,id:'p'+i,name:'标记'+i,pos:[x,0,0] as [number,number,number]}))};
function surface() {
  const ctx=new Proxy({globalAlpha:1,measureText:()=>({width:12})},{get:(o,k)=>Reflect.get(o,k)??(()=>{})});
  const gpu=Object.assign(new EventTarget(),{ownerDocument:{createElement:()=>({
    getContext:()=>({createImageData:(w:number,h:number)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(){}}),
  })}});
  return {ctx,gpu,displayed:()=>false} as unknown as Surface;
}
function near(p:{x:number;y:number}|undefined,q={x:.5,y:.5}) {
  assert.ok(p);
  assert.ok(Math.hypot(p.x-q.x,p.y-q.y)<1e-10);
}

test('二维图还在平移时继续缩放，锚定终点的数值，避免沿用已改选的旧值',()=>{
  const scene=createPlot(surface(),{kind:'chart',values:[3,-4,1]});
  const initial={...safeView(),selected:1};
  scene.draw(frame(initial));
  const pin=scene.zoomAnchor?.();
  assert.ok(pin);
  const target=pan(initial,.15,-.07,false);
  const next=scene.zoomAnchor?.(target);
  near(next,{x:pin.x+.15,y:pin.y-.07});
  assert.equal(scene.zoomAnchor?.({...target,selected:2}),undefined);
  assert.equal(scene.zoomAnchor?.({...target,x:1}),undefined);
  scene.draw(frame(zoom(target,1.25,next?.x,next?.y)));
  near(scene.zoomAnchor?.(),next);
  scene.dispose?.();
  assert.equal(scene.zoomAnchor?.(target),undefined);
});

test('三维选中点在中间帧和 10 倍极限均不漂移，放回原倍率后回到原位',()=>{
  const scene=createScene(surface(),spec);
  const initial={...safeView(),selected:0,x:.05,y:.08,yaw:.28,pitch:-.18};
  scene.draw(frame(initial));
  const pin=scene.zoomAnchor?.();
  assert.ok(pin);
  const end=zoom(initial,15,pin.x,pin.y,true);
  assert.equal(end.zoom,10);
  for (const amount of [0,.07,.4,.88,1]) {
    scene.draw(frame(between(end,{from:initial,amount,focus:false})));
    near(scene.zoomAnchor?.(),pin);
  }
  const back=zoom(end,.1,pin.x,pin.y,true);
  near(back,initial);
  scene.dispose?.();
});

test('隐藏标签、切换部件和转动镜头后可立即显式定位画外部件，普通缩放和命中不受影响',()=>{
  const scene=createScene(surface(),spec);
  const before={...safeView(),labels:0,selected:0};
  const f=frame(before);
  scene.draw(f);
  const old=scene.zoomAnchor?.();
  assert.ok(old);
  const view={...before,x:1.1,selected:1,yaw:.5,pitch:.15,zoom:2.4};
  assert.equal(scene.zoomAnchor?.(view),undefined);
  const target=scene.zoomAnchor?.(view,true);
  assert.ok(target && target.x>1);
  near(scene.zoomAnchor?.(),old);
  assert.equal(scene.pick?.(old.x*f.width,old.y*f.height),0);
  const centered=pan(view,.5-target.x,.5-target.y,false);
  near(scene.zoomAnchor?.(centered,true));
  scene.draw(frame(centered));
  near(scene.zoomAnchor?.());
  assert.equal(scene.pick?.(f.width/2,f.height/2),1);
  scene.caseChanged?.();
  assert.equal(scene.zoomAnchor?.(view,true),undefined);
  scene.dispose?.();
});

test('隐藏标签时只计算所选部件的投影，未选中时不计算标注',()=>{
  const objects=Array.from({length:48},(_,i)=>({...piece,id:'sample'+i}));
  const model=new Assembly({...spec,objects}),marks=new Annotations(model.source);
  const f=frame({...safeView(),labels:0,selected:31});
  const cam=camera(f,spec.camera,model.fit,model.reference);
  const items=model.frame(f.time,f.params,f.palette).map(p=>({...p,matrix:compose(cam.matrix,p.matrix),selection:0,depth:0}));
  let projections=0;
  const measured={...cam,project:(v:Parameters<typeof cam.project>[0])=>{projections++;return cam.project(v);}};
  marks.draw(surface().ctx,f,items,measured);
  assert.equal(projections,1);
  assert.ok(marks.selected());
  f.view.selected=-1;
  marks.draw(surface().ctx,f,items,measured);
  assert.equal(projections,1);
  assert.equal(marks.selected(),undefined);
});

test('宽屏标注靠近模型，重叠部件平分避让，移动后只能点到当前标注',()=>{
  const objects=spec.objects.map(o=>({...o,pos:[0,0,0] as [number,number,number]}));
  const model=new Assembly({...spec,objects}),marks=new Annotations(model.source);
  const f={...frame(safeView()),width:1920,height:300};
  const ctx=surface().ctx;
  const labels:{x:number;y:number}[]=[];
  ctx.fillText=(name,x,y)=>{if(name.startsWith('标记'))labels[Number(name.at(-1))]={x,y};};
  function paint(x:number) {
    f.view.x=x;
    const cam=camera(f,spec.camera,model.fit,model.reference);
    const items=model.frame(0,f.params,palette).map(p=>({
      ...p,matrix:compose(cam.matrix,p.matrix),selection:0,depth:0,
    }));
    marks.draw(ctx,f,items,cam);
    for(const [i,l] of labels.entries()) {
      assert.ok(Math.abs(l.x-cam.center[0])<f.height);
      assert.equal(marks.pick([],cam,l.x,l.y),i);
    }
    return cam;
  }
  const initial=paint(0);
  assert.equal(labels.length,2);
  assert.ok(labels[0].x<initial.center[0] && labels[1].x>initial.center[0]);
  const old=labels[0];
  const moved=paint(.15);
  assert.ok(Math.abs(labels[0].x-old.x-f.width*.15)<1e-6);
  assert.equal(marks.pick([],moved,old.x,old.y),-1);
});
