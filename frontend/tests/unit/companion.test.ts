import assert from 'node:assert/strict';
import test from 'node:test';
import { glow } from '../../src/features/companion/breath.ts';
import { moods } from '../../src/features/companion/moves.ts';
import { Pose, cues, type Expression } from '../../src/features/companion/pose.ts';
import { acts, destination, drop, enqueue, pick, release, start, touch, visible, type Route } from '../../src/features/companion/route.ts';

const dt = 1/120;
function player() {
  const changes:Expression[] = [];
  const bursts:[string,number][] = [];
  const pose = new Pose(e=>changes.push(e),(key,count)=>bursts.push([key,count]));
  const tick = (gaze=0) => pose.tick(dt,gaze,0,0,0,false);
  return { pose, changes, bursts, tick };
}
const run = (tick:()=>void, seconds:number) => { for (let i=0;i<seconds/dt;i++) tick(); };

test('十二种情绪共 120 个动作，按动作谱的速度完整播放，逐帧保持有限值',()=>{
  assert.equal(moods.length,12);
  const names = new Set<string>();
  for (const [mood,group] of moods.entries()) {
    assert.equal(group.moves.length,10,group.name);
    for (const [move,{name,steps}] of group.moves.entries()) {
      names.add(name);
      const {pose,changes,tick} = player();
      const seconds = steps.split('/').reduce((sum,step)=>sum+parseFloat(step),0)/10/group.tempo;
      assert.ok(seconds>0 && seconds<10,name);
      pose.play(mood,move);
      assert.ok(pose.acting,name);
      while (pose.acting && pose.time<seconds+2*dt) {
        tick();
        assert.ok(Object.values(pose.body).every(Number.isFinite),name);
        assert.ok(Object.values(pose.velocity).every(Number.isFinite),name);
        assert.ok([pose.blink,pose.eyes,pose.jump].every(Number.isFinite),name);
        assert.ok(pose.body.z>0,name);
      }
      assert.equal(pose.acting,false,name);
      assert.ok(Math.abs(pose.time-seconds)<=dt+1e-8,name);
      assert.deepEqual(changes,[{mood,move},{mood}],name);
      assert.equal(pose.eyes,0,name);
    }
  }
  assert.equal(names.size,120);
});

test('九种提示和功能触发的动作都对应指定的表情',()=>{
  const expected = {
    idle:'平静·慢慢眨眼', working:'思考·加载中', ready:'思考·灵光一闪', failed:'思考·满头问号',
    answering:'思考·拨转圆环', first:'好奇·歪头', second:'好奇·竖起圆环',
    left:'好奇·瞥一眼', right:'好奇·瞥一眼',
  };
  assert.deepEqual(Object.keys(cues).sort(),Object.keys(expected).sort());
  const {pose,changes} = player();
  const name = ({mood,move}:Expression) => moods[mood].name+'·'+moods[mood].moves[move!].name;
  for (const stage of Object.keys(expected) as (keyof typeof expected)[]) {
    pose.signal(stage);
    assert.equal(name(changes.at(-1)!),expected[stage],stage);
  }
  pose.signal();
  assert.equal(pose.mood,0);
  assert.equal(pose.acting,false);
  const named = Object.fromEntries(Object.entries(acts).map(([key,[mood,move]])=>[key,name({mood,move})]));
  assert.deepEqual(named,{
    hatch:'开心·转个圈', wave:'开心·挥挥手', joy:'开心·连环蹦', smile:'开心·弯眼笑', nod:'开心·点头哼歌',
    tilt:'好奇·歪头', wink:'得意·眨个眼', peek:'好奇·踮脚张望', gasp:'惊慌·倒吸一口气',
  });
});

test('左右光带引导视线，静态姿态也看向对应的一边，动作时长跟随光带',()=>{
  for (const side of ['left','right'] as const) {
    const sign = side==='left' ? -1 : 1;
    for (const duration of [400,1000,5000]) {
      const {pose,tick} = player();
      pose.signal(side,true,duration);
      while (pose.time<duration/2000) tick();
      assert.ok(pose.acting);
      assert.ok(pose.body.h*sign>4,side);
      while (pose.acting && pose.time<duration/1000+2*dt) tick();
      assert.equal(pose.acting,false);
      assert.ok(Math.abs(pose.time-duration/1000)<=dt+1e-8);
      pose.signal(side,false);
      run(tick,.5);
      assert.equal(pose.acting,false);
      assert.ok(pose.body.h*sign>4 && pose.body.r*sign>1,side);
    }
  }
});

