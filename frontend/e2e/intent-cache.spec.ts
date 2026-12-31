import { expect, test, type Page } from '@playwright/test';
import { answers, composer, currentTitle, selectTreeNode, send } from './helpers';
import { settings, open, options } from './embeddedIntent';
import { branch, buttons, nodes } from './intentModel';

test('不限方向在主图全部可选，降低上限保留草稿，恢复上限和重开都不重复请求', async ({page}) => {
  await page.setViewportSize({width:1320,height:760});
  await open(page,true);
  const counts:(number|null)[]=[];
  await page.route('**/nodes/*/intent', route => {
    const body = route.request().postDataJSON();
    counts.push(body.limit);
    return route.fulfill({json:{completion:'怎样安排顺序？',capsule:null,
      branches:Array.from({length:19},(_,i)=>({title:'子主题'+(i+1),question:'怎样检验第'+(i+1)+'项？'}))}});
  });
  const change = async (value:string,initial=false) => {
    await settings(page);
    if (initial) await page.getByText('仅分支', {exact:true}).click();
    await options(page).click();
    await page.getByLabel('虚节点数量').selectOption(value);
    await page.keyboard.press('Escape');
  };
  await change('unlimited',true);
  await send(page,'可以分开讨论哪些方向？');
  await answers(page).last().getByRole('button',{name:'从这里分支'}).click();
  const chips = page.getByRole('group',{name:'预测方向'}).locator('button[title]');
  await expect(chips).toHaveCount(19);
  await expect(nodes(page)).toHaveCount(19);
  await expect(nodes(page).last()).toBeInViewport();
  await chips.last().click();
  await expect(composer(page)).toHaveAttribute('placeholder','怎样检验第19项？');
  await expect(page.locator('.intent-map')).toContainText('子主题19');
  await composer(page).press('Tab');
  await expect(composer(page)).toHaveValue('怎样检验第19项？');
  await composer(page).fill('我的第十九项草稿');
  await change('2');
  await expect(chips).toHaveCount(2);
  await expect(nodes(page)).toHaveCount(2);
  await expect(composer(page)).toHaveValue('我的第十九项草稿');
  await change('unlimited');
  await expect(chips).toHaveCount(19);
  await page.reload();
  await expect(chips).toHaveCount(19);
  await expect(chips.last()).toHaveAttribute('aria-pressed','true');
  await expect(chips.last()).toBeInViewport({ratio:.95});
  await expect(composer(page)).toHaveValue('我的第十九项草稿');
  expect(counts).toEqual([null]);
});

async function selectWord(page:Page,word:string) {
  await answers(page).last().locator('.markdown p').first().evaluate((el,w)=>{
    const target=el.firstChild!;
    const start=target.textContent!.indexOf(w);
    const range=document.createRange();
    range.setStart(target,start);
    range.setEnd(target,start+w.length);
    const sel=window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
  },word);
  await page.getByRole('button',{name:'就这句分支'}).click();
  await expect(page.locator('.intent-source')).toHaveText(word);
}

test('划词只留最近一次，空结果可主动重试，关分支复用、换选区或重启丢弃预测', async ({page}) => {
  await page.addInitScript(()=>localStorage.setItem('mindnova.intent.mode','branch'));
  await open(page,true);
  const calls:string[]=[];
  await page.route('**/nodes/*/intent',route=>{
    const body=route.request().postDataJSON();
    calls.push(body.selection);
    const completion=calls.length===1 ? null : '从哪个角度理解'+calls.length+'？';
    return route.fulfill({json:{completion,branches:completion ? [{title:'角度',question:'如何测量？'}] : [],capsule:null}});
  });
  await send(page,'观察影长和亮度');
  const select=(word:string) => selectWord(page,word);
  const close=()=>page.getByRole('button',{name:'取消分支'}).click();
  await select('影长');
  await expect(page.locator('.intent-status')).toContainText('暂无建议');
  await close();
  for (const [word,n] of [['影长',2],['影长',2],['亮度',3],['影长',4]] as const) {
    await select(word);
    await expect(composer(page)).toHaveAttribute('placeholder','从哪个角度理解'+n+'？');
    await expect(page.locator('.intent-choices button')).toHaveCount(2);
    expect(calls.length).toBe(n);
    if (n!==4) await close();
  }
  await page.reload();
  await expect(answers(page)).toHaveCount(1);
  await expect(page.locator('.intent-source')).toHaveCount(0);
  await select('影长');
  await expect(composer(page)).toHaveAttribute('placeholder','从哪个角度理解5？');
  expect(calls).toEqual(['影长','影长','亮度','影长','影长']);
});

