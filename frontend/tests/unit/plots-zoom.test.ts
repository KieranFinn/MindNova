import assert from 'node:assert/strict';
import test from 'node:test';
import type { FigureSpec, Frame, Surface, View } from '../../src/features/interactive/contract.ts';
import { zoom } from '../../src/features/interactive/gesture.ts';
import { createPlot } from '../../src/features/interactive/plots/index.ts';

function plot(width: number, height: number, params: Frame['params'], step: number, spec: FigureSpec = { kind: 'gradient' }) {
  const labels: { text: string; x: number; y: number }[] = [];
  const clip = { left: 0, right: 0, top: 0, bottom: 0 };
  const marker = { x: NaN, y: NaN, radius: 0 };
  const base: View = { x: 0, y: 0, zoom: 1, selected: -1, yaw: 0, pitch: 0 };
  const pen = {
    globalAlpha: 1,
    rect(x: number, y: number, w: number, h: number) {
      Object.assign(clip, { left: x, right: x + w, top: y, bottom: y + h });
    },
    arc(x: number, y: number, radius: number) {
      if (radius === 11) Object.assign(marker, { x, y, radius });
    },
    measureText: () => ({ width: 12 }),
    fillText(text: string, x: number, y: number) { labels.push({ text, x, y }); },
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  const ctx = new Proxy(pen, {
    get: (target, key) => Reflect.has(target, key) ? Reflect.get(target, key) : () => {},
  });
  const scene = createPlot({ ctx } as unknown as Surface, spec);
  const draw = (view: View) => {
    labels.length = 0;
    marker.x = marker.y = NaN;
    scene.draw({ width, height, view, params, step, time: step / 2, dpr: 2, playing: false, palette: {} as Frame['palette'] });
    return { point: { ...marker }, anchor: scene.zoomAnchor?.() };
  };
  return { draw, base, clip, scene, labels };
}

test('Android 竖屏和历史中心缩放 1.25 倍均保留整个圆点、最低点和点击目标', () => {
  for (const [w, h] of [[358, 340.09], [188, 176], [260, 246], [680, 368], [1100, 652]]) {
    for (const [rate, x0, curvature, step] of [
      [.6, 4, 1.5, 1], [.2, 4, 1.5, 0], [1, -6, 2, 3], [.01, 0, 1, 8],
      [3, 6, 4, 28], [.7, -6, 1.5, 10], [.1, .1, .1, 1],
    ]) {
      const { draw, base, clip, scene } = plot(w, h, { rate, x0, curvature }, step);
      const { anchor } = draw(base);
      for (const pivot of [undefined, anchor]) {
        const result = draw(zoom(base, 1.25, pivot?.x, pivot?.y));
        const { point: p } = result;
        const key = [w, h, rate, x0, curvature, step].join('/');
        assert.ok(p.x >= clip.left + p.radius && p.x <= clip.right - p.radius, key + ' 水平');
        assert.ok(p.y >= clip.top + p.radius && p.y <= clip.bottom - p.radius, key + ' 垂直');
        assert.ok(result.anchor && result.anchor.y * h <= clip.bottom - p.radius, key + ' 最低点');
        assert.equal(scene.pick?.(p.x, p.y), step);
      }
    }
  }
});

test('缩放按钮保持可见最低点的位置，移出范围后退回默认锚点', () => {
  const { draw, base, scene } = plot(358, 340, { rate: .6, x0: 4, curvature: 1.5 }, 1);
  assert.equal(scene.zoomAnchor?.(), undefined);
  const pivot = draw(base).anchor;
  assert.ok(pivot);
  let view = base;
  for (const factor of [1.25, 1.25, 1.25, 1.2, 8, .8, .8, .5]) {
    view = zoom(view, factor, pivot.x, pivot.y);
    const { anchor } = draw(view);
    assert.ok(anchor);
    assert.ok(Math.abs(anchor.x - pivot.x) < 1e-10 && Math.abs(anchor.y - pivot.y) < 1e-10);
  }
  assert.equal(draw({ ...base, x: 1 }).anchor, undefined);
  assert.equal(draw({ ...base, y: -.9 }).anchor, undefined);
  const shifted = draw({ ...base, x: .05, y: -.1 }).anchor;
  assert.ok(shifted && Math.abs(shifted.x - pivot.x - .05) < 1e-10 && Math.abs(shifted.y - pivot.y + .1) < 1e-10);
});

test('滚轮和捏合仍以实际触点为锚，图示不会在缩放时偷偷平移', () => {
  const w = 392, h = 310;
  const { draw, base } = plot(w, h, { rate: .25, x0: 4, curvature: 2 }, 1);
  const current = draw(base).point;
  const atPoint = zoom(base, 2.4, current.x / w, current.y / h);
  const next = draw(atPoint).point;
  assert.ok(Math.abs(next.x - current.x) < 1e-9 && Math.abs(next.y - current.y) < 1e-9);
});
test('选中的点、谐波、柱子或节点是明确的关注点，缩放过程中保持画布位置', () => {
  const graphs = { nodes: ['甲', '乙', '丙'], edges: [[0, 1], [0, 2]] };
  const cases: [FigureSpec, number][] = [
    [{ kind: 'function', expression: 'sin(x)' }, 501000],
    [{ kind: 'neural' }, 0], [{ kind: 'fourier' }, 4],
    [{ kind: 'chart', values: [3, -4, 1] }, 1],
    [{ kind: 'algorithm', values: [3, 6, 2] }, 0],
    [{ kind: 'network', ...graphs }, 2], [{ kind: 'flow', ...graphs }, 1], [{ kind: 'tree', ...graphs }, 2],
  ];
  for (const [spec, selected] of cases) {
    const { draw, base } = plot(358, 340, {}, 0, spec);
    assert.equal(draw(base).anchor, undefined, spec.kind);
    const view = { ...base, selected };
    const pivot = draw(view).anchor;
    assert.ok(pivot, spec.kind);
    assert.ok(pivot.x >= 0 && pivot.x <= 1 && pivot.y >= 0 && pivot.y <= 1);
    for (const factor of [1.25, 2.5, 5, .75]) {
      const next = draw(zoom(view, factor, pivot.x, pivot.y)).anchor;
      assert.ok(next, spec.kind);
      assert.ok(Math.hypot(next.x - pivot.x, next.y - pivot.y) < 1e-10, spec.kind);
    }
    assert.equal(draw({ ...view, x: 1.2 }).anchor, undefined);
  }
});

test('单侧函数仅在曲线经过原点时默认锁住原点，可手动固定其他位置', () => {
  for (const expression of ['x^2', '-x^2', 'sqrt(x)']) {
    const { draw, base } = plot(358, 340, {}, 0, { kind: 'function', expression });
    const origin = draw(base).anchor;
    assert.ok(origin, expression);
    const fixed = draw({ ...base, selected: 501000 }).anchor;
    assert.ok(fixed && fixed.x > origin.x, expression);
    const again = draw(zoom(base, 4, origin.x, origin.y)).anchor;
    assert.ok(again && Math.hypot(again.x - origin.x, again.y - origin.y) < 1e-10);
  }
  for (const expression of ['1/x', 'x^2+2', 'exp(x)', 'sin(x)']) {
    const { draw, base } = plot(358, 340, {}, 0, { kind: 'function', expression });
    assert.equal(draw(base).anchor, undefined, expression);
  }
});

test('边缘标签不会漏掉负数或被截掉尾数，频谱移出后无法误选', () => {
  const spec: FigureSpec = {
    kind: 'chart', values: [11.1, -4.6, 2.7, -1.4, 9.5, 3.9], labels: ['甲', '乙', '丙', '丁', '戊', '己'],
  };
  const { draw, base, labels } = plot(358, 340, {}, 0, spec);
  draw(base);
  for (const text of ['11.1', '-4.6', '3.9']) {
    assert.ok(labels.some(l => l.text === text && l.y > 38 && l.y < 305 && l.x > 42), text);
  }
  draw(zoom(base, 1.25));
  assert.ok(!labels.some(l => l.text === '3.9' || l.text === '己'));
  const fourier = plot(358, 340, {}, 0, { kind: 'fourier' });
  fourier.draw(base);
  assert.equal(fourier.scene.pick?.(312, 300), 4);
  fourier.draw(zoom(base, 1.25));
  assert.equal(fourier.scene.pick?.(352, 300), -1);
  assert.equal(fourier.scene.pick?.(270, 300), 3);
  assert.equal(fourier.scene.pick?.(270, 205), -1);
});
