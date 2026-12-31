import assert from 'node:assert/strict';
import test from 'node:test';
import { effects, feelings, glance, understood } from '../../src/features/companion/feelings.ts';
import { Heart } from '../../src/features/companion/heart.ts';
import { moods } from '../../src/features/companion/moves.ts';
import { Pose, type Expression } from '../../src/features/companion/pose.ts';
import { acts } from '../../src/features/companion/route.ts';
import { Shake } from '../../src/features/companion/spring.ts';

const dt = 1/120;
const named = (mood:number) => moods[mood].name;
function player() {
  const changes:Expression[] = [];
  const pose = new Pose(e=>changes.push(e),()=>{});
  const run = (seconds:number) => { for (let i=0;i<seconds/dt;i++) pose.tick(dt,0,0,0,0,false); };
  return { pose, changes, run };
}

test('心情此消彼长，最高的说了算，相近时不来回跳，淡了便平静',()=>{
  const heart = new Heart();
  heart.feel('奇4');
  assert.equal(named(heart.mood),'好奇');
  heart.feel('喜5奇-2');
  assert.equal(named(heart.mood),'开心');
  heart.feel('兴6');
  assert.equal(named(heart.mood),'开心');
  heart.feel('兴2');
  assert.equal(named(heart.mood),'兴奋');
  heart.feel('怒9兴9');
  assert.ok(heart.energy.every(value=>value>=0 && value<=1));
  for (let i=0;i<40/dt;i++) heart.fade(dt);
  assert.equal(heart.mood,0);
});

test('每种心情的回应都用得上约定的字，难过和被埋怨时不还嘴',()=>{
  const reached = new Set<number>();
  for (const feeling of feelings) {
    const strengths = effects[feeling].map(change=>{
      const heart = new Heart();
      heart.feel(change);
      assert.ok(heart.mood,feeling+' '+change);
      reached.add(heart.mood);
      return heart.energy[heart.mood];
    });
    assert.ok(strengths[0]<=strengths[1] && strengths[1]<=strengths[2],feeling);
  }
  assert.ok(!reached.has(10),'不会对用户生气');
  for (const mood of [1,2,3,4,5,6,7,8,9,11]) assert.ok(reached.has(mood),named(mood));
  for (const [,,change] of Object.values(acts)) { const heart = new Heart(); heart.feel(change); assert.ok(heart.mood); }
});

test('新说的话盖过先前的心情，再轻也听得见',()=>{
  for (const feeling of feelings) for (const change of effects[feeling]) {
    const fresh = new Heart(), upset = new Heart();
    fresh.feel(change);
    upset.feel('怒9思3奇2');
    upset.ease();
    upset.feel(change);
    assert.equal(upset.mood,fresh.mood,feeling+' '+change);
  }
});

test('越强烈动作越大，十二种情绪的 120 个动作都到得了',()=>{
  const average = (strength:number) => {
    let sum = 0;
    for (let i=0;i<300;i++) {
      const {pose,changes} = player();
      pose.react('喜'+strength);
      sum += changes.at(-1)!.move!;
    }
    return sum/300;
  };
  assert.ok(average(9)-average(3) > 3);
  const seen = new Set<string>();
  for (let mood=0;mood<12;mood++) {
    const {pose,changes} = player();
    for (let i=0;i<4000;i++) {
      pose.heart.energy.fill(0);
      pose.heart.energy[mood] = Math.random();
      pose.react('',mood);
    }
    pose.play(11,9);
    for (const e of changes) seen.add(e.mood+','+e.move);
  }
  assert.equal(seen.size,120);
});

test('有心情时顺着心情玩，过去后恢复平静或仍亮着的灯',()=>{
  for (const [stage,home] of [[undefined,0],['idle',0],['ready',2]] as const) {
    const {pose,changes,run} = player();
    pose.signal(stage,false);
    pose.react('爱9');
    run(12);
    const own = changes.slice(1);
    assert.ok(own.every(e=>e.mood===5),stage);
    assert.ok(own.filter(e=>e.move!==undefined).length>=2,'不止做一个动作');
    run(40);
    assert.equal(pose.heart.mood,0);
    const rest = changes.slice().reverse().find(e=>e.move===undefined)!;
    assert.equal(rest.mood,home);
  }
});

test('灯在提醒时先顾着灯，心情还在就再接着',()=>{
  const {pose,run} = player();
  pose.react('喜9');
  pose.signal('working');
  assert.equal(named(pose.mood),'思考');
  run(3);
  assert.equal(named(pose.mood),'思考');
  pose.signal('idle');
  assert.equal(named(pose.mood),'开心');
  pose.signal('ready');
  assert.equal(named(pose.mood),'思考');
  run(3.5);
  assert.equal(named(pose.mood),'开心');
});

test('来回甩五下才晕，慢慢挪或停一会都不算',()=>{
  const shake = new Shake();
  const swing = (n:number, speed=900, gap=.1) => {
    shake.reset();
    return Array.from({length:n},(_,i)=>shake.swing(i%2 ? -9 : 9,1,i%2 ? -speed : speed,i*gap)).indexOf(true);
  };
  assert.equal(swing(8),4);
  assert.equal(swing(4),-1);
  assert.equal(swing(8,100),-1);
  assert.equal(swing(8,900,1.2),-1);
});

test('字面判断只认说自己的话，知识里的情绪词不算',()=>{
  const said:[string,string][] = [
    ['谢谢你，讲得很明白','thanks'], ['哈哈哈这个例子好好笑','glad'], ['我自己推出来了，全对！','proud'],
    ['我看了三遍还是没懂','puzzled'], ['快点快点，马上要交了','rushed'], ['唉，又错了','sad'],
    ['气死我了，这破代码跑不起来','angry'], ['你又答错了！能不能认真点','angry'], ['学了一整天，脑子转不动了','tired'],
    ['天哪，居然是这样！','surprised'], ['我很好奇黑洞里面到底有什么','curious'],
  ];
  for (const [text,feeling] of said) assert.equal(glance(text)?.feeling,feeling,text);
  for (const text of ['人为什么会生气？','抑郁症的诊断标准是什么','疲劳断裂的机理是什么','经验积累了多少才够','数据倾斜怎么办',
    '“谢谢”用日语怎么说','《悲惨世界》的主题是什么','悲观锁和乐观锁怎么选','`throw new Error("气死")` 是什么语法','继续','谢谢'.repeat(60)]) {
    assert.equal(glance(text),undefined,text);
  }
  assert.equal(glance('有点晕')?.level,1);
  assert.equal(glance('不太懂')?.level,2);
  assert.equal(glance('太棒了！！')?.level,3);
});

test('本机模型的答复只认约定的种类和强度',()=>{
  assert.deepEqual(understood({feeling:'sad',level:2}),{feeling:'sad',level:2});
  for (const value of [undefined,{},{feeling:'sad'},{feeling:'sad',level:4},{feeling:'bored',level:1},{feeling:1,level:1}]) {
    assert.equal(understood(value),undefined);
  }
});
