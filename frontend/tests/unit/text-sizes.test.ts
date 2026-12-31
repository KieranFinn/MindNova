import test from 'node:test';
import assert from 'node:assert/strict';
import { applySizes, defaultSizes, readSizes } from '../../src/shared/textSizes.ts';

test('损坏的分区字号不影响其他区，未知字段和非预设值不注入样式', () => {
  let raw = '{"left":80,"chat":"125","right":151,"study":109,"extra":"url(x)"}';
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: { localStorage: { getItem: () => raw } },
  });
  try {
    assert.deepEqual(readSizes(), { ...defaultSizes, left: 80 });
    raw = '{';
    assert.deepEqual(readSizes(), defaultSizes);
  } finally {
    if (before) Object.defineProperty(globalThis, 'window', before);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
