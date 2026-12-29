import assert from 'node:assert/strict';
import test from 'node:test';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { MarkdownStream } from '../../src/features/conversation/markdownStream.ts';
import { normalizeMath } from '../../src/shared/text.ts';

const full = unified().use(remarkParse).use(remarkGfm).use(remarkMath).freeze();
// 后缀中的源码位置从当前片段重新编号。这里只对照会影响显示的内容和结构。
const structure = (value: unknown) => JSON.stringify(value, (k, v) => k === 'position' ? undefined : v);

test('逐字输出时，未写完的表格、引用、列表、代码和公式与整篇解析相同', () => {
  const fixtures = [
    '## 标题\n\nA\n:\n|--|--\n\n| 左 | 右 |\n| :-- | --: |\n| 一 | 二 |\n\n下一段',
    '甲\n\n> 说明\n>\n> **细节**\n\n1. 观察\n\n2. 对比\n   - 子项\n\n   说明\n\n- [x] 完成\n\n尾段',
    '甲\n\n    a\n\n    b\n\n- 第一项\n\n    续行\n\n---\n\n结尾',
    '甲\r\n\r\n```js\r\nconst a = 1;\r\n\r\n// 说明\r\n```\r\n\r\n乙',
    '甲\n\n\\[a^2+b^2\\]\n\n$$\nx=1\n\n+2\n$$\n\n\\(x\n\ny\\)\n\n乙',
  ];
  for (const text of fixtures) {
    const stream = new MarkdownStream([remarkMath]);
    for (let i = 1; i <= text.length; i++) {
      const source = normalizeMath(text.slice(0, i));
      const blocks = stream.read(source);
      assert.equal(blocks.join(''), source);
      const parts = blocks.flatMap(block => full.parse(block).children);
      assert.equal(structure(parts), structure(full.parse(source).children), source);
    }
  }
});

test('只复用本条回答的完整前缀，回退、改写和后置定义都不沿用错误的块', () => {
  const stream = new MarkdownStream();
  const start = '**开头**\n\n后文';
  assert.deepEqual(stream.read(start), ['**开头**\n\n', '后文']);
  assert.deepEqual(stream.read(start + '继续'), ['**开头**\n\n', '后文继续']);
  assert.deepEqual(stream.read('**开'), ['**开']);
  assert.deepEqual(stream.read('新开头\n\n末尾'), ['新开头\n\n', '末尾']);
  for (const source of ['先看 [链接][a]\n\n第二段\n\n[a]: https://example.org',
    '说明[^1]\n\n下一步\n\n[^1]: 来源', '\uFEFF第一行\n\n第二行']) {
    stream.read(source.split('\n\n').slice(0, 2).join('\n\n'));
    assert.deepEqual(stream.read(source), [source]);
  }
  const list = '1. 第一点\n\n2. 第二点\n\n   仍在列表内';
  assert.deepEqual(stream.read(list), [list]);
});
