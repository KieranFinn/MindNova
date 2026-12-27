import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileProgram } from '../../src/features/interactive/custom/program.ts';
import type { Frame } from '../../src/features/interactive/contract.ts';
import { firstVisible } from '../../src/features/interactive/custom/geometry.ts';
import { parseTemplate } from '../../src/features/interactive/custom/template.ts';

const frame = { w: 240, h: 160, t: 2, a: 1, b: .5, c: 0 };
const shape = 'circle(0,0,1,2);';

test('自定义绘图与后端共用保留字和计数语义，未引用的声明同样检查', () => {
  for (const key of ['sin', 'hypot', 'exp', 'log10', 'min', 'cosh', 'pow', 'tanh', 'constructor', 'w']) {
    assert.throws(() => compileProgram(shape + 'const ' + key + '=0;'));
    assert.throws(() => compileProgram(shape + 'for(let ' + key + '=0;' + key + '<2;' + key + '++){}'));
  }
  // 复合一元正号仍然逐个计入总计算量，保留后端接受的合法表达式。
  assert.equal(compileProgram('circle(1++1,0,1,2);')(frame)[0].args[0], 2);
  const over = '1' + '++1'.repeat(31);
  assert.throws(() => compileProgram('for(let i=0;i<256;i++){circle(' + over + ',' + over + ',' + over + ',0);}'));
  assert.throws(() => compileProgram('for(let i=0;i<3;i+ +){circle(1,1,1,1);}'));
});

test('循环变量仅作用于本层，连续帧数值互不串用，无穷值或超出坐标上限的指令被移除', () => {
  const run = compileProgram('const n=3;for(let i=0;i<3;i++){const x=i*a;circle(x,t,n,i);}'
    + 'for(let i=0;i<2;i++){line(i,1,w,h,1);}rect(1/0,2,3,4,0);rect(100000,2,3,4,0);');
  const first = run(frame), second = run({ ...frame, a: 4, t: .25 });
  assert.equal(first.length, 5);
  assert.equal(compileProgram('circle(0,0,-1,2);rect(0,0,1,0,1);')(frame).length, 0);
  assert.deepEqual(first[2].args, [2, 2, 3, 2]);
  assert.deepEqual(second[2].args, [8, .25, 3, 2]);
  assert.throws(() => compileProgram('for(let i=0;i<3;i++){const z=2;}circle(z,t,1,1);'));
  assert.throws(() => compileProgram('for(let i=0;i<3;i++){}circle(i,t,1,1);'));
  const pair = 'for(let i=0;i<256;i++){' + shape.repeat(2) + '}';
  assert.equal(compileProgram(pair)(frame).length, 512);
  assert.throws(() => compileProgram(pair + shape));
});

test('不透明图元仅在平移缩放后仍覆盖可见范围时消除前序绘制', () => {
  const opaque = '#' + 'e'.repeat(6);
  const view = { x: 0, y: 0, zoom: 1 };
  const f = { width: 240, height: 200, view, palette: { accent: opaque } } as Frame;
  const commands = compileProgram(shape + 'rect(-4,-4,248,168,1);circle(120,80,9,1);')(frame);
  assert.equal(firstVisible(commands, f, 20, 160), 1);
  assert.equal(firstVisible(commands, { ...f, view: { ...f.view, x: 1 } }, 20, 160), 0);
  assert.equal(firstVisible(commands, { ...f, view: { ...f.view, zoom: .75 } }, 20, 160), 0);
  assert.equal(firstVisible(commands, { ...f, palette: { ...f.palette, accent: 'transparent' } }, 20, 160), 0);
  const reversed = compileProgram(shape + 'rect(244,164,-248,-168,1);')(frame);
  assert.equal(firstVisible(reversed, f, 20, 160), 1);
  const disk = compileProgram(shape + 'circle(w/2,h/2,160,1);')(frame);
  assert.equal(firstVisible(disk, f, 20, 160), 1);
  assert.equal(firstVisible(disk, { ...f, view: { ...f.view, y: -.1 } }, 20, 160), 1);
  assert.equal(firstVisible(disk, { ...f, view: { ...f.view, y: -.2 } }, 20, 160), 0);
});

test('独立图示模板保留文字顺序和主题样式，不接受嵌套、属性、字符串或额外资源', () => {
  const labels = parseTemplate({
    html: '<h3>标题 &amp; 标注</h3><canvas></canvas><p>说明</p>',
    css: 'p { color: var(--muted); text-align: right } h3 { text-align: center; color: var(--accent); }',
  });
  assert.equal(labels[0].value, '标题 &amp; 标注');
  assert.equal(labels[0].ink, 'accent');
  assert.equal(labels[1].after, true);
  assert.equal(labels[1].align, 'right');
  assert.throws(() => parseTemplate({ html: '<p>' + '🌍'.repeat(510) + '</p>' }));
  assert.throws(() => parseTemplate({ css: 'p{color:var(--ink);background:url(local)}' }));
  for (const bad of ['stroked(1,2);', 'const n=window;', 'const n=document;', 'const n="0";', 'const n=1;let x=n;']) {
    assert.throws(() => compileProgram(shape + bad));
  }
});
