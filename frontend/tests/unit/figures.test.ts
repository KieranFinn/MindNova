import test from 'node:test';
import assert from 'node:assert/strict';
import { Blocks } from '../../src/features/interactive/blocks.ts';
import { advance, definition, seek, startingState, validateSpec, visibleControls } from '../../src/features/interactive/state.ts';
import { pan, zoom } from '../../src/features/interactive/gesture.ts';
import { compileProgram } from '../../src/features/interactive/custom/program.ts';
import { parseTemplate } from '../../src/features/interactive/custom/template.ts';

const tick = String.fromCharCode(96);
const fence = tick.repeat(3);
const diagram = (body: string) => fence + 'mindnova\n' + body + '\n' + fence;

test('增量解析任意分块，完整围栏立即可用，保留后面的正文', () => {
  for (const newline of ['\n', '\r', '\r\n']) {
    const text = ['第一段 🌕', '', diagram('{"kind":"solar"}'), '', '第二段', diagram('{"kind":"gradient"}'), '结束。']
      .join('\n').replaceAll('\n', newline);
    const expected = new Blocks().read(text, false);
    assert.deepEqual(expected.map(p => p.type), ['text', 'figure', 'text', 'figure', 'text']);
    for (let size = 1; size < 30; size++) {
      const parser = new Blocks();
      for (let i = 0; i < text.length; i += size) {
        const parts = parser.read(text.slice(0, i), true);
        assert.ok(!parts.some(p => p.type === 'text' && p.text.includes('{"kind"')));
      }
      assert.deepEqual(parser.read(text, false), expected);
      assert.deepEqual(parser.read(text, false), expected);
    }
  }
});

test('无收尾换行、回退、中途新请求与旧描述识别', () => {
  const parser = new Blocks();
  const text = diagram('{"kind":"solar"}');
  assert.deepEqual(parser.read(text.slice(0, -2), true), [{ type: 'pending', kind: 'solar', slot: 0 }]);
  assert.deepEqual(parser.read(text, true), [{ type: 'figure', slot: 0, spec: { kind: 'solar' } }]);
  assert.deepEqual(parser.read('前文', true), [{ type: 'text', text: '前文' }]);
  assert.deepEqual(parser.read(text + '\n下文', true), new Blocks().read(text + '\n下文', false));
  assert.deepEqual(parser.read('无图', false), [{ type: 'text', text: '无图' }]);
  assert.deepEqual(parser.read(text.slice(0, -1), false), [{ type: 'invalid', slot: 0 }]);
});

test('普通 Markdown 围栏、代码示例和内联代码原样显示', () => {
  for (const marker of ['~~~', tick.repeat(4)]) {
    const code = [marker + 'md', diagram('{"kind":"solar"}'), marker, '尾声'].join('\n');
    assert.deepEqual(new Blocks().read(code, false), [{ type: 'text', text: code }]);
  }
  const raw = '这里是示例：' + diagram('{"kind":"gradient"}');
  assert.deepEqual(new Blocks().read(raw, false), [{ type: 'text', text: raw }]);
});

test('坏图不吞掉后面的段落或改变槽位，大小及图数均有限制', () => {
  const elements = [diagram('bad'), diagram('{"kind":"patch","params":{"a":1}}'), '接下来', diagram('{"kind":"function"}')];
  const out = new Blocks().read(elements.join('\n'), false);
  assert.deepEqual(out.map(p => p.type), ['invalid', 'patch', 'text', 'figure']);
  assert.equal(out[3].type === 'figure' && out[3].slot, 2);
  assert.deepEqual(new Blocks().read(diagram('中'.repeat(6000)), false), [{ type: 'invalid', slot: 0 }]);
  const many = Array(100).fill(diagram('{"kind":"solar"}')).join('\n') + '\n最后的文字';
  const parts = new Blocks().read(many, false);
  assert.equal(parts.filter(p => p.type === 'figure').length, 8);
  assert.deepEqual(parts.at(-1), { type: 'text', text: '最后的文字' });
});

test('流式和历史都拒绝重复键、转义重复键、空补丁，不把字符串里的括号误当结构', () => {
  for (const streaming of [true, false]) {
    for (const raw of ['{"kind":"fourier","kind":"gradient"}',
      '{"kind":"solar","k\\u0069nd":"solar"}', '{"kind":"patch","params":{}}',
      '{"kind":"gradient","params":{"rate":1,"rate":2}}']) {
      assert.deepEqual(new Blocks().read(diagram(raw), streaming), [{ type: 'invalid', slot: 0 }]);
    }
    const title = '单元 {"a": 2, "a": 1},\\/';
    const spec = { kind: 'gradient', title, params: { rate: 2 } };
    assert.deepEqual(new Blocks().read(diagram(JSON.stringify(spec)), streaming), [{ type: 'figure', slot: 0, spec }]);
    const unicode = diagram('{"kind":"solar"}').replace('mindnova', '\u3000mindnova');
    assert.deepEqual(new Blocks().read(unicode, streaming), [{ type: 'text', text: unicode }]);
  }
});

