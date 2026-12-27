import assert from 'node:assert/strict';
import test from 'node:test';
import type { Frame } from '../../src/features/interactive/contract.ts';
import { createSky, project, camera, hit, labelLayout, corner } from '../../src/features/interactive/solar/sky.ts';
import { EARTH } from '../../src/features/interactive/solar/system.ts';
import { readout } from '../../src/features/interactive/solar/legend.ts';
import { coastMask, mapWidth } from '../../src/features/interactive/solar/coast.ts';

const frame = (width = 560, height = 320): Frame => ({
  width, height, dpr: 2, step: 0, time: 0, playing: false,
  params: { speed: 1, velocity: 1, earthMass: 1 },
  view: { x: 0, y: 0, pitch: 0, yaw: 0, zoom: 1, selected: -1 },
  palette: { ink: '', bg: '', muted: '', grid: '', accent: '', secondary: '', warm: '', danger: '', dark: false },
});

test('轨道投影在桌面、宽屏、手机上完整显示太阳与八颗行星，星体和标签可以直接点选', () => {
  for (const pair of [[288, 224], [350, 246], [566, 300], [640, 285], [1180, 762]]) {
    const f = frame(pair[0], pair[1]);
    const sky = createSky()(f);
    const labels = labelLayout(sky);
    assert.equal(sky.bodies.length, 9);
    assert.ok(labels.length >= 8);
    assert.ok(labels.some(label => label.index === EARTH));
    for (const b of sky.bodies) {
      assert.ok(b.x > b.radius && b.x + b.radius < f.width);
      assert.ok(b.y > b.radius && b.y + b.radius < f.height);
      assert.equal(hit(sky, labels, b.x, b.y), b.index);
    }
    for (const a of labels) {
      assert.ok(a.x > 0 && a.y > 0 && a.x + a.w <= f.width && a.y + a.h <= f.height);
      assert.equal(hit(sky, labels, a.x + a.w / 2, a.y + a.h / 2), a.index);
      for (const b of labels) if (a !== b) {
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
      }
    }
    assert.equal(hit(sky, labels, -200, -200), -1);
  }
});

test('相机旋转正交，缩放和平移独立，单步前进或改变流速不重建轨道', () => {
  const f = frame();
  const current = createSky();
  const first = current(f);
  const c1 = camera(f);
  f.view.yaw = 1.9;
  f.view.pitch = -.87;
  f.view.zoom = 1.7;
  f.view.x = .2;
  f.view.y = -.1;
  const c2 = camera(f);
  const { x, y } = project(c2, [0, 0, 0]);
  assert.equal(x, f.width * .7);
  assert.equal(y, f.height * .4);
  const q = project(c2, [.2, .3, .4]);
  const dist = Math.hypot((q.x - x) / c2.scale, (q.y - y) / c2.scale, q.z);
  assert.ok(Math.abs(dist - Math.sqrt(.29)) < 1e-9);
  assert.ok(Math.abs(c2.scale / c1.scale - 1.7) < 1e-9);
  f.params.speed = 10;
  const again = current(f);
  assert.equal(first.tracks, again.tracks);
  assert.equal(first.bodies[3].au, again.bodies[3].au);
  f.time = 1 / 12;
  const oneDay = current(f);
  assert.notEqual(oneDay.bodies[3].au, first.bodies[3].au);
  assert.equal(oneDay.tracks, first.tracks);
  f.params.earthMass = 10;
  const ten = current(f);
  assert.notEqual(oneDay.bodies[3].period, ten.bodies[3].period);
  assert.notEqual(oneDay.tracks[2], ten.tracks[2]);
  assert.equal(oneDay.tracks[3], ten.tracks[3]);
});

test('天体近景可点击，土星环完整可见，正文字宽下保留初速、质量倍率与周期变化', () => {
  for (const w of [320, 352, 490, 630, 1120]) {
    const f = frame(w, w < 400 ? 246 : 320);
    const current = createSky();
    for (let i = 0; i <= 8; i++) {
      f.view.selected = i;
      const sky = current(f);
      const { visible, box, inset } = corner(sky);
      assert.ok(visible);
      assert.equal(hit(sky, labelLayout(sky), inset.x, inset.y), i);
      const size = inset.radius * (i === 6 ? 2.2 : 1);
      assert.ok(inset.x - size >= box.x && inset.x + size <= box.x + box.w);
    }
    f.params.earthMass = 10;
    const elsewhere = readout(current(f), 'WebGL2');
    assert.match(elsewhere.text, /海王星/);
    assert.match(elsewhere.detail!, /地球周期较默认值短 29/);
    f.view.selected = EARTH;
    const earth = readout(current(f), 'Canvas 2D');
    assert.match(earth.detail!, /质量 10× · 初速 1×.*周期 365\.2.*短 29/);
    f.params.velocity = 1.2;
    const fast = readout(current(f), 'WebGL2');
    assert.match(fast.detail!, /初速 1\.2×.*长 .* 天/);
    assert.notEqual(fast.text, earth.text);
  }
});

test('近景地球贴图在多场景之间复用，球面坐标和南北方向没有颠倒', () => {
  const mask = coastMask();
  assert.equal(mask.byteLength, 128 * 1024);
  assert.equal(mask, coastMask());
  const at = (lon: number, lat: number) => mask[
    Math.floor(mapWidth * (90 - lat) / 360) * mapWidth + Math.floor(mapWidth * (180 + lon) / 360)];
  for (const [lon, lat] of [[104, 31], [20, 13], [-113, 46], [-60, -15], [134, -23]]) {
    assert.equal(at(lon, lat), 255);
  }
  for (const [lon, lat] of [[-135, 9], [-23, -18], [69, -37], [162, -13]]) {
    assert.equal(at(lon, lat), 0);
  }
});

test('相机在极端俯仰与变焦下仍能点选重合处最靠前的天体', () => {
  const f = frame(336, 254);
  const frameSky = createSky();
  for (const yaw of [-Math.PI, -.17, 0, 1.28, Math.PI]) {
    for (const pitch of [-Math.PI / 2, -.84, 0, Math.PI / 2]) {
      for (const zoom of [.25, 1, 10]) {
        f.view = { ...f.view, yaw, pitch, zoom };
        const sky = frameSky(f);
        const labels = labelLayout(sky);
        for (const b of sky.bodies) {
          const candidates = sky.bodies.filter(p => Math.hypot(p.x - b.x, p.y - b.y) <= p.radius);
          const nearest = candidates.sort((a, b) => b.z - a.z)[0];
          assert.equal(hit(sky, labels, b.x, b.y), nearest.index);
        }
      }
    }
  }
});

test('黄道面视角改变会使投影极轴和环的开合变化，星环本身也能点中', () => {
  const current = createSky();
  const f = frame(620, 346);
  const first = current(f);
  const saturn = first.bodies[6];
  const axis = saturn.axis;
  const offset = saturn.radius * 1.65;
  assert.equal(hit(first, [], saturn.x - axis.c * offset, saturn.y - axis.s * offset), 6);
  for (const { axis: a } of first.bodies) {
    assert.ok(Math.abs(a.c * a.c + a.s * a.s - 1) < 1e-9);
    assert.ok(Math.abs(a.rise * a.rise + a.opening * a.opening - 1) < 1e-9);
  }
  f.view.pitch = -Math.PI / 2;
  const opposite = current(f);
  assert.ok(axis.opening > 0 && opposite.bodies[6].axis.opening < 0);
  f.view.yaw = 1;
  assert.notEqual(opposite.bodies[3].axis.spin, current(f).bodies[3].axis.spin);
});