test('仅本机在清空和重新进入时补缺，已有灰字和主动忽略的建议不会再次预测',async({page})=>{
  // 固定本用例的接收方。并行修改全局配置的用例会更新版本，使旧缓存按设计失效。
  const initial=page.waitForResponse(/\/api\/v1\/settings\/model\?includeVersion=true/);
  await open(page,true);
  const settings=await (await initial).json();
  await page.route(/\/api\/v1\/settings\/model\?includeVersion=true/,route=>route.fulfill({json:settings}));
  let count=0;
  await page.route('**/nodes/*/intent',route=>{
    expect(route.request().postDataJSON().mode).toBe('chat');
    ++count;
    return route.fulfill({json:{completion:count===1?null:'从哪一步开始'+count+'？',branches:[],capsule:null}});
  });
  await send(page,'绘制光路的第一步是什么？');
  await expect.poll(()=>count).toBe(1);
  await page.waitForTimeout(500);
  expect(count).toBe(1);
  const input=composer(page);
  await input.fill('先想一想');
  await input.clear();
  await expect(input).toHaveAttribute('placeholder','从哪一步开始2？');
  await input.press('Tab');
  await expect(input).toHaveValue('从哪一步开始2？');
  await input.clear();
  await expect(input).toHaveAttribute('placeholder','从哪一步开始2？');
  await page.reload();
  await expect(input).toHaveAttribute('placeholder','从哪一步开始2？');
  expect(count).toBe(2);
  await page.evaluate(()=>{
    for (const k of Object.keys(localStorage).filter(k=>k.startsWith('mindnova.intent.workspace.'))) {
      const record=JSON.parse(localStorage.getItem(k)!);
      delete record.next;
      localStorage.setItem(k,JSON.stringify(record));
    }
  });
  await page.reload();
  await expect(input).toHaveAttribute('placeholder','从哪一步开始3？');
  await page.locator('.intent-dismiss').click();
  await page.reload();
  await expect(answers(page)).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(count).toBe(3);
});

const angles=[
  {title:'光源距离',question:'距离会怎样改变投影？'},
  {title:'光源高度',question:'高度会怎样改变影长？'},
  {title:'环境亮度',question:'背景变亮时怎样看清影子？'},
  {title:'投影方向',question:'如何从影子判断方位？'},
];

async function prepareDirections(page:Page) {
  await page.setViewportSize({width:1320,height:830});
  await page.addInitScript(()=>localStorage.setItem('mindnova.intent.mode','branch'));
  await open(page,true);
  const requests={predictions:0, messages:0, children:[] as {id:string;forkMessageId:string;selection?:string}[]};
  await page.route('**/nodes/*/intent',route=>{
    requests.predictions++;
    return route.fulfill({json:{completion:'还能调哪些变量？',capsule:null,
      branches:requests.predictions===1 ? angles : [...angles].reverse()}});
  });
  await send(page,'观察影长和亮度');
  page.on('request',r=>{
    if(r.method()!=='POST') return;
    if(r.url().endsWith('/children')) requests.children.push(r.postDataJSON());
    if(/\/messages(\?|$)/.test(r.url())) requests.messages++;
  });
  return requests;
}

test('悬停只有快捷键，单击预览，Shift 单击仅创建目标分支并带入未发送的首问', async({page})=>{
  const calls=await prepareDirections(page);
  await branch(page).click();
  const input=composer(page);
  const node=(i:number)=>nodes(page).filter({hasText:angles[i].title});
  const hint=page.locator('.intent-map [role=tooltip]:visible');
  await node(1).hover();
  await expect(hint).toHaveText('Shift＋左键创建分支\nShift＋右键拒绝方向');
  await expect(hint).toBeInViewport({ratio:.99});
  await expect(node(1)).not.toHaveAttribute('title',/.+/);
  await expect(input).toHaveAttribute('placeholder','还能调哪些变量？');
  await node(0).click();
  await expect(hint).toHaveCount(0);
  await expect(input).toHaveAttribute('placeholder',angles[0].question);
  await input.fill('我自己的距离问题');
  await page.getByLabel('分支标题').fill('我的距离实验');
  expect(calls.children).toHaveLength(0);
  await buttons(page,'全屏').click();
  const created=page.waitForResponse(r=>r.url().endsWith('/children'));
  await node(1).click({modifiers:['Shift']});
  expect((await created).ok()).toBe(true);
  await expect(currentTitle(page)).toHaveText(angles[1].title);
  await expect(input).toHaveValue(angles[1].question);
  await expect(answers(page)).toHaveCount(0);
  expect(calls.children).toHaveLength(1);
  expect(calls.children[0].forkMessageId).toBeTruthy();
  await selectTreeNode(page,'本机控制');
  await branch(page).click();
  await buttons(page,angles[0].title).click();
  await expect(input).toHaveValue('我自己的距离问题');
  await expect(page.locator('.intent-choices').getByText(angles[1].title)).toHaveCount(0);
  await expect(page.locator('.node-tree').getByText(angles[1].title,{exact:true})).toHaveCount(1);
  const second=page.waitForResponse(r=>r.url().endsWith('/children'));
  await buttons(page,angles[0].title).click({modifiers:['Shift']});
  expect((await second).ok()).toBe(true);
  await expect(currentTitle(page)).toHaveText('我的距离实验');
  await page.reload();
  await expect(input).toHaveValue('我自己的距离问题');
  expect(calls.children).toHaveLength(2);
  expect(calls.predictions).toBe(1);
  expect(calls.messages).toBe(0);
});

