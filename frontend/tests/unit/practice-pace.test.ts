import assert from 'node:assert/strict';
import test from 'node:test';
import { AnswerClock, measured, needsBreak, planAhead } from '../../src/features/practice/pace.ts';
import type { Practice } from '../../src/features/practice/model.ts';

test('同一模型随答速和实测等待时间调整提前量，换连接不继承耗时',()=>{
  const fallback=planAhead(4,10);
  measured(3, 40_000, 5);
  assert.deepEqual(planAhead(3,4),{lead:8,batch:5});
  assert.deepEqual(planAhead(3,60),{lead:2,batch:2});
  assert.ok(planAhead(3,8).lead>planAhead(3,16).lead);
  measured(3, 5_000, 5);
  assert.ok(planAhead(3,8).lead<8);
  assert.deepEqual(planAhead(4,10),fallback);
});

test('计时不吸收后台、跨组和三分钟以上的离开时间',()=>{
  const clock = new AnswerClock();
  clock.start('a',1_000);
  assert.equal(clock.pick('a',6_000),5);
  clock.pause();
  assert.equal(clock.pick('a',70_000),5);
  assert.equal(clock.pick('a',290_000),5);
  assert.equal(clock.pick('b',300_000),0);
  assert.equal(clock.pick('b',320_000),20);
});

test('按实际题序遇到三次连续错误时暂停加题，排除存疑题',()=>{
  const row = {items:[{correct:0},{correct:1},{correct:2}],rounds:[[2,1,0]],
    orders:[[1,0,2]],cursor:3,disputed:[]} as unknown as Practice;
  assert.ok(needsBreak(row));
  assert.ok(!needsBreak({...row,disputed:[1]}));
  assert.ok(!needsBreak({...row,rounds:[[2,1,2]]}));
});
