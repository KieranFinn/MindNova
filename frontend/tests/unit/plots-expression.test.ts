import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileExpression } from '../../src/features/interactive/plots/expression.ts';

test('函数表达式遵守数学优先级，乘方右结合，负号先于乘法、晚于乘方', () => {
  const calculate = (s: string) => compileExpression(s)({ a: 2, b: 3, c: 2, x: -2 });
  assert.equal(calculate('-x^2 + a*b^c'), 14);
  assert.equal(calculate('a**b**c'), 512);
  assert.equal(calculate('2^-3'), .125);
  assert.equal(calculate('2 - 3 + 7'), 6);
  assert.equal(calculate('4/2*3'), 6);
  assert.equal(calculate('7%4'), 3);
  assert.equal(calculate('.12e+2 / 2.'), 6);
  assert.equal(calculate('max(1,min(3,4)) + pow(2,3)'), 11);
  assert.ok(Math.abs(calculate('sin(π/2) + cos(pi) + ln(e) - sqrt(4)') + 1) < 1e-12);
  assert.ok(Math.abs(calculate('atan2(4,3) - acos(3/hypot(3,4))')) < 1e-12);
  assert.equal(calculate('abs(-2) * sign(-1)'), -2);
});

test('表达式可复用，仅读取显式授权且有自有数值的变量，不触发取值器', () => {
  const keys = ['t', '_amp', 'v2'];
  const compute = compileExpression('t * _amp + v2', keys);
  keys[0] = 'different';
  assert.equal(compute({ t: 2, _amp: 4, v2: .5 }), 8.5);
  assert.equal(compute({ t: 3, _amp: 1, v2: 4 }), 7);
  assert.ok(Number.isNaN(compute(Object.create({ t: 2, _amp: 4, v2: .5 }))));
  assert.ok(Number.isNaN(compute({ get t(): number { throw Error('不可调用'); }, _amp: 4, v2: .5 })));
  for (const bad of [['x','x'], ['constructor'], ['__proto__'], ['sin'], ['e'], ['2x'], Array.from({ length: 33 }, (_,i)=>'q'+i)]) {
    assert.throws(() => compileExpression('0', bad));
  }
  assert.throws(() => compileExpression('x', ['t']));
});

test('表达式拒绝不支持的语法、名称、错误实参数和过度嵌套，不生成代码', () => {
  for (const bad of [
    '', ' ', 'x;', 'a=x', 'Math.cos(x)', 'new Date()', '(a,b)', 'sin()', 'sin(1,2)', 'min(1)',
    'sqrt(x', 'cos(x))', '1 2', 'x ? a : b', 'x.2', '.e1', '3/ /x', '1e999', 'atan2(,x)',
    'constructor', 'toString', 'valueOf()', 'globalThis', 'Object.x', 'a[1]', 'x++', 'function(){}',
    '((((((((((((((((((((((((((1))))))))))))))))))))))))))', 'x+'.repeat(52)+'0', 'v'.repeat(161),
  ]) assert.throws(() => compileExpression(bad), bad);
});

test('无定义点保留缺口，下一次计算不复用旧结果', () => {
  const fn = compileExpression('sqrt(x) / x');
  assert.ok(Number.isNaN(fn({ x: -1 })));
  assert.ok(Number.isNaN(fn({ x: 0 })));
  assert.equal(fn({ x: 4 }), .5);
  for (const source of ['1/(1/0)', 'sqrt(-1)^0', 'tan(π/2)', 'tan(-3*pi/2)', 'atan(log(0))']) {
    assert.ok(!Number.isFinite(compileExpression(source)({})), source);
  }
  assert.ok(Number.isFinite(compileExpression('tan(pi/2 + 1e-8)')({})));
});
