import assert from 'node:assert/strict';
import test from 'node:test';
import type { FigureSpec, Frame, Surface, View } from '../../src/features/interactive/contract.ts';
import { zoom } from '../../src/features/interactive/gesture.ts';
import { createPlot } from '../../src/features/interactive/plots/index.ts';
import { graphSpace } from '../../src/features/interactive/plots/axes.ts';
import { visibleAnchor } from '../../src/features/interactive/plots/paint.ts';
import { palette } from '../graphics.ts';

const chart: FigureSpec = {kind:'chart',values:[3,-4,1]};
const base:View={x:0,y:0,zoom:1,selected:-1,yaw:0,pitch:0};
function plot(width:number,height:number,spec:FigureSpec=chart) {
  const labels:{text:string;x:number;y:number}[]=[];
  const pen={
    globalAlpha:1,
    measureText:()=>({width:12}),
    fillText(text:string,x:number,y:number){ labels.push({text,x,y}); },
    createLinearGradient:()=>({addColorStop(){}}),
  };
  const ctx=new Proxy(pen,{ get:(target,key)=>Reflect.has(target,key)?Reflect.get(target,key):()=>{} });
  const scene=createPlot({ctx} as unknown as Surface,spec);
  const draw=(view:View,w=width,h=height)=>{
    labels.length=0;
    scene.draw({width:w,height:h,view,params:{},step:0,time:0,dpr:2,playing:false,palette});
    return scene.zoomAnchor?.();
  };
  return {draw,scene,labels};
}

test('不同长宽下放大 1.25 倍仍保留选中柱的锚点和点击目标',()=>{
  for(const [w,h] of [[358,340.09],[188,176],[260,246],[680,368],[1100,652]]){
    for(const values of [[4,-6,1],[.1,-.1,0],[0,0,0],[6,2,4]]){
      const {draw,scene}=plot(w,h,{kind:'chart',values});
      const view={...base,selected:1};
      const anchor=draw(view);
      assert.ok(anchor);
      for(const pivot of [undefined,anchor]){
        const point=draw(zoom(view,1.25,pivot?.x,pivot?.y));
        // 中心缩放会把靠近下沿的零基线移出可见范围，此时不能沿用旧命中位置。
        if (!pivot && (.5+(anchor.y-.5)*1.25)*h>h-29) {
          assert.equal(point,undefined);
          assert.equal(scene.pick?.(anchor.x*w,anchor.y*h),-1);
          continue;
        }
        assert.ok(point,JSON.stringify({w,h,values,pivot}));
        assert.equal(scene.pick?.(point.x*w,point.y*h),1);
      }
    }
  }
});
test('缩放始终锚定选中值，移出可见范围或停绘时释放命中区域',()=>{
  const {draw,scene}=plot(358,340);
  assert.equal(scene.zoomAnchor?.(),undefined);
  let view={...base,selected:1};
  const pivot=draw(view);
  assert.ok(pivot);
  for(const factor of [1.25,1.25,1.25,1.2,8,.8,.8,.5]){
    view=zoom(view,factor,pivot.x,pivot.y);
    const anchor=draw(view);
    assert.ok(anchor);
    assert.ok(Math.hypot(anchor.x-pivot.x,anchor.y-pivot.y)<1e-10);
  }
  assert.equal(draw({...base,selected:1,x:1}),undefined);
  assert.equal(draw({...base,selected:1,y:-.9}),undefined);
  const shifted=draw({...base,selected:1,x:.05,y:-.1});
  assert.ok(shifted && Math.abs(shifted.x-pivot.x-.05)<1e-10 && Math.abs(shifted.y-pivot.y+.1)<1e-10);
  assert.equal(draw(view,80,100),undefined);
  assert.equal(scene.pick?.(shifted.x*358,shifted.y*340),-1);
  assert.ok(draw(view));
  scene.dispose?.();
  assert.equal(scene.zoomAnchor?.(),undefined);
  assert.equal(scene.pick?.(pivot.x*358,pivot.y*340),-1);
});

test('滚轮和捏合以实际触点为锚，不因坐标边距而平移',()=>{
  const {draw}=plot(392,310);
  const view={...base,selected:1};
  const at=draw(view);
  assert.ok(at);
  const next=draw(zoom(view,2.4,at.x,at.y));
  assert.ok(next && Math.hypot(next.x-at.x,next.y-at.y)<1e-10);
});
test('选中谐波柱、排序柱、网络和流程树上的节点，缩放保持各自关注点',()=>{
  const graphs={nodes:['甲','乙','丙'],edges:[[0,1],[0,2]]};
  const cases:[FigureSpec,number][]=[
    [{kind:'chart',values:[1,.33,.2,.14,.11]},4], [chart,1],
    [{kind:'chart',values:[3,6,2]},0], [{kind:'network',...graphs},2],
    [{kind:'flow',...graphs},1], [{kind:'tree',...graphs},2],
  ];
  for(const [spec,selected] of cases){
    const {draw}=plot(358,340,spec);
    assert.equal(draw(base),undefined,spec.kind);
    const view={...base,selected};
    const pivot=draw(view);
    assert.ok(pivot,spec.kind);
    assert.ok(pivot.x>=0 && pivot.x<=1 && pivot.y>=0 && pivot.y<=1);
    for(const factor of [1.25,2.5,5,.75]){
      const next=draw(zoom(view,factor,pivot.x,pivot.y));
      assert.ok(next && Math.hypot(next.x-pivot.x,next.y-pivot.y)<1e-10,spec.kind);
    }
    assert.equal(draw({...view,x:1.2}),undefined);
  }
});

test('函数经过原点时可锚定原点或另一个可见函数值，视野外不接受锚点',()=>{
  const initial={width:358,height:340,view:base} as Frame;
  for(const fn of [(x:number)=>x*x,(x:number)=>-x*x,Math.sqrt]){
    const at=(view:View,x:number)=>{
      const frame={...initial,view};
      const space=graphSpace(frame,[-4,4],[-4,4]);
      return visibleAnchor(frame,{x:space.x(x),y:space.y(fn(x))});
    };
    const origin=at(base,0);
    assert.ok(origin);
    const fixed=at(base,1);
    assert.ok(fixed && fixed.x>origin.x);
    const again=at(zoom(base,4,origin.x,origin.y),0);
    assert.ok(again && Math.hypot(again.x-origin.x,again.y-origin.y)<1e-10);
    assert.equal(at(base,100),undefined);
  }
  assert.equal(visibleAnchor(initial,{x:0,y:Infinity}),undefined);
});

test('边缘标签保留负号和尾数，缩放后移出画面的数据无法误选',()=>{
  const spec:FigureSpec={kind:'chart',values:[11.1,-4.6,2.7,-1.4,9.5,3.9],labels:['甲','乙','丙','丁','戊','己']};
  const {draw,labels,scene}=plot(358,340,spec);
  draw(base);
  for(const text of ['11.1','-4.6','3.9']) assert.ok(labels.some(l=>l.text===text && l.y>38 && l.y<305 && l.x>42),text);
  const position=draw({...base,selected:5});
  assert.ok(position);
  const hit=()=>scene.pick?.(position.x*358,position.y*340);
  assert.equal(hit(),5);
  draw(zoom(base,1.25));
  assert.ok(!labels.some(l=>l.text==='3.9'||l.text==='己'));
  assert.notEqual(hit(),5);
});
