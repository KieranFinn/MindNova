import test from 'node:test';
import assert from 'node:assert/strict';
import type { FigureSpec, Logic, WalkStep } from '../../src/features/interactive/contract.ts';
import { liveSpec } from '../../src/features/interactive/machine.ts';
import { lessonFor } from '../../src/features/interactive/lesson.ts';
import { motion } from '../graphics.ts';

const finish={id:'finish',when:1,set:{},repeat:1,stop:true};
const update={id:'update',when:'more',set:{position:'next'},repeat:1,stop:false};
const logic:Logic={trace:'position',state:{position:4},derive:{},markers:{},limit:7,
  code:{more:['$tick',6,'lt'],next:['$position',1,'$rate','-','*']},rules:[update,finish]};
const sentence={title:'第{after.tick}次',clue:'位置{position}',why:'按比例更新',otherwise:'不满足条件',
  result:'位置从{position}变到{after.position}。'};
const spec:FigureSpec={kind:'chart',logic,values:[4,2,1,.5,.25,.125,.0625],
  walk:{given:'初值',aim:'轨迹',changes:[],steps:[],review:'已核对'},
  narration:{given:'学习率{rate}',aim:'轨迹',rules:{update:sentence,
    finish:{...sentence,result:'最终状态为{position}。'}}}};
const marks=(step:WalkStep)=>step.resultMarks!.map(([start,end])=>step.result.slice(start,end));

test('迭代只突出同一步的新值，保留负号和小数，不用上一步讲解冒充旧值',()=>{
  const run=(rate:number)=>lessonFor(liveSpec(spec,{params:{rate}})).chapters;
  const chapters=run(.5);
  assert.equal(chapters[4].example,undefined);
  assert.deepEqual(chapters.map(c=>c.focus[0]),[1,2,3,4,5,6,6]);
  assert.equal(chapters.find(c=>c.focus[0]===6)?.title,'第6次');
  assert.equal(chapters[4].decision!.result,'位置从0.25变到0.125。');
  assert.deepEqual(marks(chapters[4].decision!),['0.125']);
  assert.equal(chapters[6].decision!.result,'最终状态为0.0625。');
  assert.deepEqual(marks(chapters[6].decision!),[]);
  assert.deepEqual(marks(run(2.5)[4].decision!),['-30.375']);
  assert.deepEqual(marks(run(1)[1].decision!),[]);
  assert.deepEqual(marks(run(1e-10)[0].decision!),[]);
});

test('相同数字出现在参数、旧值、下标或其他位置时只突出发生变化的引用',()=>{
  const changed={...spec,logic:{...logic,trace:undefined,series:[4,4,8],rules:[
    {...finish,write:[1,8] as [number,number],set:{position:8}}]},
    narration:{...spec.narration!,rules:{finish:{...sentence,
      result:'第{after.tick}步，{rate} 和 8 保持，{series} → {after.series}，位置{position}变为{after.position}。'}}}};
  const step=liveSpec(changed,{params:{rate:8}}).walk!.steps[0];
  assert.equal(step.result,'第1步，8 和 8 保持，[4, 4, 8] → [4, 8, 8]，位置4变为8。');
  assert.deepEqual(marks(step),['8','8']);
  assert.deepEqual(step.resultMarks!.map(([i])=>i),[step.result.indexOf('8, 8]'),step.result.lastIndexOf('8')]);
});

test('连续三维运动按整段起点和终点比较，保持静态案例的原文对照',()=>{
  const scene:FigureSpec={...motion,walk:spec.walk,narration:spec.narration,
    logic:{...logic,trace:undefined,rules:[{...update,presentation:'motion'},finish]}};
  const steps=liveSpec(scene,{params:{rate:.5}}).walk!.steps;
  for(const step of steps.slice(0,-1)){
    assert.equal(step.result,'位置从4变到0.0625。');
    assert.deepEqual(marks(step),['0.0625']);
  }
  const saved={...spec,logic:undefined,narration:undefined,walk:{...spec.walk!,steps:[
    {title:'观察',focus:[0],clue:'初值',why:'观察',result:'读数',reject:[]},
    {title:'结论',focus:[1],clue:'读数',why:'观察',result:'保持',reject:[]},
  ]}};
  assert.deepEqual(lessonFor(saved).chapters[1].example,['读数','保持']);
});