test('划词重算后草稿跟原方向，快捷接受携带原选区和改写文字',async({page})=>{
  const calls=await prepareDirections(page);
  await selectWord(page,'影长');
  const chip=(i:number)=>buttons(page,angles[i].title);
  const input=composer(page);
  for(let i=0;i<angles.length;i++){
    await chip(i).click();
    await input.press('Tab');
    await expect(input).toHaveValue(angles[i].question);
    if(i===1) await input.fill('换个角度测量高度');
  }
  await buttons(page,'取消分支').click();
  await selectWord(page,'亮度');
  await expect(chip(1)).toBeVisible();
  await buttons(page,'取消分支').click();
  await selectWord(page,'影长');
  await expect(chip(3)).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.intent-choices button')).toHaveCount(5);
  await expect(page.locator('.intent-choices select')).toHaveCount(0);
  await expect(input).toHaveValue(angles[3].question);
  await expect(chip(1)).toHaveAttribute('title','Shift＋左键创建分支\nShift＋右键拒绝方向');
  const created=page.waitForResponse(r=>r.url().endsWith('/children'));
  await chip(1).click({modifiers:['Shift']});
  expect((await created).ok()).toBe(true);
  await expect(currentTitle(page)).toHaveText(angles[1].title);
  expect(calls.children).toHaveLength(1);
  expect(calls.children[0].selection).toBe('影长');
  await expect.poll(()=>page.evaluate(id=>JSON.parse(localStorage.getItem('deep_mind_hybrid_drafts')||'{}')[id],
    calls.children[0].id)).toBe('> 影长\n\n换个角度测量高度');
  expect(calls.predictions).toBe(3);
  expect(calls.messages).toBe(0);
});

for (const layout of ['tree','orbit']) {
  test(layout+' · Shift 右键单独拒绝，保留手写内容，全部拒绝后不重新请求',async({page})=>{
    await page.addInitScript(layout=>localStorage.setItem('mindnova.stars.v1',JSON.stringify({layout})),layout);
    const calls=await prepareDirections(page);
    await branch(page).click();
    const node=(i:number)=>nodes(page).filter({hasText:angles[i].title});
    const chip=(i:number)=>buttons(page,angles[i].title);
    const reject={button:'right' as const,modifiers:['Shift' as const]};
    const input=composer(page);
    await expect(page.locator('.intent-map.'+layout)).toBeVisible();
    await expect(chip(0)).toHaveAttribute('title',/右键拒绝/);
    await node(0).click({button:'right'});
    await expect(buttons(page,'预览首问')).toBeVisible();
    await page.keyboard.press('Escape');
    await node(0).click();
    await input.fill('我写的距离问题');
    await page.getByLabel('分支标题').fill('我的距离实验');
    await node(1).click(reject);
    await expect(chip(1)).toHaveCount(0);
    await expect(node(1)).toHaveCount(0);
    await expect(buttons(page,'预览首问')).toHaveCount(0);
    await expect(chip(0)).toHaveAttribute('aria-pressed','true');
    await chip(0).click(reject);
    await expect(node(0)).toHaveCount(0);
    await expect(buttons(page,'草稿 1')).toHaveAttribute('aria-pressed','true');
    await expect(input).toHaveValue('我写的距离问题');
    await expect(page.getByLabel('分支标题')).toHaveValue('我的距离实验');
    await chip(2).click();
    await chip(2).click(reject);
    await expect(buttons(page,'原问题')).toHaveAttribute('aria-pressed','true');
    await expect(input).toHaveAttribute('placeholder','还能调哪些变量？');
    await node(3).click(reject);
    await expect(nodes(page)).toHaveCount(0);
    await buttons(page,'取消分支').click();
    await page.reload();
    await branch(page).click();
    await buttons(page,'草稿 1').click();
    await expect(input).toHaveValue('我写的距离问题');
    await expect(nodes(page)).toHaveCount(0);
    expect(calls).toEqual({predictions:1,messages:0,children:[]});
  });
}
