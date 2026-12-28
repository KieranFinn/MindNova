import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Scalar } from '../../src/features/interactive/contract.ts';
import { Equations } from '../../src/features/interactive/scene/math.ts';
import { motion } from '../graphics.ts';

function equations(code:Scalar[], keys=['rate']) {
  const controls=keys.map(key=>({...motion.controls[0],key}));
  return new Equations({...motion,controls,programs:{result:code}});
}

test('执行后端表达式指令，按乘方、取负与算术的既定次序计算',()=>{
  const examples:[Scalar[],number][]=[
    [[-2,2,'pow','neg',2,3,2,'pow','*','+'],14],[[2,3,2,'pow','pow'],512],[[2,3,'neg','pow'],.125],
    [[2,3,'-',7,'+'],6],[[4,2,'/',3,'*'],6],[[7,4,'%'],3],[[12,2,'/'],6],
    [[1,3,4,'min','max',2,3,'pow','+'],11],[[Math.PI,2,'/','sin',Math.PI,'cos','+',Math.E,'log','+',4,'sqrt','-'],-1],
    [[4,3,'atan2',3,5,'/','acos','-'],0],[[-2,'abs',-1,'*'],-2],
  ];
  for(const [code,result] of examples) assert.ok(Math.abs(equations(code).value('result')-result)<1e-12);
});

test('只能访问声明过的自有数字参数，重复调用不沿用旧数值或触发取值器',()=>{
  const keys=['amp','v2'];
  const eq=equations(['$t','$amp','*','$v2','+'],keys);
  keys[0]='other';
  eq.begin(2,{amp:4,v2:.5});
  assert.equal(eq.value('result'),8.5);
  eq.begin(3,{amp:1,v2:4});
  assert.equal(eq.value('result'),7);
  let calls=0;
  for(const row of [Object.create({amp:4,v2:.5}), { get amp(){calls++;return 4;},v2:.5 }, {amp:NaN,v2:1}])
    assert.throws(()=>eq.begin(2,row));
  assert.equal(calls,0);
  for(const bad of [['x','x'],['constructor'],['__proto__'],['sin'],['pi'],['2x'],['t'],['p']])
    assert.throws(()=>equations([0],bad));
  assert.throws(()=>equations(['$x']));
});

test('未引用的错误指令同样拒绝，限定名称、栈深、参数个数和总运算量',()=>{
  for(const code of [[],['x;'],['globalThis'],['Math.cos'],['constructor'],['sin'],[1,2,'sin'],[1,'min'],
    [1,2],[Infinity],[1e11],['$missing'],[0,...Array(80).fill('neg')]]) assert.throws(()=>equations(code));
  const ok=[0,...Array(79).fill('neg')];
  assert.equal(Math.abs(equations(ok).value('result')),0);
  const programs=Object.fromEntries(Array.from({length:61},(_,i)=>['f'+i,ok]));
  assert.throws(()=> new Equations({...motion,programs}));
});

test('未定义的中间结果不能被后续算术掩盖，下一帧仍能独立计算',()=>{
  const eq=equations(['$t','sqrt','$t','/']);
  for(const x of [-1,0]){
    eq.begin(x,{rate:1});
    assert.throws(()=>eq.value('result'),/定义域/);
  }
  eq.begin(4,{rate:1});
  assert.equal(eq.value('result'),.5);
  for(const code of [[1,1,0,'/','/'],[-1,'sqrt',0,'pow'],[Math.PI/2,'tan'],[-3*Math.PI/2,'tan'],[0,'log','atan']])
    assert.throws(()=>equations(code).value('result'),/定义域/);
  assert.ok(Number.isFinite(equations([Math.PI/2+1e-8,'tan']).value('result')));
});
