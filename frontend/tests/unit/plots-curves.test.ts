import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extent, graphSpace, graphSamples, ticks } from '../../src/features/interactive/plots/axes.ts';
import { barAxis } from '../../src/features/interactive/plots/bars.ts';
import { Equations } from '../../src/features/interactive/scene/math.ts';
import { motion } from '../graphics.ts';
import type { Frame } from '../../src/features/interactive/contract.ts';

const frame = { width: 360, height: 252, view: { zoom: 1, x: 0, y: 0 } } as Frame;
const space = graphSpace(frame, [-4, 4], [-4, 4]);

test('平移缩放不改变坐标的反投影，极端刻度也不会死循环', () => {
  for (const v of [frame, { ...frame, view: { ...frame.view, zoom: 5, x: .3, y: -.7 } }]) {
    const s = graphSpace(v, [-Math.PI, Math.PI], [-4, 2]);
    for (const x of [0, 1, 2]) assert.ok(Math.abs(x - s.readX(s.x(x))) < 1e-12);
  }
  for (const m of [.00000001, 1, 53, 1e32]) {
    const list = ticks(-m, m, 4);
    assert.ok(list.length > 1 && list.length < 20);
    assert.ok(list.includes(0));
  }
});

test('缩放锚定手指下的数学坐标，坐标边距不会造成漂移', () => {
  const x = frame.width * .65, y = frame.height * .35;
  const next = graphSpace({ ...frame, view: { ...frame.view, zoom: 3, x: -.3, y: .3 } }, [-4, 4], [-4, 4]);
  assert.ok(Math.abs(next.x(space.readX(x)) - x) < 1e-8);
  assert.ok(Math.abs(next.y(space.readY(y)) - y) < 1e-8);
});

test('柱状图不会因极小数值导致刻度溢出，正负柱和零点位置正确', () => {
  for (const base of [Number.MIN_VALUE, 1e-320, 1e-160, 1e-6, 1, 1e5]) {
    const values = [-base, 0, 2 * base];
    const g = barAxis(frame, values, 1);
    assert.ok(Math.abs(g.y(values[0]) - (frame.height - 53)) < .01);
    assert.ok(Math.abs(g.y(values[2]) - 52) < .01);
    assert.ok(g.y(0) > g.y(base) && g.y(0) < g.y(-base));
    assert.ok(g.marks.every(Number.isFinite));
    assert.ok(g.marks.includes(0));
    assert.equal(g.marks.length, new Set(g.marks).size);
  }
  const zero = barAxis(frame, [0, 0], .5);
  assert.equal(zero.y(0), frame.height - 42);
  assert.equal(barAxis(frame, [1, 2], 1).y(0), frame.height - 42);
});

test('渐近线和定义域缺口不会被画成跨越视窗的直线', () => {
  const programs = {
    '1/(u-.017)': [1,'$u',.017,'-','/'], 'tan(u)':['$u','tan'], '1/u':[1,'$u','/'],
    'sign(u-.017)': ['$u',.017,'gt','$u',.017,'lt','-'], 'floor(u)':['$u','floor'],
  };
  const formulas=new Equations({...motion,programs});
  for (const expression of Object.keys(programs)) {
    const samples = graphSamples(space, x => {
      formulas.sample(x);
      try { return formulas.value(expression); } catch { return NaN; }
    });
    assert.ok(Array.from(samples).some(Number.isNaN), expression);
    let last = NaN;
    for (const y of samples) {
      if (Number.isFinite(y + last)) {
        const pole = (y < space.top && last > space.bottom) || (last < space.top && y > space.bottom);
        assert.equal(pole, false);
      }
      last = y;
    }
  }
  assert.ok(!Array.from(graphSamples(space, x => x * 180)).some(Number.isNaN));
});

test('函数取值范围提供容错，极大值、常量、定义域为空都不会让坐标落入无穷', () => {
  for (const f of [Math.sqrt, (x: number) => Math.exp(99 * x), () => NaN, () => 2, () => 0, () => -6]) {
    const [lo, hi] = extent(f);
    assert.ok(Number.isFinite(lo) && Number.isFinite(hi) && lo < hi);
  }
});
