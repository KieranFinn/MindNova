import assert from 'node:assert/strict';
import test from 'node:test';
import type { Model } from '../../src/features/interactive/contract.ts';
import { Assembly } from '../../src/features/interactive/scene/model.ts';
import { motion, piece, palette } from '../graphics.ts';

const route:Model = {
  ...motion,
  programs: { slide:['$u','$rate','*','$t','+'], index:['$i'], ramp:['$u'] },
  controls:[...motion.controls, {...motion.controls[0], key:'extra'}],
  objects:[{ ...piece,type:'tube',curve:['slide',0,0],radius:.02 }],
};

test('几何只在当前场景复用，时间或相关参数变化时更新，配色和无关参数不重算',()=>{
  const first=new Assembly(route), other=new Assembly(route);
  const p={rate:1,extra:.2};
  const mesh=first.frame(5,p,palette)[0].mesh, stamp=mesh.stamp;
  assert.notEqual(other.frame(5,p,palette)[0].mesh,mesh);
  first.frame(5,{...p,extra:1.5},{...palette,dark:true});
  assert.equal(mesh.stamp,stamp);
  first.frame(5,p,palette);
  p.rate=1.5;
  first.frame(5,p,palette);
  assert.equal(mesh.stamp,stamp+1);
  assert.ok(Math.abs(mesh.box.center[0]-5.75)<1e-5);
  first.frame(6,p,palette);
  assert.equal(mesh.stamp,stamp+2);
  assert.ok(Math.abs(mesh.box.center[0]-6.75)<1e-5);
});

test('连续 129 帧原地复用网格，不积累历史帧，零实例不绘制',()=>{
  const source = new Assembly(route), p={rate:1,extra:.2};
  const first=source.frame(0,p,palette)[0].mesh;
  for(let i=1;i<=128;i++) assert.equal(source.frame(i/16,p,palette)[0].mesh,first);
  const vanishing=new Assembly({...route,objects:[{...route.objects[0],count:0}]});
  assert.deepEqual(vanishing.frame(1,p,palette),[]);
});

test('暂停时重用坐标，原地调参、换主题和失败后重试都不使用旧值',()=>{
  const scene=new Assembly(motion);
  const values={rate:.25};
  const frame=scene.frame(1,values,palette);
  assert.equal(frame[0].matrix.o[0],3);
  assert.equal(frame,scene.frame(1,{...values},palette));
  values.rate=.5;
  const moved=scene.frame(1,values,palette);
  assert.equal(moved[0].matrix.o[0],2);
  assert.notEqual(frame,moved);
  let reads=0;
  assert.throws(()=>scene.frame(1,{get rate(){reads++;return .5;}},palette));
  assert.equal(reads,0);
  const retried=scene.frame(1,values,palette);
  assert.notEqual(retried,moved);
  assert.equal(retried[0].matrix.o[0],2);
  const dark=scene.frame(1,values,{...palette,accent:'#ffcc33'});
  assert.notDeepEqual(retried[0].color,dark[0].color);
  assert.equal(dark[0].mesh,retried[0].mesh);
});

test('重复体按依赖共用或分开采样，超过实例预算立即终止',()=>{
  const p={rate:1,extra:.2};
  const body={...route.objects[0],count:8};
  const shared = new Assembly({...route,objects:[body]});
  assert.equal(new Set(shared.frame(1,p,palette).map(i=>i.mesh)).size,1);
  const split = new Assembly({...route,objects:[{...body,curve:['ramp','index',0]}]});
  const instances=split.frame(1,p,palette);
  assert.equal(new Set(instances.map(i=>i.mesh)).size,8);
  for (let i=0;i<8;i++) assert.ok(Math.abs(instances[i].mesh.box.center[1]-i)<1e-5);
  assert.throws(()=>new Assembly({...route,objects:Array.from({length:8},(_,i)=>({...piece,id:'part'+i,count:96}))}),/过多/);
});
