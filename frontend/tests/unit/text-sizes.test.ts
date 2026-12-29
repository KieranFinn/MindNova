import test from 'node:test';
import assert from 'node:assert/strict';
import { applySizes, defaultSizes, readSizes } from '../../src/shared/textSizes.ts';
import { rememberFont } from '../../src/features/interactive/canvasFont.ts';
import { font } from '../../src/features/interactive/plots/paint.ts';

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

test('图解只在自身字号变化时刷新一次，重置也能更新暂停画面', () => {
  const values = new Map<string, string>();
  const style = {
    getPropertyValue: (name: string) => values.get(name) || '',
    setProperty: (name: string, value: string) => values.set(name, value),
  };
  const page = Object.assign(new EventTarget(), { body: { style, toggleAttribute(){} } }) as unknown as Document;
  const changes: string[] = [];
  page.addEventListener('mindnova:study-size', () => changes.push(style.getPropertyValue('--size-study')));
  applySizes(page, defaultSizes);
  applySizes(page, { ...defaultSizes, study: 125 });
  applySizes(page, { left: 150, chat: 80, right: 115, study: 125 });
  applySizes(page, defaultSizes);
  assert.deepEqual(changes, ['1.25', '']);
});

test('不同画布使用自己的字号和字体，非法值回到原字号', () => {
  const pen = () => ({canvas: {}} as CanvasRenderingContext2D);
  const a = pen(), b = pen();
  rememberFont(a.canvas, 'serif', 1.5);
  rememberFont(b.canvas, 'monospace', 0.8);
  font(a, 12, true);
  font(b, 15);
  assert.equal(a.font, '600 18px serif');
  assert.equal(b.font, '400 12px monospace');
  rememberFont(a.canvas, 'serif', NaN);
  font(a, 12);
  assert.equal(a.font, '400 12px serif');
});
