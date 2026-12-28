import assert from 'node:assert/strict';
import test from 'node:test';
import { materialQuery, snippet } from '../../src/features/research/materialSearch.ts';

test('每条记录单独判断，多个词须全部出现，支持整句和字面符号', () => {
  const matches = materialQuery(' 花圃　 FLOWER   花圃 ');
  assert.equal(matches('南花圃\nflower'), true);
  assert.equal(matches('南花圃'), false);
  assert.equal(matches('flower'), false);
  assert.equal(materialQuery('“温度 记录”')('温度和记录'), false);
  assert.equal(materialQuery('"温度 记录"')('温度 记录'), true);
  assert.equal(materialQuery('a.*b')('axxb'), false);
  assert.equal(materialQuery('')(''), true);
});

test('长原文的预览从正文命中处开始，不截断 UTF-16 代理对', () => {
  const prefix = '木'.repeat(1234) + '🌱' + '树'.repeat(29);
  const text = prefix + '花圃' + '🌲'.repeat(150) + '南方';
  const preview = snippet(text, '用户 南方 花圃');
  assert.equal(preview.startsWith('…🌱'), true);
  assert.equal(preview.includes('花圃'), true);
  assert.equal(preview.isWellFormed(), true);
  assert.equal(snippet('🌳水',''), '🌳水');
});
