import assert from 'node:assert/strict';
import test from 'node:test';
import { NODE_SIZE, type Topic } from '../../src/features/graph/layout.ts';
import { starLayout, starLabels, treePlane } from '../../src/features/graph/starLayout.ts';

function tree(count:number,parent:(i:number)=>number) {
  const nodes:Record<string,Topic>={};
  for(let i=0;i<count;i++){
    const id='n'+i,p=parent(i);
    nodes[id]={id,parentId:p<0?null:'n'+p,title:id,virtual:false,rounds:1,placement:'main',
      createdAt:String(i).padStart(4,'0'),lockedBy:null,sources:[]};
  }
  return nodes;
}
const shapes:Record<string,(i:number)=>number>={
  宽树:i=>i?0:-1,长链:i=>i-1,多起点:()=>-1,多层:i=>Math.floor((i-1)/3),
};
for(const layout of ['tree','down','orbit'] as const)for(const [shape,parent] of Object.entries(shapes)){
  test(layout+' '+shape+' 在窄侧栏中保留 73 个互不重合的圆心',()=>{
    const box={width:326,height:606};
    const {places,home}=starLayout(tree(73,parent),[],box,layout);
    const seen=new Set<string>();
    for(const [id,p] of places){
      const x=(p.x+NODE_SIZE.width/2)*home.zoom+home.x;
      const y=(p.y+NODE_SIZE.height/2)*home.zoom+home.y;
      assert.ok(x>0&&x<box.width&&y>0&&y<box.height,id+' '+x+','+y);
      seen.add(Math.round(x)+'/'+Math.round(y));
    }
    assert.equal(seen.size,73);
  });
}
test('竖排密集分支保留顶层辨识度，预留的末尾分支补齐后视口稳定',()=>{
  const box={width:326,height:606};
  const nodes=tree(73,shapes.多层);
  const map=starLayout(nodes,[],box,'down');
  const dots=starLabels(map,nodes,'n0',new Set(['n0']),{layout:'tree',size:'auto',axis:true});
  assert.ok(dots.get('n0')!.radius*map.home.zoom>=7);
  assert.ok(dots.get('n1')!.side!<0);
  assert.ok((map.places.get('n0')!.y+NODE_SIZE.height/2)*map.home.zoom+map.home.y>30);
  const partial=starLayout(tree(71,shapes.多层),[],box,'down',{parent:'n23',remaining:2});
  assert.deepEqual(partial.home,map.home);
});

test('有独立起点时，唯一带分支的起点仍在星轨中心，不改变父级',()=>{
  const nodes=tree(5,i=>i>0&&i<4?0:-1);
  const {places,middle}=starLayout(nodes,[],{width:330,height:715},'orbit');
  assert.deepEqual(places.get('n0'),{x:middle.x-NODE_SIZE.width/2,y:middle.y-NODE_SIZE.height/2});
  assert.equal(nodes.n4.parentId,null);
  assert.equal(places.size,5);
});

test('侧栏保持竖排，底部保持横排，全屏按实际可用空间选择生长方向',()=>{
  for(const box of [{width:326,height:640},{width:1070,height:410}]){
    assert.equal(treePlane(box,'side'),'down');
    assert.equal(treePlane(box,'bottom'),'tree');
    assert.equal(treePlane(box,'full'),box.width>box.height?'tree':'down');
  }
});

test('竖向的层级、同级顺序和标题位置，流式分支补齐不推移原来的圆心',()=>{
  const box={width:330,height:640};
  const nodes=tree(6,i=>i<1?-1:i<3?0:1);
  const all=starLayout(nodes,[],box,'down');
  const p=(i:number)=>all.places.get('n'+i)!;
  assert.ok(p(0).y<p(1).y&&p(1).y<p(3).y);
  assert.equal(p(1).y,p(2).y);
  assert.ok(p(1).x<p(2).x&&p(3).x<p(4).x&&p(4).x<p(5).x);
  const first=starLayout(tree(4,i=>i<1?-1:i<3?0:1),[],box,'down',{parent:'n1',remaining:2});
  for(const [id,point] of first.places)assert.deepEqual(point,all.places.get(id));
  const labels=starLabels(all,nodes,'n1',new Set(['n0','n1']),{layout:'tree',size:'auto',axis:true});
  assert.ok(labels.get('n0')!.side!<0);
  assert.equal(labels.get('n1')!.side,0);
});