test('短提示或手动动作结束后回到仍亮的灯，没有灯就恢复平静，不重复喷出星光',()=>{
  const {pose,bursts,tick} = player();
  pose.signal('ready');
  run(tick,4);
  assert.deepEqual(bursts,[['!',1],['s',4]]);
  pose.signal('first');
  pose.signal('ready',false);
  pose.play(3,0);
  assert.equal(pose.manual,true);
  run(tick,5);
  assert.equal(pose.acting,false);
  assert.equal(pose.manual,false);
  assert.equal(moods[pose.mood].name,'思考');
  assert.ok(pose.body.e>12);
  assert.deepEqual(bursts,[['!',1],['s',4]]);
  pose.signal();
  pose.play(10,1);
  run(tick,8);
  assert.equal(moods[pose.mood].name,'平静');
});

test('有人靠近时放下闲着的小动作专心看着，灯引起的动作照常做完',()=>{
  const {pose,tick} = player();
  pose.signal('idle');
  assert.ok(pose.acting);
  pose.attend(true);
  assert.equal(pose.acting,false);
  run(()=>tick(6),20);
  assert.equal(pose.acting,false);
  assert.ok(pose.body.h>5);
  pose.attend(false);
  run(tick,1);
  assert.ok(Math.abs(pose.body.h)<1.5);
  pose.signal('ready');
  pose.attend(true);
  assert.ok(pose.acting);
});

test('很久没人理会打瞌睡，有动静便惊醒，正忙时不睡',()=>{
  const {pose,changes,tick} = player();
  pose.signal('working');
  pose.doze(true);
  assert.notEqual(moods[pose.mood].name,'困倦');
  pose.signal('idle',false);
  pose.doze(true);
  assert.equal(moods[pose.mood].name,'困倦');
  for (let i=0;i<120;i++) { run(tick,1); pose.doze(true); }
  assert.equal(moods[pose.mood].name,'困倦');
  assert.ok(changes.every(({mood,move})=>mood!==11 || move!==9));
  pose.doze(false);
  assert.deepEqual(changes.at(-1),{mood:11,move:9});
  run(tick,8);
  assert.equal(moods[pose.mood].name,'平静');
  pose.doze(true);
  pose.signal('ready');
  assert.equal(moods[pose.mood].name,'思考');
});

test('没人动它时从各种情绪里随机做动作，做完回到原来的样子',()=>{
  for (const [stage,home] of [[undefined,0],['ready',2]] as const) {
    const {pose,changes,tick} = player();
    pose.signal(stage,false);
    const from = changes.length;
    run(tick,7200);
    const seen = changes.slice(from), whims = seen.filter(e=>e.move!==undefined);
    // 每个动作后面都回到平静或仍亮着的灯，不会停在别的情绪里。
    for (const [i,{move}] of seen.entries()) {
      if (move===undefined) assert.equal(seen[i].mood,home);
      else assert.ok(i===seen.length-1 || seen[i+1].move===undefined);
    }
    const count = moods.map((_,mood)=>whims.filter(e=>e.mood===mood).length);
    assert.ok(count.slice(0,11).every(Boolean),'十一种情绪都会出现');
    assert.equal(count[11],0,'醒着时不做困倦的动作');
    assert.ok(count[0]>count[8]+count[9]+count[10],'安静的比低落发火的多');
    const names = whims.map(({mood,move})=>mood*10+move!);
    assert.ok(names.every((name,i)=>!names.slice(Math.max(0,i-5),i).includes(name)),'近来做过的不重复');
    assert.ok(new Set(names).size>80);
  }
  // 正在识别、预测失败和偏移提醒时不自己玩。
  for (const stage of ['working','answering','failed','first','second'] as const) {
    const {pose,changes,tick} = player();
    pose.signal(stage);
    run(tick,300);
    assert.ok(changes.every(({mood,move})=>mood===cues[stage][0] && (move===undefined || move===cues[stage][1])),stage);
  }
});

test('自己玩到一半有人靠近，就停下来看着，恢复原来的神情',()=>{
  const {pose,tick} = player();
  pose.signal('ready',false);
  while (!pose.whim) tick();
  assert.ok(pose.acting);
  pose.attend(true);
  assert.deepEqual([pose.acting,pose.whim,moods[pose.mood].name],[false,false,'思考']);
  run(tick,60);
  assert.equal(pose.acting,false);
});

