import assert from 'node:assert/strict';
import test from 'node:test';
import { NODE_SIZE } from '../../src/features/graph/layout.ts';
import { distant, focusViewport, uncovered } from '../../src/features/graph/viewport.ts';
import { readView, saveView } from '../../src/features/graph/viewMemory.ts';

const size = { width: 720, height: 640 };
const origin = { x: NODE_SIZE.width * 3, y: NODE_SIZE.height * 5 };

test('换焦判断使用露出的画布和实际倍率，正好一屏仍能平滑跟随', () => {
  for (const zoom of [.5, 1, 1.5]) {
    const camera = focusViewport(origin, size, zoom);
    assert.equal(distant({ ...origin, x: origin.x + size.width / zoom }, camera, size), false);
    assert.equal(distant({ ...origin, y: origin.y - (size.height + 1) / zoom }, camera, size), true);
    assert.equal(distant({ x: origin.x + 540 / zoom, y: origin.y + 480 / zoom }, camera, size), true);
  }
  const camera = focusViewport(origin, size, 1);
  const below = { ...origin, y: origin.y + 300 };
  assert.equal(distant(below, camera, size), false);
  assert.equal(distant(below, camera, uncovered(size, 'bottom')), true);
});

test('同一视图的全屏和侧栏独立，跨区、跨视图和回放不借用镜头', () => {
  const key = 'a:explore';
  const side = { view: 'sidebar', position: { x: 23, y: 24, zoom: 1.3 } };
  const full = { view: 'fullscreen', position: { x: 32, y: 34, zoom: .7 } };
  saveView(key, { side });
  saveView(key, { full });
  saveView(key, { scope: { side: true } });
  assert.equal(readView(key)?.side, side);
  assert.equal(readView(key)?.full, full);
  saveView(undefined, { full });
  for (const other of ['b:explore', 'a:network', undefined]) assert.equal(readView(other), undefined);
  saveView(key, { side: undefined });
  assert.equal(readView(key)?.full, full);
  assert.equal(readView(key)?.scope?.side, true);
});

test('连续调整尺寸只更新同一视图，保留最近 120 个视图', () => {
  const key = 'resize';
  for (let i = 0; i < 1000; i++) saveView(key, { side: { view: String(i), position: { x: 0, y: 0, zoom: 1 } } });
  for (let i = 0; i < 119; i++) saveView('view-' + i, { scope: { full: false } });
  assert.equal(readView(key)?.side?.view, '999');
  saveView('one-more', { scope: { side: false } });
  assert.equal(readView(key), undefined);
});
