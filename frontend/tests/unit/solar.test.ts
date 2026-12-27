import assert from 'node:assert/strict';
import test from 'node:test';
import { solarDefinition } from '../../src/features/interactive/solar/definition.ts';
import {
  planets, EARTH, earthOrbit, eccentricAnomaly, at, toScreenScale, orbitPath,
} from '../../src/features/interactive/solar/system.ts';

const close = (a: number, b: number, precision = 1e-9) =>
  assert.ok(Math.abs(a - b) < precision, `${a} 与 ${b} 相差超过 ${precision}`);
const distance = ([x, y, z]: readonly number[]) => Math.hypot(x, y, z);

test('太阳系 · 模拟秒对应 12 天，单步正好一天，初速范围保持椭圆轨道', () => {
  assert.equal(solarDefinition.rate, 12);
  assert.equal(solarDefinition.rotate, true);
  assert.deepEqual(solarDefinition.controls.map(({ key, min, max, initial }) => [key, min, max, initial]), [
    ['speed', .1, 10, 1], ['earthMass', .1, 100, 1], ['velocity', .5, 1.35, 1],
  ]);
});

test('近远日点和高偏心率下，开普勒迭代都满足方程', () => {
  for (const e of [0, .01, .206, .75, .9]) for (let i = -99; i <= 99; i++) {
    const m = i * Math.PI / 99;
    const a = eccentricAnomaly(m, e);
    close(a - e * Math.sin(a), m);
  }
});

test('按 J2000 根数计算八颗行星，公转一周后回到初始三维位置', () => {
  assert.equal(planets.length, 8);
  for (const p of planets) {
    const initial = at(p, 0);
    const later = at(p, p.period);
    close(distance(initial.xyz), initial.au);
    initial.xyz.forEach((v, i) => close(v, later.xyz[i]));
    close(later.speed, initial.speed);
  }
  const earth = planets[EARTH - 1];
  close(earth.period, 365.257, .01);
  close(at(earth, 0).au, .98331, .00005);
  close(at(earth, 0).speed, 30.286, .02);
  close(at(planets[0], 0).xyz[2], -.0246, .002);
});

test('只修改质量时初始位置、速度不变，质量增加十倍使地球公转周期略短', () => {
  const before = earthOrbit(1, 1);
  const heavy = earthOrbit(10, 1);
  const original = at(before, 0);
  const after = at(heavy, 0);
  original.xyz.forEach((x, i) => close(x, after.xyz[i]));
  close(original.speed, after.speed);
  close((before.period - heavy.period) * 1440, 29.15, .9);
  assert.equal(earthOrbit(1, 1), planets[EARTH - 1]);
});

test('只修改初速，出发点不变。减速降低远侧距离，加速提高远侧距离', () => {
  const initial = at(earthOrbit(1, 1), 0);
  for (const v of [.5, .8, .99, 1, 1.23, 1.35]) {
    const orbit = earthOrbit(1, v);
    const start = at(orbit, 0);
    initial.xyz.forEach((x, i) => close(x, start.xyz[i]));
    close(start.speed / initial.speed, v);
    assert.equal(orbit.a > 1.00001, v > 1);
    if (v === .8) assert.ok(at(orbit, orbit.period / 2).au < .48);
    if (v === 1.23) assert.ok(at(orbit, orbit.period / 2).au > 3);
  }
});

test('极端参数保持能量守恒和椭圆闭合，单步与跳转无累计积分误差', () => {
  for (const mass of [.1, 1, 10, 100]) for (const v of [.5, .9916, 1.35]) {
    const orbit = earthOrbit(mass, v);
    assert.ok(orbit.e >= 0 && orbit.e < 1 && orbit.a > 0);
    const energy = (t: number) => {
      const p = at(orbit, t);
      return p.speed ** 2 / 2 - 887.128 * (1 + mass * (5.97 / 1_989_000)) / p.au;
    };
    const before = energy(0);
    for (const t of [1, 10, 100, 365.25, 36525]) {
      const s = at(orbit, t);
      close(s.au, distance(s.xyz));
      close(energy(t), before, .015);
    }
    const path = orbitPath(orbit);
    assert.equal(path.length % 3, 0);
    assert.ok(path.every(Number.isFinite));
    for (let i = 0; i < 3; i++) close(path[i], path[path.length - 3 + i], 1e-6);
  }
});

test('仅压缩显示比例，径向距离单调，轨道保留倾角', () => {
  let last = 0;
  for (const au of [.1, .3, 1, 2, 5, 10, 20, 30]) {
    const r = toScreenScale(au);
    assert.ok(r > last && r <= 1);
    last = r;
  }
  const track = orbitPath(planets[0]);
  assert.ok(track.some((z, i) => i % 3 === 2 && Math.abs(z) > .01));
});
