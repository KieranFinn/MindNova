import assert from 'node:assert/strict';
import test from 'node:test';
import { PendingPlaces } from '../../src/app/pendingPlaces.ts';
import type { Placement } from '../../src/shared/types/structure.ts';

function edit<T>(values: Map<string, T>) {
  const pending = new PendingPlaces<T>();
  const apply = (next: [string, T][]) => pending.stage(
    new Map(next), id => values.get(id)!, patch => patch.forEach((value, id) => values.set(id, value)),
  );
  return { pending, apply, values };
}

test('两个来源一起摆放，一个立即移回来，连续失败时按各自原位回退', () => {
  const { pending, apply, values } = edit<Placement>(new Map([['甲', 'main'], ['乙', 'independent']]));
  const both = apply([['甲', 'independent'], ['乙', 'independent']]);
  const first = apply([['甲', 'main']]);
  both(false);
  assert.equal(values.get('甲'), 'main');
  assert.equal(values.get('乙'), 'independent');
  first(false);
  assert.deepEqual([...values], [['甲', 'main'], ['乙', 'independent']]);
  assert.deepEqual([...pending.keys()], []);
});

test('先拖动、再整理、再拖动，八种成功失败组合均回到最后写入的坐标', () => {
  for (let mask = 0; mask < 8; mask++) {
    const { pending, apply, values } = edit<number | null>(new Map([['甲', 10], ['乙', 20]]));
    const move = apply([['甲', 11]]);
    const reset = apply([['甲', null], ['乙', null]]);
    const latest = apply([['甲', 12]]);
    move(Boolean(mask & 1));
    assert.deepEqual([...values.values()], [12, null]);
    reset(Boolean(mask & 2));
    assert.equal(values.get('甲'), 12, '整理响应不应打断后来的拖动');
    latest(Boolean(mask & 4));
    assert.equal(values.get('甲'), mask & 4 ? 12 : mask & 2 ? null : mask & 1 ? 11 : 10);
    assert.equal(values.get('乙'), mask & 2 ? null : 20);
    assert.deepEqual([...pending.keys()], []);
  }
});

test('失败只还原目标节点，后来的手动位置和其他节点保持不变', () => {
  const { pending, apply, values } = edit<number | null>(new Map([['甲', null], ['乙', 10]]));
  const back = apply([['甲', 40]]);
  const another = apply([['乙', 21]]);
  values.set('新起点', 90);
  back(false);
  another(true);
  assert.deepEqual([...values], [['甲', null], ['乙', 21], ['新起点', 90]]);
  assert.deepEqual([...pending.keys()], []);
});
