import assert from 'node:assert/strict';
import test from 'node:test';
import { recallFrame, storeFrame } from '../../src/features/interactive/custom/cache.ts';
import type { Command, Input } from '../../src/features/interactive/custom/program.ts';

const frame: Input = { w: 320, h: 192, t: 5, a: 1, b: 2, c: 3 };
const program = 'line(a,b,w,h,c);';
const data: Command[] = [{ name: 'line', args: [1, 2, 320, 192, 3] }];

test('自定义画布只复用同一对话中程序、尺寸、时间、全部参数相等的数值输出', () => {
  const first = Object.freeze({}), another = Object.freeze({});
  storeFrame(first, program, { data, frame });
  assert.deepEqual(recallFrame(first, program, { ...frame }), { data, frame });
  assert.equal(recallFrame(another, program, frame), undefined);
  assert.equal(recallFrame(first, program + ' ', frame), undefined);
  for (const key of Object.keys(frame) as (keyof Input)[]) {
    assert.equal(recallFrame(first, program, { ...frame, [key]: frame[key] + 0.001 }), undefined);
  }
  storeFrame(undefined, program, { frame, data });
  assert.equal(recallFrame(undefined, program, frame), undefined);
});

test('只留最近使用的 128 帧，允许缓存没有图元的有效结果', () => {
  const scope = {};
  const tick = (t: number) => ({ ...frame, t });
  for (let t = 0; t < 128; ++t) storeFrame(scope, program, { data: [], frame: tick(t) });
  assert.deepEqual(recallFrame(scope, program, tick(0))?.data, []);
  storeFrame(scope, program, { data, frame: tick(128) });
  assert.equal(recallFrame(scope, program, tick(1)), undefined);
  assert.deepEqual(recallFrame(scope, program, tick(0))?.data, []);
});

test('每帧最多缓存 512 个图元，每个对话最多 8192 个，重复写入不会重复计数', () => {
  const scope = {};
  const shapes = Array(512).fill(data[0]);
  const add = (t: number) => storeFrame(scope, program, { frame: { ...frame, t }, data: shapes });
  for (let t = 0; t < 16; ++t) { add(t); add(t); }
  assert.deepEqual(recallFrame(scope, program, { ...frame, t: 0 })?.data, shapes);
  add(16);
  assert.equal(recallFrame(scope, program, { ...frame, t: 1 }), undefined);
  const extra = { ...frame, t: 17 };
  storeFrame(scope, program, { frame: extra, data: [...shapes, data[0]] });
  assert.equal(recallFrame(scope, program, extra), undefined);
  assert.equal(recallFrame(scope, program, { ...frame, t: 0 })?.data.length, 512);
});
