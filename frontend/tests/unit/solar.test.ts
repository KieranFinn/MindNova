import assert from 'node:assert/strict';
import test from 'node:test';
import type { Model } from '../../src/features/interactive/contract.ts';
import { Equations } from '../../src/features/interactive/scene/math.ts';
import { definition, startingState, validateSpec } from '../../src/features/interactive/state.ts';
import { motion, piece } from '../graphics.ts';

// 旧案例的无量纲初值，仅用声明式指令验证。应用内没有天体名称表或轨道求解器。
const close=(a:number,b:number,tolerance=1e-9)=>assert.ok(Math.abs(a-b)<tolerance,a+' vs '+b);
const radius=.98331, ratio=5.97/1989000, mu=887.128*(1+ratio), v0=Math.sqrt(mu*(2/radius-1));
const spec:Model={
  ...motion, title:'椭圆运动',
  controls:[
    {key:'speed',label:'天数倍率',min:.1,max:10,step:.1,initial:1},
    {key:'earthMass',label:'质量倍率',min:.1,max:100,step:.1,initial:1},
    {key:'velocity',label:'初速倍率',min:.5,max:1.35,step:.01,initial:1},
  ],
  vars:{mu:'gravity',v0:'velocity',a:'axis',ecc:'eccentricity',period:'cycle'},
  programs:{
    gravity:[887.128,1,'$earthMass',ratio,'*','+','*'],velocity:[v0,'$velocity','*'],
    axis:[1,2/radius,'$v0',2,'pow','$mu','/','-','/'],
    eccentricity:[1,radius,'$a','/','-'], cycle:[365.257,'$a',3,'pow',mu,'*','$mu','/','sqrt','*'],
    days:['$t',12,'*','$speed','*'], x:['$a','$u','cos','$ecc','-','*'],
    y:['$a',1,'$ecc',2,'pow','-','sqrt','*','$u','sin','*'],
    r:['$a',1,'$ecc','$u','cos','*','-','*'],
    tick:['$a',1,'$ecc',2*Math.PI,'$t','*',12,'*','$speed','*','$period','/','cos','*','-','*'],
    correction:['$u','$u','$v','$u','sin','*','-','$t','-',1,'$v','$u','cos','*','-','/','-'],
    magnitude:['$mu',2,'$u','/',1,'$a','/','-','*','sqrt'],
    compress:['$u',1,'$u','+','/'],
  },
  objects:[{...piece,pos:['tick',0,0]}],readings:[{label:'周期',value:'cycle',unit:'天'}],
};
const initial={speed:1,earthMass:1,velocity:1};

test('一模拟秒对应十二天，通用时钟和独立倍率只改变采样时点',()=>{
  assert.ok(validateSpec(spec));
  const def=definition(spec), eq=new Equations(spec);
  assert.equal(def.rotate,true);
  assert.deepEqual(def.controls.map(c=>[c.key,c.min,c.max,c.initial]),[
    ['speed',.1,10,1],['earthMass',.1,100,1],['velocity',.5,1.35,1],
  ]);
  const first=startingState(spec,{step:1});
  eq.begin(first.time,initial); close(eq.value('days'),12/30);
  eq.begin(1/12,initial); close(eq.value('days'),1);
  eq.begin(1,{...initial,speed:10}); close(eq.value('days'),120);
});

test('通用算术反复应用同一修正量，995 组输入均满足椭圆方程',()=>{
  const eq=new Equations(spec);
  for(const e of [0,.01,.206,.75,.9]) for(let i=-99;i<=99;i++){
    const m=i*Math.PI/99;
    eq.begin(m,initial);
    let a=m;
    for(let j=0;j<12;j++){eq.sample(a,e);a=eq.value('correction');}
    close(a-e*Math.sin(a),m);
  }
});

test('同一参数曲线接受八组独立初值，周期末回到起始三维位置',()=>{
  const eq=new Equations({...motion,controls:['a','ecc','angle','days'].map(key=>({...motion.controls[0],key})),
    programs:{x:spec.programs.x,r:spec.programs.r,
      y:['$a','$u','sin','*',1,'$ecc',2,'pow','-','sqrt','*','$angle','cos','*'],
      z:['$a','$u','sin','*',1,'$ecc',2,'pow','-','sqrt','*','$angle','sin','*'],
      phase:[2*Math.PI,'$t','*','$days','/']},
    vars:{}});
  for(const [a,ecc,angle,days] of [[.387,.206,.122,88],[.723,.007,.059,224.7],[1,.01669,0,365.257],
    [1.524,.093,.032,687],[5.203,.049,.023,4332],[9.54,.054,.043,10760],
    [19.19,.047,.014,30688],[30.07,.009,.031,60180]]){
    const xyz=(t:number)=>{
      eq.begin(t,{a,ecc,angle,days});eq.sample(eq.value('phase')-.58);
      const position=eq.vec(['x','y','z']);
      close(Math.hypot(...position),eq.value('r'));
      return position;
    };
    const start=xyz(0),end=xyz(days);
    start.forEach((x,i)=>close(x,end[i]));
    if(a===.387) close(start[2],-.0246,.002);
  }
});

test('只改质量时保留初始位置和初速，质量变成十倍后周期缩短',()=>{
  const eq=new Equations(spec);
  eq.begin(0,initial);
  const before=eq.value('cycle'), speed=eq.value('velocity');
  close(before,365.257,.01); close(speed,30.286,.02); close(eq.value('r'),radius);
  eq.begin(0,{...initial,earthMass:10});
  close(eq.value('r'),radius);close(eq.value('velocity'),speed);
  close((before-eq.value('cycle'))*1440,29.15,.9);
});

test('改变初速保留出发点，减速缩短远侧距离，加速拉长远侧距离',()=>{
  const eq=new Equations(spec);
  for(const velocity of [.5,.8,.99,1,1.23,1.35]){
    eq.begin(0,{...initial,velocity});
    close(eq.value('r'),radius); close(eq.value('velocity')/v0,velocity);
    assert.equal(eq.value('axis')>1.00001,velocity>1);
    eq.sample(Math.PI);
    if(velocity===.8)assert.ok(eq.value('r')<.48);
    if(velocity===1.23)assert.ok(eq.value('r')>3);
  }
});

test('边界参数的椭圆保持能量和闭合，跳转后重新采样无累积漂移',()=>{
  const eq=new Equations(spec);
  for(const earthMass of [.1,1,10,100]) for(const velocity of [.5,.9916,1.35]){
    eq.begin(0,{...initial,earthMass,velocity});
    const a=eq.value('axis'),e=eq.value('eccentricity'),period=eq.value('cycle');
    assert.ok(Math.abs(e)<1 && a>0);
    const before=(v0*velocity)**2/2-887.128*(1+earthMass*ratio)/radius;
    for(const t of [1,10,100,365.25,36525,period,0]){
      eq.sample(t*2*Math.PI/period);
      const r=eq.value('r');
      close(Math.hypot(eq.value('x'),eq.value('y')),r);
      if(t===0 || t===period)close(r,radius);
      eq.sample(r);
      close(eq.value('magnitude')**2/2-887.128*(1+earthMass*ratio)/r,before,.015);
    }
  }
});

test('径向压缩只改变显示比例，保持单调且不改动轨道尺寸',()=>{
  const eq=new Equations(spec);
  eq.begin(0,initial);
  let last=0;
  for(const au of [.1,.3,1,2,5,10,20,30]){
    eq.sample(au);
    const r=eq.value('compress');
    assert.ok(r>last && r<=1);
    last=r;
  }
  close(eq.value('axis'),1);
});
