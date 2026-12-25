import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { HINTS, createHintBook, type HintId } from '../../src/shared/hints.ts';

function memory(start: Record<string, string> = {}) {
  const kept = { ...start };
  return { kept, getItem: (key: string) => kept[key] ?? null, setItem: (key: string, value: string) => { kept[key] = value; } };
}
const some = Object.keys(HINTS)[0] as HintId;

test('三档：永不、仅初次、一直。默认仅初次', () => {
  const book = createHintBook(memory());
  assert.equal(book.getState().mode, 'first');
  assert.equal(book.getState().wants(some), true);
  book.getState().read(some);
  assert.equal(book.getState().wants(some), false, '看过一次，下次就不再出现');
  book.getState().setMode('always');
  assert.equal(book.getState().wants(some), true);
  book.getState().setMode('never');
  assert.equal(book.getState().wants(some), false);
});

test('永不这一档不记已读，换回来时该是初次还是初次', () => {
  const book = createHintBook(memory());
  book.getState().setMode('never');
  book.getState().read(some);
  book.getState().setMode('first');
  assert.equal(book.getState().wants(some), true);
});

test('一直显示时照样记已读，换回仅初次就不再打扰', () => {
  const book = createHintBook(memory());
  book.getState().setMode('always');
  book.getState().read(some);
  book.getState().setMode('first');
  assert.equal(book.getState().wants(some), false);
});

test('重新打开还记得；重新显示初次说明只清已读，不动档位', () => {
  const store = memory();
  const book = createHintBook(store);
  book.getState().setMode('first');
  book.getState().read(some);
  const reopened = createHintBook(store);
  assert.equal(reopened.getState().wants(some), false);
  const { round } = reopened.getState();
  reopened.getState().forget();
  assert.deepEqual([reopened.getState().mode, reopened.getState().wants(some)], ['first', true]);
  assert.notEqual(reopened.getState().round, round, '正开着的页面也要跟着重新显示');
  assert.equal(createHintBook(store).getState().wants(some), true);
});

test('说明改了内容，版本加一，会再显示一次', () => {
  const store = memory({ mindnova_hints: JSON.stringify({ mode: 'first', seen: { [some]: HINTS[some] - 1 } }) });
  assert.equal(createHintBook(store).getState().wants(some), true);
});

test('存的东西坏了，当作没看过，不影响打开', () => {
  for (const broken of ['{', '[]', '{"mode":"也许","seen":1}']) {
    const book = createHintBook(memory({ mindnova_hints: broken }));
    assert.deepEqual([book.getState().mode, book.getState().wants(some)], ['first', true]);
  }
});

test('登记过的说明都真的用着，一处一个编号', () => {
  const root = path.resolve(import.meta.dirname, '../../src');
  const code = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/.test(name) && !name.endsWith('hints.ts')).map((name) => readFileSync(path.join(root, name), 'utf8')).join('\n');
  for (const id of Object.keys(HINTS)) assert.ok(code.includes(`'${id}'`) || code.includes(`"${id}"`), `${id} 没有用到`);
});
