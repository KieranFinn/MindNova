import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Equations } from '../../src/features/interactive/scene/math.ts';
import { definition, startingState, validateSpec } from '../../src/features/interactive/state.ts';
import type { FigureSpec, Params, Scalar } from '../../src/features/interactive/contract.ts';
import { motion, path } from '../graphics.ts';

function machine(fields:string[],programs:Record<string,Scalar[]>,vars:Record<string,string>={}) {
  return new Equations({...motion,controls:fields.map(key=>({...motion.controls[0],key})),programs,vars});
}

test('参数标签与默认值分离，覆盖值不改写其他图或调整网格',()=>{
  const specs: FigureSpec[]=[motion,path,{...path,kind:'tree'},{...path,kind:'network'},{kind:'chart',values:[1,2,3]}];
  for(const spec of specs){
    assert.ok(validateSpec(spec));
    const def=definition(spec);
    assert.ok(def.maxStep>0 && def.rate>0 && def.controls.length);
    for (const {key,min,max,step,initial} of def.controls) {
      assert.ok(initial>=min && initial<=max && step>0);
      const tick=(initial-min)/step;
      assert.ok(Math.abs(tick-Math.round(tick))<1e-8);
      const value=startingState(spec,{params:{[key]:max}});
      assert.equal(value.params[key],max);
      assert.equal(startingState(spec).params[key],initial);
    }
  }
  assert.equal(validateSpec({kind:'gradient'}),undefined);
});

test('通用算术描述梯度迭代的单调、交替、振荡、发散和跳步',()=>{
  const eq=machine(['rate','curvature','x0'],{
    multiplier:[1,'$rate','$curvature','*','-'], x:['$x0','$m','$t','pow','*'],
    loss:['$curvature',2,'/','$x','*','$x','*'], regime:['$m','abs',1,'-'],
  },{m:'multiplier',x:'x'});
  const s=(rate:number,step:number,x0=4,curvature=2)=>{
    eq.begin(step,{rate,curvature,x0});
    return {x:eq.value('x'),loss:eq.value('loss'),regime:Math.sign(eq.value('regime'))};
  };
  assert.deepEqual([0,1,2,3].map(k=>s(.25,k).x),[4,2,1,.5]);
  assert.equal(s(.5,1).x,0);
  assert.equal(s(.5,0).loss,16);
  assert.deepEqual([0,1,2,3].map(k=>s(.75,k).x),[4,-2,1,-.5]);
  assert.equal(s(.75,1).regime,-1);
  assert.equal(s(1,17).x,-4);
  assert.equal(s(1,1).regime,0);
  assert.equal(s(1.5,4).x,64);
  assert.equal(s(1.5,1).regime,1);
  assert.equal(s(3,5,0,4).loss,0);
});

function spectrum(signal:Float64Array) {
  const n=signal.length;
  return Array.from({length:n/2+1},(_,k)=>{
    let a=0,b=0;
    signal.forEach((v,i)=>{ const phase=2*Math.PI*i*k/n; a+=v*Math.cos(phase); b-=v*Math.sin(phase); });
    return Math.hypot(a,b)/n*(k===0 || k===n/2 ? 1:2);
  });
}
test('通用实例变量生成奇次谐波，按每周期 128 点采样的单边 DFT 与解析振幅逐项相符',()=>{
  const k=['$i',2,'*',1,'+'];
  const eq=machine(['gain'],{term:[...k,2*Math.PI,'*','$t','*','sin',4/Math.PI,'*','$gain','*',...k,'/']});
  for (const terms of [1,5,16]) {
    const signal=Float64Array.from({length:128},(_,i)=>{
      eq.begin(i/128,{gain:.75});
      let y=0;
      for(let j=0;j<terms;j++){ eq.instance(j,terms); y+=eq.value('term'); }
      return y;
    });
    const values=spectrum(signal);
    assert.equal(values.length,65);
    values.forEach((v,k)=>assert.ok(Math.abs(v-(k%2===1 && k<terms*2 ? 3/(Math.PI*k):0))<1e-11));
    assert.ok(Math.abs(signal[0])<1e-10 && Math.abs(signal[64])<1e-10);
  }
  assert.deepEqual(spectrum(Float64Array.of(1,3,1,3)).map(v=>+v.toFixed(6)),[2,0,1]);
});

test('节点层的仿射变换、ReLU 和输出激活均来自显式变量',()=>{
  const eq=machine(['input','weight','bias'],{
    z0:['$input','$weight','*','$bias','+'], z1:['$input','neg',.5,'*'], z2:['$input',.2,'*',.25,'+'],
    h0:['$z0',0,'max'],h1:['$z1',0,'max'],h2:['$z2',0,'max'],
    logit:[.9,'$h0','*',.7,'$h1','*','-',.6,'$h2','*','+',.05,'+'],
    output:[1,1,'$logit','neg','exp','+','/'],
  },{z0:'z0',z1:'z1',z2:'z2',h0:'h0',h1:'h1',h2:'h2',logit:'logit'});
  const forward=(p:Params)=>{
    eq.begin(0,p);
    return {raw:[0,1,2].map(i=>eq.value('z'+i)),hidden:[0,1,2].map(i=>eq.value('h'+i)),
      logit:eq.value('logit'),output:eq.value('output')};
  };
  const p={input:-1.25,weight:1.5,bias:-.25};
  const result=forward(p);
  assert.equal(result.raw[0],p.input*p.weight+p.bias);
  assert.equal(result.hidden[0],0);
  assert.deepEqual(result.hidden,result.raw.map(x=>Math.max(0,x)));
  assert.equal(result.logit,.9*result.hidden[0]-.7*result.hidden[1]+.6*result.hidden[2]+.05);
  assert.equal(result.output,1/(1+Math.exp(-result.logit)));
  for(const sign of [-1,0,1]){
    const value=forward({input:5*sign,weight:5,bias:-5}).output;
    assert.ok(value>0 && value<1);
  }
});

test('逐步比较相邻两项，升降序保留重复值原顺序，不改写输入或上一帧',()=>{
  const eq=machine(['a','b','direction'],{swap:['$a','$b','-','$direction','*',0,'gt']});
  for(const sample of [[2,1],[6,-2,6,0,4,9],Array.from({length:16},(_,i)=>16-i)]) for(const direction of [1,-1]){
    const values=Object.freeze([...sample]);
    let ids=sample.map((_,i)=>i),frames=1;
    for(let end=values.length-1;end>0;end--)for(let i=0;i<end;i++){
      const a=values[ids[i]], b=values[ids[i+1]], expected=ids.slice();
      eq.begin(frames,{a,b,direction});
      if((a-b)*direction>0) [expected[i],expected[i+1]]=[expected[i+1],expected[i]];
      const next=ids.slice();
      if(eq.value('swap')) [next[i],next[i+1]]=[next[i+1],next[i]];
      assert.deepEqual(next,expected);
      for(const frame of [ids,next]) assert.ok(validateSpec({kind:'chart',values:frame.map(index=>values[index])}));
      ids=next;
      frames+=2;
    }
    assert.equal(frames,sample.length*(sample.length-1)+1);
    assert.deepEqual(ids,sample.map((_,i)=>i).sort((a,b)=>direction*(values[a]-values[b])));
    assert.deepEqual(sample,values);
  }
});
