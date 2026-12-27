import assert from 'node:assert/strict';
import test from 'node:test';
import { safePreferences } from '../../src/shared/preferences.ts';

test('浏览器禁用本地存储时设置只在本窗口生效，不会误开自动更新', () => {
  for (const source of [() => undefined, () => { throw new Error('禁止存储'); }]) {
    const store = safePreferences(source);
    assert.equal(store.getItem('theme'), null);
    assert.equal(store.getItem('auto', 'off'), 'off');
    store.setItem('theme', 'archive');
    assert.equal(store.getItem('theme'), 'archive');
    store.removeItem('theme');
    assert.equal(store.getItem('theme'), null);
  }
});

test('配额用尽时保留最新偏好，恢复写入后清除临时副本', () => {
  let full = true;
  let saved: string | null = 'old';
  const store = safePreferences(() => ({
    getItem: () => saved,
    setItem: (_, value) => { if (full) throw new Error('已满'); saved = value; },
    removeItem: () => { if (full) throw new Error('只读'); saved = null; },
  }));
  assert.equal(store.getItem('a'), 'old');
  store.setItem('a', 'new');
  assert.equal(store.getItem('a'), 'new');
  store.removeItem('a');
  assert.equal(store.getItem('a'), null);
  full = false;
  store.setItem('a', 'persisted');
  assert.equal(saved, 'persisted');
  saved = 'from-another-window';
  assert.equal(store.getItem('a'), 'from-another-window');
});
