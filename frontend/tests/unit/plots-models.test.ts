import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plotDefinition } from '../../src/features/interactive/plots/definition.ts';
import { descent, forward, sortSteps, squareSum, amplitudeSpectrum } from '../../src/features/interactive/plots/models.ts';

test('参数标签与默认值分离，模型提供的覆盖值不会改写其他图示或修改网格外的默认值', () => {
  for (const kind of ['gradient', 'fourier', 'neural', 'function', 'algorithm', 'network', 'tree', 'flow', 'chart'] as const) {
    const spec = { kind, values: [1, 2, 3], nodes: ['甲', '乙'], edges: [[0, 1]], params: { rate: .6 } };
    const def = plotDefinition(spec);
    assert.ok(def.maxStep > 0 && def.rate > 0 && def.controls.length);
    for (const { min, max, step, initial } of def.controls) {
      assert.ok(initial >= min && initial <= max && step > 0);
      const tick = (initial - min) / step;
      assert.ok(Math.abs(tick - Math.round(tick)) < 1e-8);
    }
  }
  assert.equal(plotDefinition({ kind: 'gradient', params: { rate: .7 } }).controls[0].initial, .2);
  assert.throws(() => plotDefinition({ kind: 'solar' }));
});

test('二次函数的梯度迭代准确区分单调、交替收敛、振荡和发散，并能直接跳步', () => {
  const s = (rate: number, step: number) => descent({ rate, curvature: 2, x0: 4 }, step);
  assert.deepEqual([0, 1, 2, 3].map(k => s(.25, k).x), [4, 2, 1, .5]);
  assert.equal(s(.5, 1).x, 0);
  assert.equal(s(.5, 0).loss, 16);
  assert.deepEqual([0, 1, 2, 3].map(k => s(.75, k).x), [4, -2, 1, -.5]);
  assert.match(s(.75, 1).regime, /收敛/);
  assert.equal(s(1, 17).x, -4);
  assert.match(s(1, 1).regime, /振荡|震荡/);
  assert.equal(s(1.5, 4).x, 64);
  assert.match(s(1.5, 1).regime, /发散/);
  assert.equal(descent({ rate: 3, curvature: 4, x0: 0 }, 5).loss, 0);
});

test('方波仅含奇次谐波，按每周期 128 点采样计算的单边 DFT 与解析振幅逐项相符', () => {
  for (const terms of [1, 5, 16]) {
    const signal = Float64Array.from({ length: 128 }, (_, k) => squareSum(k / 128, terms, .75));
    const values = amplitudeSpectrum(signal);
    assert.equal(values.length, 65);
    values.forEach((v, k) => {
      const actual = k % 2 === 1 && k < terms * 2 ? 3 / (Math.PI * k) : 0;
      assert.ok(Math.abs(v - actual) < 1e-11);
    });
    assert.ok(Math.abs(signal[0]) < 1e-10 && Math.abs(signal[64]) < 1e-10);
  }
  assert.deepEqual([...amplitudeSpectrum(Float64Array.of(1, 3, 1, 3))].map(v => +v.toFixed(6)), [2, 0, 1]);
});

test('前向传播的中间量符合显示公式，负的线性响应按 ReLU 截断，输出严格在 0 与 1 之间', () => {
  const p = { input: -1.25, weight: 1.5, bias: -.25 };
  const result = forward(p);
  assert.equal(result.raw[0], p.input * p.weight + p.bias);
  assert.equal(result.hidden[0], 0);
  assert.deepEqual(result.hidden, result.raw.map(x => Math.max(0, x)));
  assert.equal(result.logit, .9 * result.hidden[0] - .7 * result.hidden[1] + .6 * result.hidden[2] + .05);
  assert.equal(result.output, 1 / (1 + Math.exp(-result.logit)));
  for (const sign of [-1, 0, 1]) {
    const value = forward({ input: 5 * sign, weight: 5, bias: -5 }).output;
    assert.ok(value > 0 && value < 1);
  }
});

test('冒泡排序每帧只比较或交换相邻位置，重复值保持相对次序，升序和降序都不会修改原数组', () => {
  const samples = [[2, 1], [6, -2, 6, 0, 4, 9], Array.from({ length: 16 }, (_, i) => 16 - i)];
  for (const sample of samples) for (const direction of [1, -1]) {
    const values = Object.freeze([...sample]);
    const steps = sortSteps(values, direction);
    assert.equal(steps.length, plotDefinition({ kind: 'algorithm', values: sample }).maxStep + 1);
    let count = 0;
    for (let i = 0; i < steps.length - 1; i += 2) {
      const cur = steps[i], after = steps[i + 1], expected = [...cur.ids];
      assert.ok(cur.at >= 0 && cur.at + 1 < values.length);
      const a = cur.at, b = a + 1;
      if ((values[expected[a]] - values[expected[b]]) * direction > 0) {
        [expected[a], expected[b]] = [expected[b], expected[a]];
        count++;
      }
      assert.deepEqual(after.ids, expected);
      assert.equal(after.swaps, count);
      assert.deepEqual(steps[i + 2].ids, expected);
    }
    assert.deepEqual(steps.at(-1)!.ids, sample.map((_, i) => i).sort((a,b) => direction * (values[a] - values[b])));
    assert.deepEqual(sample, values);
  }
});
