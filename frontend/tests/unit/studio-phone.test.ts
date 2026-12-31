import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phoneResolution } from '../../src/features/interactive/studio/phone.js';

test('三维渲染只在持续掉帧时降档，恢复稳定后再逐档提高分辨率', () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');
  Object.defineProperty(globalThis, 'devicePixelRatio', { value:3, configurable:true });
  try {
    const res = phoneResolution();
    const initial = res.ratio(300,200);
    assert.equal(initial,res.limited ? 1.5 : 2);
    assert.ok(res.ratio(1800,1000)**2*1800000 <= (res.limited ? 480001 : 900001));
    const frames = (n:number,dt:number) => { for(let i=0;i<n;i++)res.sample(dt); };
    frames(9,.05);
    res.sample(.8);
    frames(9,.05);
    assert.equal(res.ratio(300,200),initial);
    res.sample(.12);
    assert.equal(res.ratio(300,200),initial-.25);
    frames(100,.052);
    assert.equal(res.ratio(300,200),1);
    frames(119,.016);
    assert.equal(res.ratio(300,200),1);
    res.sample(.016);
    assert.equal(res.ratio(300,200),1.25);
    frames(600,.016);
    assert.equal(res.ratio(300,200),initial);
  } finally {
    if (old) Object.defineProperty(globalThis,'devicePixelRatio',old);
    else Reflect.deleteProperty(globalThis,'devicePixelRatio');
  }
});
