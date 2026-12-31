import {expect,test,type Page} from '@playwright/test';
import {branchLast,createRegion,currentTitle,regionId,send,selectTreeNode} from './helpers';
import type {ConversationNode} from '../src/shared/types';

const board=(page:Page)=>page.locator('.stellar .graph-canvas');
const button=(page:Page,name:string)=>page.locator('.graph-section').getByRole('button',{name,exact:true});

test('实际分支沿树生长，悬停列表只高亮路径，图上悬停才展开，切换布局保留对话',async({page})=>{
  await page.goto('/');
  await createRegion(page,'光与影');
  await send(page,'为什么会有影子？');
  await branchLast(page,'方向');
  await send(page,'如何改变方向？');
  await branchLast(page,'高度');
  await selectTreeNode(page,'光与影');
  await branchLast(page,'明暗');
  const graph=board(page);
  await expect(graph).toHaveAttribute('data-node-count','4');
  const other=graph.locator('.react-flow__node').filter({hasText:'高度'});
  const dot=other.locator('.graph-node');
  const view=graph.locator('.react-flow__viewport');
  await expect(graph.locator('.react-flow__edge')).toHaveCount(3);
  const before=await view.getAttribute('style');
  await page.locator('.node-tree').getByRole('button',{name:'高度',exact:true}).hover();
  await expect(other).toHaveClass(/star-pointed/);
  await expect(graph.locator('.react-flow__edge.active-path')).toHaveCount(2);
  expect((await dot.boundingBox())!.width).toBeLessThan(28);
  expect(await view.getAttribute('style')).toBe(before);
  await expect(currentTitle(page)).toHaveText('明暗');
  // 画布外的节点在浏览器尝试将焦点滚入视野时也不能移动整层画布。
  expect(await graph.locator('.react-flow').evaluate(el => {
    el.scrollLeft = 28;
    return el.scrollLeft;
  })).toBe(0);
  await dot.hover();
  await expect.poll(async()=>Math.round((await dot.boundingBox())!.width)).toBe(168);
  const card=(await dot.boundingBox())!,box=(await graph.boundingBox())!;
  expect(card.x+card.width).toBeLessThanOrEqual(box.x+box.width);
  await button(page,'环形星轨').click();
  await expect(graph.locator('.star-ring')).toHaveCount(1);
  await expect(graph.locator('.star-spot')).toHaveCount(4);
  await expect(currentTitle(page)).toHaveText('明暗');
  await button(page,'图谱选项').click();
  await button(page,'聚焦轴').click();
  await expect(graph.locator('.react-flow__edge.active-path')).toHaveCount(0);
  await page.reload();
  await expect(button(page,'环形星轨')).toHaveAttribute('aria-pressed','true');
  await button(page,'图谱选项').click();
  await expect(button(page,'聚焦轴')).toHaveAttribute('aria-pressed','false');
  await page.keyboard.press('Escape');
  await expect(page.locator('.map-menu')).toHaveCount(0);
  await expect(button(page,'图谱选项')).toBeFocused();
  await expect(graph.locator('.star-spot')).toHaveCount(4);
});

test('73 个节点的区域在四种主题、侧栏和全屏均保留整棵树，排布不产生手动位置',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/');
  await createRegion(page,'英语语法');
  const url='/api/v1/regions/'+await regionId(page,'英语语法');
  const [root]:ConversationNode[]=await (await page.request.get(url+'/nodes')).json();
  const records=[root];
  for(let i=1;i<=72;i++){
    const parent=records[i<=6 ? 0 : i<=24 ? 1+Math.floor((i-7)/3) : 7+Math.floor((i-25)*18/48)];
    const title=i<=6 ? ['词性','句法','时态','语态','从句','语气'][i-1] : '研习方向 '+i;
    records.push({...root,title,id:'branch-'+i,depth:parent.depth+1,parentId:parent.id,
      sources:[{sourceId:parent.id,kind:'branch',through:null}]});
  }
  await page.route('**'+url+'/nodes',route=>route.fulfill({json:records}));
  await page.reload();
  const canvas=board(page);
  await expect(canvas.locator('.star-spot')).toHaveCount(73);
  const check=async()=>{
    await expect(canvas.locator('.react-flow__edge')).toHaveCount(72);
    await expect.poll(()=>canvas.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      const centers=new Set<string>();
      for(const item of el.querySelectorAll('.star-spot')){
        const b=item.getBoundingClientRect();
        const x=b.x+b.width/2,y=b.y+b.height/2;
        if(x<rect.left||x>rect.right||y<rect.top||y>rect.bottom)continue;
        centers.add(Math.round(x)+'/'+Math.round(y));
      }
      return centers.size;
    })).toBe(73);
  };
  for(const mode of ['树状脉络','环形星轨']){
    await button(page,mode).click();
    await check();
  }
  for(const theme of ['workshop','hologram','archive','light']){
    await page.evaluate(name=>{document.documentElement.dataset.theme=name},theme);
    const background=await canvas.locator('.star-spot[data-tier="1"] .graph-node').first().evaluate(el=>getComputedStyle(el).backgroundImage);
    expect(background.includes('gradient')).toBe(['workshop','hologram'].includes(theme));
  }
  await button(page,'全屏').click();
  await button(page,'图谱选项').click();
  await button(page,'大球').click();
  await expect(button(page,'大球')).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('Escape');
  await check();
  await button(page,'树状脉络').click();
  await button(page,'图谱选项').click();
  await button(page,'小球').click();
  await expect(button(page,'小球')).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('Escape');
  await check();
  await button(page,'退出全屏').click();
  await check();
  expect(await (await page.request.get(url+'/layout')).json()).toEqual({positions:[]});
});

