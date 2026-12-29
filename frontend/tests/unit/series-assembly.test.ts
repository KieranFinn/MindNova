import test from 'node:test';
import assert from 'node:assert/strict';
import { motion, piece, palette } from '../graphics.ts';
import type { Model } from '../../src/features/interactive/contract.ts';
import { definition, startingState, validateSpec } from '../../src/features/interactive/state.ts';
import { liveSpec } from '../../src/features/interactive/machine.ts';
import { lessonFor } from '../../src/features/interactive/lesson.ts';
import { PlayerInput } from '../../src/features/interactive/playerInput.ts';
import { Assembly } from '../../src/features/interactive/scene/model.ts';

test('集合在同一时间点更新数量、位置、镜头、范围和讲解，坏输入不改变现场', () => {
  const model: Model = {
    ...motion, title:'观测值', controls:[{key:'level',label:'基准',min:0,max:6,initial:1,step:1,range:'series'}],
    objects:[{ ...piece, count:'length',pos:['i','at(i)',0] }], readings:[],
    programs:{length:['$length'],i:['$i'],'at(i)':['$i','at']},
    logic:{series:[1,2,3],ordered:true,limit:8,state:{},derive:{},markers:{},code:{},
      rules:[{id:'finish',when:1,set:{},stop:true,repeat:1}]},
    walk:{given:'原例',aim:'观测',review:'已核对',changes:[],steps:[]},
    narration:{given:'当前 {series}',aim:'基准 {level}',rules:{
      finish:{title:'读数',clue:'{length} 项',why:'由输入决定',result:'{series}',otherwise:'其他',focus:['point']}}},
  };
  assert.ok(validateSpec(model));
  const assembly=new Assembly(model);
  let state=startingState(model);
  let lesson=lessonFor(liveSpec(model,state));
  const input=new PlayerInput(()=>({spec:model,state,def:definition(model),lesson,worker:undefined,
    prepareInput:p=>assembly.prepareInput(p)}),(next,plan)=>{state=next;lesson=plan!;});
  const placement=()=>assembly.frame(0,state.params,palette).map(item=>item.matrix.o[1]);
  assert.deepEqual(placement(),[1,2,3]);
  const original=assembly.fit;
  assert.equal(input.series([1,4,35]),undefined);
  assert.deepEqual(placement(),[1,4,35]);
  assert.ok(assembly.fit.half[1]>original.half[1]);
  assert.equal(input.series([0,1,4,35,36]),undefined);
  assert.equal(input.parameter('level',35),undefined);
  assert.deepEqual(placement(),[0,1,4,35,36]);
  assert.equal(lesson.chapters[0].decision?.clue,'5 项');
  assert.equal(liveSpec(model,state).walk?.aim,'基准 35');
  assert.equal(liveSpec(model,state).walk?.steps[0].result,'[0, 1, 4, 35, 36]');
  const restored=startingState(model,JSON.parse(JSON.stringify(state)));
  assert.equal(restored.params.level,35);
  assert.deepEqual(assembly.frame(0,restored.params,palette).map(p=>p.matrix.o[1]),state.series);
  const valid=state;
  assert.match(input.series([5,3])!,/升序/);
  assert.match(input.series([1e6])!,/范围/);
  assert.equal(state,valid);
  assert.equal(input.series([3]),undefined);
  assert.deepEqual(placement(),[3]);
  assert.equal(lesson.chapters[0].decision?.clue,'1 项');
});