test('结构、标题、范围、标签和表达式校验拒绝多余能力', () => {
  const graph = { kind: 'tree', nodes: ['根', '左', '右'], edges: [[0, 1], [0, 2]] };
  assert.ok(validateSpec(graph));
  for (const input of [
    null, [], 1, { kind: 'unknown' }, { kind: 'network', nodes: ['根'], edges: [] },
    { ...graph, edges: [[0, 1], [1, 0]] }, { ...graph, edges: [[0, 1], [2, 2]] },
    { ...graph, edges: [[0, 1], [1, 3]] }, { ...graph, nodes: ['根', 'x'.repeat(49), '右'] },
    { kind: 'chart', values: [] }, { kind: 'chart', values: [1], labels: ['a', 'b'] },
    { kind: 'algorithm', values: [1,2], labels: ['a', 'b'] }, { kind: 'neural', params: { bias: Infinity } },
    { kind: 'gradient', params: { rate: [.01, 3] } }, { kind: 'function', expression: 'a.constructor' },
    { kind: 'function', params: { a: 11 } }, { kind: 'solar', params: { earthMass: -1 } },
    { kind: 'chart', values: [0], js: 'line(1,1,1,1,0)' }, { kind: 'solar', title: '\n' },
    { kind: 'gradient', title: '\u202e图示' }, { kind: 'solar', params: JSON.parse('{"__proto__":1}') },
  ]) assert.equal(validateSpec(input), undefined);
  assert.deepEqual(visibleControls({ kind: 'function', expression: 'abs(a*x)+cos(x)' }).map(c => c.key), ['a']);
});

test('单步精确，倍率改变不回写过去，越界状态被限制在可显示范围', () => {
  const solar = { kind: 'solar' } as const;
  const def = definition(solar);
  const first = seek(startingState(solar), def, 1);
  assert.equal(first.time, 1 / 12);
  assert.equal(advance({ ...first, params: { ...first.params, speed: 10 } }, def, 1).step, 121);
  assert.equal(advance(first, def, 1).step, 13);
  assert.equal(advance(first, def, 1e6).step, def.maxStep);
  assert.equal(advance(first, def, -1).step, 0);
  const fixed = startingState(solar, { params: { earthMass: 101, speed: -10 }, time: 1e9 });
  assert.equal(fixed.params.earthMass, 100);
  assert.equal(fixed.params.speed, .1);
  assert.equal(fixed.step, def.maxStep);
  const v = first.view;
  assert.deepEqual(zoom(zoom(v, 2, .25, .25), .5, .25, .25), v);
  assert.equal(pan(v, 100, 100, false).x, 10);
  assert.equal(pan(v, .1, 1, true).pitch, Math.PI / 2);
});

test('独立解释器只输出图元，循环、变量和表达式均受限', () => {
  const input = { w: 320, h: 200, t: 0, a: 1, b: 1, c: 0 };
  const program = compileProgram('const r=40;for(let i=0;i<16;i++){const u=i*2*pi/16;circle(w/2+r*cos(u),h/2+r*sin(u),a,2);}');
  assert.equal(program(input).length, 16);
  assert.deepEqual(program(input)[0], { name: 'circle', args: [200, 100, 1, 2] });
  assert.deepEqual(program({ ...input, a: 3 })[0].args, [200, 100, 3, 2]);
  assert.deepEqual(compileProgram('rect(1,2,3,4,1);line(0,1,2,3,4);circle(0,0,1/0,2);')(input).map(x => x.name), ['rect', 'line']);
  for (const source of [
    '', 'while(true){}', 'postMessage(1)', 'self.location', 'fetch(1)', 'circle(0,0,0,1);importScripts(0)',
    'const x=globalThis;circle(x,1,1,1)', 'const q=1e400;circle(q,1,1,1)',
    'const constructor=1;circle(constructor,1,1,1)', 'const a=9;circle(0,0,1,1)',
    'for(let i=0;i<257;i++){circle(0,0,1,1)}',
    'for(let i=0;i<256;i++){line(1,2,3,4,0);rect(1,2,3,4,0);circle(1,2,3,0)}',
    'for(let i=0;i<2;i++){for(let j=0;j<2;j++){circle(0,0,1,1)}}',
    'const x=0;'.repeat(600), 'circle(' + '1+'.repeat(81) + '0,0,1,1)',
  ]) assert.throws(() => compileProgram(source));
});

test('自定义图排版只产生纯文本和预先列明的样式值', () => {
  assert.deepEqual(parseTemplate({ html: '<canvas></canvas><p>不下载资源</p>', css: 'p{color:var(--accent);text-align:right}' }),
    [{ value: '不下载资源', after: true, heading: false, ink: 'accent', align: 'right' }]);
  for (const html of ['<img>', '<script>1</script>', '<p onclick="">x</p>', '<canvas></canvas><canvas></canvas>', '<h3><p>x</p></h3>'])
    assert.throws(() => parseTemplate({ html }));
  for (const css of ['@import "data:"', 'p{background:url(x)}', 'body{}', 'p{color:var(--secret)}'])
    assert.throws(() => parseTemplate({ css }));
});