test('旧图的五个节点可切换两种明显不同的布局，保留手调坐标，新拖动只影响当前布局',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/');
  const title='英语语法';
  await createRegion(page,title);
  await send(page,'从哪开始？');
  const url='/api/v1/regions/'+await regionId(page,title);
  const [root]:ConversationNode[]=await (await page.request.get(url+'/nodes')).json();
  for(const title of ['基础','如何识别句子中的核心成分','如何区分名词短语与代词']){
    expect((await page.request.post('/api/v1/nodes/'+root.id+'/children',{data:{title}})).ok()).toBeTruthy();
  }
  expect((await page.request.post(url+'/roots',{data:{title:'一般过去时'}})).ok()).toBeTruthy();
  const all:ConversationNode[]=await (await page.request.get(url+'/nodes')).json();
  const positions=[[-49,-33],[-185,98],[-76,229]].map(([x,y],i)=>({
    x,y,nodeId:all.find(n=>n.title===[title,'基础','一般过去时'][i])!.id,
  }));
  expect((await page.request.put(url+'/layout',{data:{positions}})).ok()).toBeTruthy();
  await page.reload();
  const canvas=board(page);
  const at=async()=>{
    const b=(await canvas.boundingBox())!;
    const n=await canvas.locator('.star-spot').evaluateAll(list=>list.map(el=>{
      const rect=el.getBoundingClientRect();
      return {title:el.querySelector('strong')!.textContent!,x:rect.x+rect.width/2,y:rect.y+rect.height/2};
    }));
    return Object.fromEntries(n.map(p=>[p.title,{x:(p.x-b.x)/b.width,y:(p.y-b.y)/b.height}]));
  };
  await expect(canvas.locator('.star-spot')).toHaveCount(5);
  await expect(canvas.locator('.react-flow__edge')).toHaveCount(3);
  await expect(button(page,'树状脉络')).toHaveAttribute('data-direction','down');
  await expect.poll(async()=>(await at())[title].y).toBeLessThan(.42);
  const tree=await at();
  expect(tree['基础'].y).toBeGreaterThan(tree[title].y+.2);
  expect(tree['基础'].x).toBeLessThan(tree[title].x);
  await button(page,'全屏').click();
  await expect(button(page,'树状脉络')).toHaveAttribute('data-direction','right');
  await expect.poll(async()=>{const t=await at();return t['基础'].x-t[title].x}).toBeGreaterThan(.15);
  await expect(currentTitle(page)).toHaveText(title);
  const wide=page.viewportSize()!;
  // 宽度保持在桌面布局范围内，否则窄屏会将整个侧栏收进抽屉。
  await page.setViewportSize({width:1180,height:1580});
  await expect(button(page,'树状脉络')).toHaveAttribute('data-direction','down');
  await expect.poll(async()=>{const t=await at();return t['基础'].y-t[title].y}).toBeGreaterThan(.12);
  await page.setViewportSize(wide);
  await expect(button(page,'树状脉络')).toHaveAttribute('data-direction','right');
  await expect(currentTitle(page)).toHaveText(title);
  await button(page,'退出全屏').click();
  await expect.poll(at).toEqual(tree);
  await button(page,'环形星轨').click();
  await expect.poll(async()=>(await at())[title].x).toBeCloseTo(.5,2);
  const orbit=await at();
  expect(orbit[title].y).toBeCloseTo(.5,2);
  expect(Object.values(orbit).filter(n=>n.x<.45)).toHaveLength(2);
  expect(Object.values(orbit).filter(n=>n.x>.55)).toHaveLength(2);
  await button(page,'手动位置').click();
  await expect.poll(at).not.toEqual(orbit);
  await button(page,'树状脉络').click();
  await expect.poll(at).toEqual(tree);
  expect((await (await page.request.get(url+'/layout')).json()).positions).toHaveLength(3);
  const box=(await canvas.boundingBox())!;
  const p=tree['基础'];
  const origin=box.x+p.x*box.width,top=box.y+p.y*box.height;
  await page.mouse.move(origin,top);
  await page.mouse.down();
  await page.mouse.move(origin+18,top-60,{steps:10});
  await expect(canvas).toHaveAttribute('data-node-dragging','true');
  await page.mouse.up();
  await expect(canvas).not.toHaveAttribute('data-node-dragging','true');
  await expect.poll(async()=>(await at())['基础'].y).toBeLessThan(p.y-40/box.height);
  await expect.poll(async()=>(await (await page.request.get(url+'/layout')).json()).positions
    .find((i:{nodeId:string})=>i.nodeId===positions[1].nodeId)?.x).not.toBe(-185);
  await page.reload();
  await expect(canvas.locator('.star-spot')).toHaveCount(5);
  await expect.poll(async()=>(await at())['基础'].y).toBeCloseTo(p.y-60/box.height,1);
  await button(page,'全屏').click();
  await expect.poll(async()=>{const t=await at();return t['基础'].x-t[title].x}).toBeGreaterThan(.15);
  await button(page,'退出全屏').click();
  await expect.poll(async()=>(await at())['基础'].y).toBeCloseTo(p.y-60/box.height,1);
  await button(page,'环形星轨').click();
  await expect.poll(at).toEqual(orbit);
});
