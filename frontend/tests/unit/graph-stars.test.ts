import assert from 'node:assert/strict';
import test from 'node:test';
import { NODE_SIZE, type Topic } from '../../src/features/graph/layout.ts';
import { starLayout } from '../../src/features/graph/starLayout.ts';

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
for(const layout of ['tree','orbit'] as const)for(const [shape,parent] of Object.entries(shapes)){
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
test('有独立起点时，唯一带分支的起点仍在星轨中心，不改变父级',()=>{
  const nodes=tree(5,i=>i>0&&i<4?0:-1);
  const {places,middle}=starLayout(nodes,[],{width:330,height:715},'orbit');
  assert.deepEqual(places.get('n0'),{x:middle.x-NODE_SIZE.width/2,y:middle.y-NODE_SIZE.height/2});
  assert.equal(nodes.n4.parentId,null);
  assert.equal(places.size,5);
});
