import assert from 'node:assert/strict';
import test from 'node:test';
import { newBranch, newNode } from '../../src/app/drawn.ts';
import { plan, positionsAt, relocate } from '../../src/features/graph/glide.ts';
import { starLayout } from '../../src/features/graph/starLayout.ts';
import { NODE_SIZE } from '../../src/features/graph/layout.ts';
import { advance } from '../../src/features/graph/stage.ts';
import { REST, timeStage } from '../../src/features/graph/stageClock.ts';
import { timing } from '../../src/shared/motion.ts';

const point = (x: number) => ({ x, y: 0 });
const still = { births: new Map(), parentOf: () => null };

test('换速时每个节点都保留各自的进度，反复换档到终点也不回放', () => {
  const start = new Map([['a', point(0)], ['b', point(0)]]);
  const one = new Map([['a', point(360)], ['b', point(0)]]);
  const target = new Map([['a', point(360)], ['b', point(120)]]);
  const a = plan(new Map(), start, one, 0, still);
  let flights = plan(a, positionsAt(a, one, 45, 90).points, target, 45, still);
  for (const [now, from, to] of [[60, 90, 360], [90, 360, 180], [120, 180, 45]]) {
    const at = positionsAt(flights, target, now, from);
    flights = plan(flights, at.points, target, now, still, to / from);
    const next = positionsAt(flights, target, now, to);
    for (const [id, p] of at.points) assert.ok(Math.abs(next.points.get(id)!.x - p.x) < 1e-6);
  }
  const end = positionsAt(flights, target, 170, 45);
  assert.equal(end.moving, false);
  assert.equal(end.points, target);
  assert.equal(plan(new Map(), end.points, target, 210, still, 4).size, 0);
  assert.equal(positionsAt(flights, target, 10, 0).points, target);
});

test('只有新长出的分支读取父节点，已移出的节点不再占用动画帧', () => {
  const shown = new Map(Array.from({length: 1600}, (_, i) => [String(i), point(i)]));
  const target = new Map(shown).set('branch', point(200)).set('free', point(20));
  const reads: string[] = [];
  const flights = plan(new Map(), shown, target, 0, {
    births: new Map([['branch', 'grow'], ['free', 'appear']]),
    parentOf: id => { reads.push(id); return '12'; },
  });
  assert.deepEqual(reads, ['branch']);
  assert.deepEqual(flights.get('branch')?.from, { x: 12, y: NODE_SIZE.height });
  assert.equal(positionsAt(flights, shown, 20, 140).moving, false);
});

test('位移保留手持节点、退场节点和测量结果，静止帧复用整个列表', () => {
  const nodes = ['same', 'move', 'held', 'out'].map(id => ({
    id, position: point(1), measured: NODE_SIZE, dragging: id === 'held', data: { title: id },
  }));
  const points = new Map([['same', point(1)], ['move', point(80)], ['held', point(5)]]);
  const moved = relocate(nodes, points);
  for (const index of [0, 2, 3]) assert.equal(moved[index], nodes[index]);
  assert.equal(moved[1].position.x, 80);
  assert.equal(nodes[1].position.x, 1);
  assert.equal(moved[1].data, nodes[1].data);
  assert.equal(moved[1].measured, nodes[1].measured);
  assert.equal(relocate(moved, points), moved);
});

const root = newNode('root', 'local', '起点');
const b = newBranch('b', root, 'm', '分支');
const c = newBranch('c', root, 'm', '更晚的分支');
const first = timeStage(advance(REST, { root, b }, 'scene'), REST, 0, timing.move);

test('刷新和晚到的新节点不会延长前一张卡片的退场，也不提前清掉新节点', () => {
  const leaving = timeStage(advance(first, { root }, 'scene'), first, 100, timing.move);
  const changed = timeStage(advance(leaving, { root: { ...root, title: '更新' }, c }, 'scene'), leaving, 180, timing.move);
  assert.equal(changed.next, 100 + timing.quick);
  const after = timeStage(changed, changed, changed.next, timing.move);
  assert.deepEqual(after.leaving, {});
  assert.equal(after.births.get('c'), 'grow');
  assert.equal(after.next, 180 + timing.move);
  assert.equal(timeStage(after, after, after.next, timing.move).next, Infinity);
});

test('回放快档下，退场途中立即撤销保留原位，淡完再出现才从父级长出', () => {
  const gone = timeStage(advance(first, { root }, 'scene'), first, 100, 45);
  assert.equal(gone.next, 145);
  const returned = timeStage(advance(gone, { root, b }, 'scene'), gone, 120, 45);
  assert.deepEqual(returned.leaving, {});
  assert.equal(returned.next, Infinity);
  assert.equal(returned.births.has('b'), false);
  const later = timeStage(advance(gone, { root, b }, 'scene'), gone, 146, 45);
  assert.equal(later.births.get('b'), 'grow');
  assert.equal(later.next, 191);
  assert.equal(timeStage(later, later, 150, 0).next, Infinity);
  assert.equal(timeStage(advance(later, { root, b }, 'other'), later, 150, 45).next, Infinity);
});

