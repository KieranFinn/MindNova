import test from 'node:test';
import assert from 'node:assert/strict';
import type { Logic, Rule } from '../../src/features/interactive/contract.ts';
import { execute } from '../../src/features/interactive/execution.ts';

const move:Rule={id:'move',when:1,set:{pos:'next'},repeat:1,stop:false};
const halt:Rule={id:'halt',when:'arrived',set:{},repeat:1,stop:true};
const model:Logic={
  limit:96,state:{pos:0},derive:{},markers:{},rules:[move,halt],
  code:{next:['$pos',1,'+','$goal','min'],arrived:['$pos','$goal','eq']},
};

test('边界不产生原地推进事件，停止规则保持自己的编号和讲解位置',()=>{
  for(let goal=0;goal<=6;goal++){
    const steps=execute(model,{goal});
    assert.deepEqual(steps.map(x=>x.id),[...Array(goal).fill('move'),'halt']);
    assert.equal(steps.at(-1)!.after.pos,goal);
    assert.equal(steps.at(-1)!.after.tick,goal+1);
  }
  const grouped=execute({...model,rules:[{...move,repeat:8},halt]},{goal:2});
  assert.deepEqual(grouped.map(x=>[x.id,x.after.tick]),[['move',2],['halt',3]]);
});

test('不能猜测多个出口、无条件兜底或周期状态，计时等待可以继续',()=>{
  assert.throws(()=>execute({...model,rules:[move,halt,{...halt,id:'also'}]},{goal:0}),/多条/);
  assert.throws(()=>execute({...model,rules:[move,{...halt,when:1}]},{goal:0}),/停止条件/);
  assert.throws(()=>execute({...model,code:{...model.code,next:[1,'$pos','-']}},{goal:0}),/回到/);
  assert.throws(()=>execute({...model,rules:[{...move,repeat:0},halt]},{goal:1}));
  const clock=execute({...model,code:{wait:['$tick',4,'lt'],clock:['$tick']},derive:{clock:'clock'},
    rules:[{...move,when:'wait',set:{}},{...halt,when:1}]},{});
  assert.equal(clock.length,5);
  assert.equal(clock.at(-1)!.after.clock,5);
});

test('数列可以独立推进，终止写入同步刷新派生量',()=>{
  const frames=execute({...model,series:[16,49],derive:{reading:'read'},
    code:{read:['$pos','at'],guard:[0,'at',40,'lt']},
    rules:[{...move,when:'guard',set:{},swap:[0,1]},{...halt,when:1,set:{pos:1},write:[1,50]}]},{});
  assert.equal(frames[1].before.reading,49);
  assert.equal(frames[1].after.reading,50);
});

import { groups } from '../../src/features/interactive/motionGroups.ts';
import { sampleTrace } from '../../src/features/interactive/machine.ts';

test('连续插值按完整周期合并，离散迭代和原始位置不丢失',()=>{
  const m:Logic={limit:96,markers:{},state:{pos:0,phase:0},derive:{},code:{
    ...model.code,more:['$phase',1,'lt'],motion:['$phase',.1,'+',1,'min']},
    rules:[halt,{...move,id:'progress',when:'more',set:{phase:'motion'}},
      {...move,set:{pos:'next',phase:0}}]};
  const params={goal:6}, steps=execute(m,params);
  assert.equal(steps.length,73);
  assert.deepEqual([...new Set(groups(m,steps))],[0,12,24,36,48,60,72]);
  assert.ok(Math.abs(sampleTrace(m,params,.25/steps.length).value('phase')-.025)<1e-8);
  assert.equal(sampleTrace(m,params,1).value('pos'),6);
  const discrete=execute(model,params);
  assert.equal(new Set(groups(model,discrete)).size,discrete.length);
  const marked:Logic={...m,rules:m.rules.map(r=>({...r,presentation:'step'}))};
  assert.equal(new Set(groups(marked,execute(marked,params))).size,73);
});
