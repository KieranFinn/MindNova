import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpotCache, MAX_SPOT_AGE, recoverPlaces, SPOT_KEY } from '../../src/features/graph/autoSpots.ts';
import type { MapFrame } from '../../src/features/graph/stableMap.ts';
import { safePreferences } from '../../src/shared/preferences.ts';

const frame = '340/720/false';
const camera = { x: 12.4, y: 22, zoom: .82 };
const manual = { x: 188, y: 96 };

function map(width = 340, full = false): MapFrame {
  const places = new Map([
    ['automatic', {x: 0, y: 0, title: '不能进入偏好', prompt: '问题也不能进入偏好' }],
    ['another', { x: 220, y: 0 }],
    ['manual', manual],
  ]);
  return { frame: [width,720,full].join('/'), places, home: places, pins: new Map([['manual', manual]]), parents: new Map() };
}

test('仅缓存本区域同一尺寸下的自动坐标，旧区域和其他视图不可借用；删除后清理所有尺寸', () => {
  const prefs = safePreferences(() => undefined);
  const cache = createSpotCache(prefs);
  cache.remember('one', map(), camera);
  cache.remember('two', map());
  cache.remember('one', map(340, true));
  cache.flush();
  assert.doesNotMatch(prefs.getItem(SPOT_KEY)!, /不能进入偏好|title|prompt|manual/);
  const restart = createSpotCache(prefs);
  const restored = restart.restore('one', frame)!;
  assert.deepEqual(restored.camera, camera);
  assert.deepEqual(restored.places.get('automatic'), { x: 0, y: 0 });
  assert.equal(restored.places.has('manual'), false);
  assert.equal(restart.restore('one', '340/720/true')?.camera, undefined);
  assert.equal(restart.restore('one', '350/720/false'), undefined);
  assert.equal(restart.restore('other', frame), undefined);
  restart.forget('one', new Set(['automatic']));
  assert.equal(restart.restore('one', frame)?.places.has('automatic'), false);
  assert.equal(restart.restore('one', '340/720/true')?.places.has('automatic'), false);
  assert.equal(restart.restore('one', frame)?.places.has('another'), true);
  restart.forget('one');
  assert.equal(restart.restore('one', frame), undefined);
  assert.deepEqual(restart.restore('two', frame)?.places.get('automatic'), { x: 0, y: 0 });
});

test('快速折叠和窗口分隔条连续变化期间仍能读到起始坐标，绘制中的过渡尺寸不占偏好容量', () => {
  const prefs = safePreferences(() => undefined);
  const cache = createSpotCache(prefs);
  for (let size = 340; size <= 400; size++) cache.remember('first', map(size), camera);
  assert.equal(prefs.getItem(SPOT_KEY), null);
  assert.deepEqual(cache.restore('first', frame)?.camera, camera);
  assert.ok(cache.restore('first', '400/720/false'));
  cache.flush();
  assert.equal(JSON.parse(prefs.getItem(SPOT_KEY)!).length, 2);
  assert.ok(cache.restore('first', frame));
  assert.equal(cache.restore('first', '380/720/false'), undefined);
  const large = map(500);
  for (let i = 0; i < 1500; i++) large.places.set('node-' + i, { x: i * 200, y: 0 });
  cache.remember('huge', large);
  cache.flush();
  assert.equal(cache.restore('huge', '500/720/false'), undefined);
  assert.ok(cache.restore('first', frame));
});

test('坏数据、超期和偏好写入失败可回退，最近 24 份、同一显示模式两种尺寸以内', () => {
  const prefs = safePreferences(() => { throw new Error('存储不可用'); });
  let now = 1000;
  const cache = createSpotCache(prefs, () => now);
  for (const value of ['{', '[null]', '[["r","340/720/false",1000,[["id",null,1]],null]]']) {
    prefs.setItem(SPOT_KEY, value);
    assert.equal(cache.restore('r', frame), undefined);
  }
  for (let i = 0; i < 27; i++) {
    cache.remember('r' + i, map());
    cache.flush();
  }
  assert.equal(cache.restore('r0', frame), undefined);
  assert.equal(JSON.parse(prefs.getItem(SPOT_KEY)!).length, 24);
  for (let w = 340; w <= 344; w++) {
    cache.remember('long', map(w));
    cache.flush();
  }
  assert.equal(cache.restore('long', frame), undefined);
  assert.ok(cache.restore('long', '343/720/false'));
  assert.ok(cache.restore('long', '344/720/false'));
  now += MAX_SPOT_AGE;
  assert.equal(cache.restore('long', '344/720/false'), undefined);
  cache.remember('fresh', map());
  cache.flush();
  assert.equal(JSON.parse(prefs.getItem(SPOT_KEY)!).length, 1);
  cache.forget('fresh');
  assert.equal(prefs.getItem(SPOT_KEY), null);
});

test('恢复优先手调坐标和未冲突旧位置，新项和与手动位置冲突的自动点另找最近空位', () => {
  const base = new Map([
    ['new', { x: 200, y: 0 }], ['moved', { x: 0, y: 0 }], ['stable', { x: 600, y: 0 }], ['fixed', { x: 0, y: 0 }],
  ]);
  const saved = new Map([
    ['fixed', { x: 1000, y: 0 }], ['stable', { x: 200, y: 0 }], ['moved', { x: 2, y: 0 }], ['deleted', { x: 30, y: 0 }],
  ]);
  const next = recoverPlaces(base, new Map([['fixed', { x: 0, y: 0 }]]), saved);
  assert.deepEqual(next.get('fixed'), base.get('fixed'));
  assert.deepEqual(next.get('stable'), saved.get('stable'));
  assert.equal(Math.abs(next.get('moved')!.y), 72);
  assert.equal(Math.abs(next.get('new')!.y), 72);
  assert.equal(next.has('deleted'), false);
  assert.deepEqual([...next.keys()], [...base.keys()]);
  assert.equal(recoverPlaces(base, new Map(), undefined), base);
});
