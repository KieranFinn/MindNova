import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Frame, Model } from '../../src/features/interactive/contract.ts';
import { Assembly } from '../../src/features/interactive/scene/model.ts';
import { Equations } from '../../src/features/interactive/scene/math.ts';
import { camera, compose } from '../../src/features/interactive/scene/space.ts';
import { pickSolid } from '../../src/features/interactive/scene/projection.ts';
import { offlineDocument } from '../../src/features/interactive/offlineDocument.ts';
import { validateSpec, startingState } from '../../src/features/interactive/state.ts';
import { motion, piece, palette } from '../graphics.ts';

test('场景保留字、依赖顺序和运算预算在独立显示之前同样检查',()=>{
  for(const key of ['sin','exp','min','pow','constructor','t','u','i','n','pi']){
    assert.equal(validateSpec({...motion,vars:{[key]:0}}),undefined,key);
    assert.equal(validateSpec({...motion,controls:[{...motion.controls[0],key}]}),undefined,key);
  }
  const programs={...motion.programs,prev:['$y'],sum:['$x',1,'+']};
  assert.ok(validateSpec({...motion,programs,vars:{y:0,x:'prev',z:'sum'}}));
  for(const vars of [{x:'prev',y:0},{x:'sum'},{x:'prev',y:'sum'}])
    assert.equal(validateSpec({...motion,programs,vars}),undefined);
  assert.throws(()=>new Equations({...motion,programs:{...programs,unused:['$z']}}));
  assert.throws(()=>new Equations({...motion,programs:{...programs,unused:Array(81).fill(0)}}));
});

test('实例序号只用于对应几何，连续帧数值互不串用，越界坐标及时停止绘制',()=>{
  const spec:Model={...motion,objects:[
    {...piece,count:3,pos:['x','y','copies']},{...piece,id:'next',count:2,pos:['index',1,0]}],
    programs:{x:['$i','$rate','*'],y:['$t'],index:['$i'],copies:['$n']}};
  const scene=new Assembly(spec);
  const first=scene.frame(2,{rate:1},palette),second=scene.frame(.25,{rate:4},palette);
  assert.equal(first.length,5);
  assert.deepEqual(first[2].matrix.o,[2,2,3]);
  assert.deepEqual(second[2].matrix.o,[8,.25,3]);
  assert.deepEqual(second[3].matrix.o,[0,1,0]);
  assert.deepEqual(second[4].matrix.o,[1,1,0]);
  assert.throws(()=>scene.frame(3,{rate:1e7},palette),/显示范围/);
  assert.throws(()=>scene.frame(1,{rate:Infinity},palette),/定义域/);
  assert.deepEqual(scene.frame(2,{rate:1},palette)[2].matrix.o,first[2].matrix.o);
});

test('投影重叠时选择前方实体，透明物体、平移、缩放和次序不破坏深度判断',()=>{
  const view=startingState(motion).view;
  for(const opacity of [1,.25]){
    const scene=new Assembly({...motion,objects:[piece,{...piece,id:'front',pos:[0,0,2],opacity}]});
    for(const offset of [{},{x:.2,y:-.12},{zoom:.75},{zoom:3}]){
      const cam=camera({width:240,height:200,view:{...view,...offset}} as Frame,[0,0],scene.fit,scene.reference);
      const solids=scene.frame(1,{rate:.5},palette).map(item=>({...item,
        matrix:compose(cam.matrix,item.matrix),depth:0,selection:0}));
      const hit=()=>pickSolid(solids,cam,cam.center[0],cam.center[1]);
      assert.equal(hit(),opacity===1?1:0);
      solids.reverse();
      assert.equal(hit(),opacity===1?1:0);
      assert.equal(pickSolid(solids,cam,-900,-900),-1);
    }
  }
});

test('独立文件只嵌入数据和指定播放器，正文不能插入脚本、资源或替换主题',()=>{
  const data={version:1,spec:{...motion,title:'标题 & 标注 </script><img src="x">',guide:'说明\u2029<iframe>'},state:{}};
  const file=offlineDocument('bad" attr="value','figure',data,
    {css:'body{color:red}',js:'void 0',cssHash:'css',jsHash:'js'});
  assert.match(file,/data-theme="light"/);
  assert.match(file,/script-src 'sha256-js'/);
  assert.match(file,/style-src 'sha256-css'/);
  for(const policy of ['default-src','connect-src','frame-src','form-action','object-src','worker-src','script-src-attr'])
    assert.ok(file.includes(policy+" 'none'"));
  assert.equal((file.match(/<script/g)??[]).length,2);
  assert.doesNotMatch(file,/<iframe|<img|attr="value"|\u2029/);
  const payload=file.match(/id="data">(.+?)<\/script>/)?.[1];
  assert.ok(payload);
  assert.deepEqual(JSON.parse(payload),data);
});