test('虚转实的轮廓在刷新后继续闭合，切回虚影立即结束', () => {
  const hint = { ...b, virtual: true };
  const before = timeStage(advance(REST, { root, b: hint }, 'scene'), REST, 0, timing.move);
  const solid = timeStage(advance(before, { root, b }, 'scene'), before, 10, timing.move);
  const fresh = timeStage(advance(solid, { root, b: { ...b, rounds: 1 } }, 'scene'), solid, 30, timing.move);
  assert.equal(fresh.solid.has('b'), true);
  assert.equal(fresh.next, 10 + timing.move);
  assert.equal(timeStage(advance(fresh, { root, b: hint }, 'scene'), fresh, 40, timing.move).next, Infinity);
});

import { endOf, GROWTH_TIME, scheduleGrowth, stageBudget, travel } from '../../src/features/graph/growth.ts';
import { focusDirections, predictionLayout } from '../../src/features/graph/predictionLayout.ts';

test('曲线先到，再舒展。四项同批错开且能在一个节拍内结束，减弱动态不排队',()=>{
  const a=scheduleGrowth('rise',10,GROWTH_TIME,0);
  const b=scheduleGrowth('rise',10,GROWTH_TIME,3);
  assert.equal(b.at-a.at,435);
  assert.ok(endOf(b)<=GROWTH_TIME+10);
  assert.ok(travel(a,a.open).progress>.95 && travel(a,a.at+200).dot>.5);
  assert.equal(travel(a,endOf(a)).dot,0);
  assert.equal(stageBudget(0,false),0);
  assert.equal(scheduleGrowth('appear',1,GROWTH_TIME,0).open,1);
  const seen=new Map([['parent',point(0)]]);
  const target=new Map([['parent',point(15)],['child',point(120)]]);
  const move=plan(new Map(),seen,target,1,{births:new Map([['child','grow']]),parentOf:()=> 'parent',
    growth:new Map([['child',b]])});
  assert.deepEqual([...move.keys()],['parent']);
});
test('四条流的到达次序不改变前面的槽位和取景范围，也不预建空方向',()=>{
  const parent=newNode('r','p','灯');
  const items=Array.from({length:4},(_,i)=>({...parent,id:'node'+i,parentId:parent.id}));
  for(const size of [{width:344,height:610},{width:1200,height:660},{width:335,height:292},{width:262,height:222}]){
    const one=predictionLayout(parent,items.slice(0,1),size,4,0);
    const many=predictionLayout(parent,items,size,4,0);
    assert.deepEqual(many.slots,one.slots);
    assert.deepEqual(many.positions.slice(0,2),one.positions);
    assert.equal(Object.keys(one.shown).length,2);
  }
});

test('长列表按实际空间分页，切到尾项仍有定位，后来的节点不改变已有槽位', () => {
  const parent = newNode('r','p','光');
  for (const limit of [8, null]) {
    const items = Array.from({length:limit ?? 29}, (_,i) => ({...parent,id:'child'+i,parentId:parent.id}));
    for (const size of [{width:265,height:375}, {width:300,height:500}, {width:340,height:425}, {width:500,height:620}, {width:1120,height:714}]) {
      const one = predictionLayout(parent,items.slice(0,1),size,limit,0);
      const last = predictionLayout(parent,items,size,limit,items.length-1);
      if (size.width === 300 && limit === 8) {
        assert.equal(last.pages,1);
        assert.equal(last.positions.length,9);
      }
      assert.equal(last.page, last.pages-1);
      assert.ok(last.shown[items.at(-1)!.id]);
      const shown = [];
      for (let page=0;page<last.pages;page++) {
        const view = predictionLayout(parent,items,size,limit,0,page);
        assert.deepEqual(view.slots,one.slots);
        shown.push(...view.positions.slice(1).map(p => p.nodeId));
      }
      assert.deepEqual(shown,items.map(item => item.id));
    }
  }
});

test('小屏先聚焦来源，展开后真实节点保留原坐标，四个方向与来源都在画面里',()=>{
  const size={width:372,height:584};
  const items=Array.from({length:4},(_,i)=>newBranch('item'+i,c,'m','方向'+i));
  for(const plane of ['down','orbit'] as const){
    const base=starLayout({root,b,c},[{nodeId:b.id,x:-5,y:310}],size,plane);
    const plan=predictionLayout(c,items,size,4,-1,undefined,plane);
    const start=focusDirections(base,plan,false);
    const result=focusDirections(base,plan,true);
    assert.deepEqual(start.home,result.home);
    assert.deepEqual(start.places,base.places);
    assert.equal(base.places.size,3);
    assert.equal(result.places.size,7);
    for(const [id,p] of base.places)assert.deepEqual(result.places.get(id),p);
    for(const n of [c,...items]){
      const p=result.places.get(n.id)!;
      const x=p.x+NODE_SIZE.width/2+result.home.x,y=p.y+NODE_SIZE.height/2+result.home.y;
      assert.ok(x>=22 && x<=size.width-22 && y>=22 && y<=size.height-22);
    }
  }
});