test('呼吸亮度沿用发送键和光带的关键帧，强度按比例缩放',()=>{
  const near = (value:number, expected:number) => assert.ok(Math.abs(value-expected)<1e-9,value+' ≠ '+expected);
  const lamp = {stage:'working' as const,motion:'breath' as const,ms:1600,strength:100};
  near(glow(lamp,0),.32);
  near(glow(lamp,.47*1600),1);
  near(glow(lamp,1600),.32);
  near(glow(lamp,1.47*1600),1);
  near(glow({...lamp,strength:50},.47*1600),.5);
  near(glow({...lamp,stage:'second',motion:'pulse',ms:3200},.12*3200),1);
  near(glow({...lamp,stage:'second',motion:'pulse',ms:3200},3200),0);
  near(glow({...lamp,stage:'right',motion:'pulse',ms:1000},9999),0);
  near(glow({...lamp,stage:'ready',motion:'pulse',ms:600},9999),.5);
  near(glow({...lamp,stage:'idle',motion:'steady'},9999),.32);
});

test('新东西按先来后到排队，手上的事插到最前，做完回到原来的地方',()=>{
  let route:Route = {...start,map:true,rail:true};
  const go = (change:Partial<Route>) => { route = {...route,...change}; return destination(route).place; };
  assert.equal(go({}),'home');
  assert.equal(go(pick(route,'node:a')),'node:a');
  assert.equal(go(enqueue(route,'node:v1')),'node:v1');
  assert.equal(go(enqueue(route,'idea')),'node:v1');
  assert.equal(go(enqueue(route,'node:v1')),'node:v1');
  assert.deepEqual(route.queue,[['node:v1'],['idea']]);
  assert.equal(go(touch(route,'send',{place:'send'})),'send');
  assert.equal(go(touch(route,'carry',{place:'hand'})),'hand');
  assert.equal(go(release(route,'carry')),'send');
  assert.equal(go(release(route,'send')),'node:v1');
  // 点开第一个就去下一个，都看过后回原位，不停在刚点的虚节点上。
  assert.equal(go(pick(route,'node:v1')),'idea');
  assert.equal(go(pick(route,'idea')),'home');
  assert.equal(go(pick(route,'node:b')),'node:b');
  assert.deepEqual(drop(route,'missing'),{});
  assert.deepEqual(release(route,'missing'),{});
});

test('后面的先处理就直接离队，不打扰正等着的，也不会再去',()=>{
  let route:Route = {...start,map:true,rail:true};
  const go = (change:Partial<Route>) => { route = {...route,...change}; return destination(route).place; };
  go(enqueue(route,'node:a'));
  go(enqueue(route,'idea'));
  go(enqueue(route,'branch'));
  go(enqueue(route,'node:b'));
  assert.equal(go(pick(route,'node:b')),'node:a');
  assert.equal(go(drop(route,'idea')),'node:a');
  assert.deepEqual(route.queue,[['node:a'],['branch']]);
  assert.equal(go(pick(route,'node:a')),'branch');
  assert.equal(go(pick(route,'branch')),'home');
  // 又来一次相同的东西，按新到的重新排。
  assert.equal(go(enqueue(route,'idea')),'idea');
});

test('同一批虚节点点开任意一个就算看过，站着的那个消失便换到兄弟上',()=>{
  const route:Route = {...start,map:true,rail:true};
  const batch:Route = {...route,...enqueue(route,'node:a','node:b','node:c')};
  assert.equal(destination(batch).place,'node:a');
  const then:Route = {...batch,...enqueue(batch,'node:b','idea')};
  assert.deepEqual(then.queue,[['node:a','node:b','node:c'],['idea']]);
  for (const place of ['node:a','node:b','node:c']) {
    const seen = {...then,...pick(then,place)};
    assert.deepEqual(seen.queue,[['idea']],place);
    assert.equal(seen.rest,'home');
  }
  const gone:Route = {...then,...drop(then,'node:a')};
  assert.equal(destination(gone).place,'node:b');
  const last:Route = {...gone,...drop(gone,'node:b')};
  assert.equal(destination({...last,...drop(last,'node:c')}).place,'idea');
});

test('图谱收着时普通节点叫不走它，等待新节点时照样过去',()=>{
  const closed:Route = {...start,rest:'node:a'};
  assert.equal(destination(closed).place,'home');
  assert.equal(destination({...closed,...touch(closed,'merge',{place:'node:m'})}).place,'home');
  assert.equal(destination({...closed,...touch(closed,'drift',{place:'node:m',away:true})}).place,'node:m');
  const queued = {...closed,...enqueue(closed,'branch')};
  assert.equal(destination(queued).place,'branch');
  assert.equal(visible(queued,'branch'),false);
  assert.equal(destination({...queued,branch:'node:intent-1'}).place,'node:intent-1');
  assert.equal(visible({map:true,rail:false},'node:intent-1'),true);
  assert.equal(visible({map:true,rail:false},'idea'),false);
  assert.equal(visible({map:false,rail:false},'send'),true);
});
