import { expect, type Locator, type Page } from '@playwright/test';
import { forward, test } from './graphics';
import { answers, branchLast, createRegion, selectTreeNode, send } from './helpers';

test.use({ example:'practice', reducedMotion:'reduce' });

const cardFor = (page:Page)=>answers(page).last().locator('.practice-card');
async function open(page:Page, other=false) {
  await page.addInitScript(()=>localStorage.setItem('mindnova.intent.mode','off'));
  await page.goto('/');
  await createRegion(page,'计数');
  await send(page,'怎样求再增加两个后的数量？');
  if (other) {
    await branchLast(page,'其他主题');
    await send(page,'怎样检查结果？');
    await selectTreeNode(page,'计数');
  }
  await answers(page).last().getByRole('button',{name:'生题',exact:true}).click();
  const card = cardFor(page);
  await expect(card.locator('.practice-question')).toContainText('开始有 0 个');
  return card;
}

async function pick(card:Locator,correct=true) {
  const text=await card.locator('.practice-question').innerText();
  const count=Number(/开始有 (\d+) 个/.exec(text)?.[1]);
  const change=correct ? 2 : 1;
  const before=Number(await card.getAttribute('data-revision'));
  const answer=card.locator('.practice-option').filter({has:card.page().getByText(String(count+change),{exact:true})});
  await answer.click();
  await expect(card).toHaveAttribute('data-revision',String(before+1));
}

function calls(page:Page) {
  const result = {refills:[] as Record<string,unknown>[],local:0,cancel:0};
  page.on('request',req=>{
    if (req.method()!=='POST') return;
    if (/\/practices$/.test(req.url()) && req.postDataJSON().refill) result.refills.push(req.postDataJSON().refill);
    if (/\/practices\/[^/]+\/coach$/.test(req.url())) result.local++;
    if (/\/operations\/[^/]+\/cancel$/.test(req.url())) result.cancel++;
  });
  return result;
}

test('只在已保存的选择后调序，按需连续补题，刷新零重发',async({page})=>{
  const log=calls(page);
  const card=await open(page);
  const coached=page.waitForResponse(r=>r.url().endsWith('/coach'));
  await pick(card);
  expect((await coached).ok()).toBeTruthy();
  await expect(card.locator('.practice-question')).toContainText('开始有 1 个');
  await pick(card);
  await expect(card.locator('.practice-question')).toContainText('开始有 4 个');
  expect(log.refills).toHaveLength(0);
  await expect(card.getByRole('button',{name:'连续练习 · 暂停'})).toBeVisible();
  await card.getByRole('button',{name:'给点提示'}).click();
  await expect(card).toHaveAttribute('data-revision','4');
  expect(log.refills).toHaveLength(0);
  await pick(card);
  await expect.poll(()=>log.refills.length).toBe(1);
  await expect(card.getByRole('button',{name:'停止补题'})).toHaveCount(0);
  expect(log.refills[0]).toMatchObject({scope:'continuous',automatic:true,coached:true,count:5,revision:5});
  await pick(card);
  await pick(card);
  await expect.poll(()=>log.refills.length).toBe(2);
  await expect(card.getByRole('button',{name:'停止补题'})).toHaveCount(0);
  await expect(card.locator('.practice-question')).toBeVisible();
  const current=await card.locator('.practice-question').innerText();
  const local=log.local;
  await page.reload();
  await expect(card.locator('.practice-question')).toHaveText(current);
  await expect(card.getByRole('button',{name:'连续练习 · 暂停'})).toBeVisible();
  expect(log.local).toBe(local);
  expect(log.refills).toHaveLength(2);
  await card.getByRole('button',{name:'连续练习 · 暂停'}).click();
  await page.reload();
  await expect(card.getByRole('button',{name:'恢复连续练习'})).toBeVisible();
  await pick(card);
  await pick(card);
  await expect(card.getByRole('button',{name:'恢复连续练习'})).toBeVisible();
  expect(log.refills).toHaveLength(2);
  await card.getByRole('button',{name:'恢复连续练习'}).click();
  expect(log.refills).toHaveLength(2);
  await pick(card);
  await expect.poll(()=>log.refills.length).toBe(3);
});

test('专注与辅助模式暂停分析和连续补题，仍可手动补题并保留整组暂停',async({page})=>{
  const log=calls(page);
  const card=await open(page);
  const change=async(name:string)=>{
    await page.getByRole('button',{name:/^设置/}).click();
    await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'自动化'}).click();
    await page.getByRole('radio',{name}).check();
    await page.getByRole('button',{name:'关闭设置'}).click();
  };
  await change('专注模式');
  await expect(card).toContainText('专注模式 · 已暂停模型分析和自动补题');
  for (let i=0;i<3;i++) await pick(card);
  await change('辅助模式');
  for (let i=0;i<2;i++) await pick(card);
  const more=card.getByRole('button',{name:'再来几个例子'});
  await expect(more).toBeVisible();
  expect(log.local).toBe(0);
  expect(log.refills).toHaveLength(0);
  await more.click();
  await expect.poll(()=>log.refills.length).toBe(1);
  expect(log.refills[0]).toMatchObject({automatic:false,scope:'focus_once'});
  await expect(card.getByRole('button',{name:'停止补题'})).toHaveCount(0);
  await change('探索模式');
  await card.getByRole('button',{name:'连续练习 · 暂停'}).click();
  await change('专注模式');
  await change('探索模式');
  await expect(card.getByRole('button',{name:'恢复连续练习'})).toBeVisible();
  expect(log.refills).toHaveLength(1);
  expect(log.local).toBe(0);
});

test('没有练习设置栏，旧许可关闭、日额度耗尽也会继续按需补题',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('mindnova.practice.continuous.v1',JSON.stringify({
    local:false,recipient:'',paused:false,day:new Date().toDateString(),used:24,limit:24,
  })));
  const log=calls(page);
  const card=await open(page);
  await page.getByRole('button',{name:/^设置/}).click();
  const nav = page.getByRole('navigation',{name:'设置分类'});
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('button',{name:'练习'})).toHaveCount(0);
  await expect(page.getByText('每天自动补题上限')).toHaveCount(0);
  await page.getByRole('button',{name:'关闭设置'}).click();
  await expect(card.getByRole('button',{name:'连续练习 · 暂停'})).toBeVisible();
  expect(log.refills).toHaveLength(0);
  for (let i=0;i<9;i++) {
    await pick(card);
    await expect(card.getByRole('button',{name:'停止补题'})).toHaveCount(0);
  }
  expect(log.local).toBe(0);
  expect(log.refills.length).toBeGreaterThan(3);
  expect(log.refills.every(r=>!r.coached && r.scope==='continuous')).toBeTruthy();
  await expect(card.locator('.practice-question')).toBeVisible();
});

test('连续三题受阻暂停，手动停止或切走时取消当前批次',async({page})=>{
  const log=calls(page);
  const card=await open(page,true);
  for (let i=0;i<3;i++) await pick(card,false);
  await expect(card).toContainText('暂不加题');
  expect(log.refills).toHaveLength(0);
  const gate=Promise.withResolvers<void>();
  await page.route('**/nodes/*/practices',async r=>{
    await gate.promise;
    await r.abort().catch(()=>undefined);
  });
  try {
    await pick(card);
    await expect.poll(()=>log.refills.length).toBe(1);
    await expect(card.getByRole('button',{name:'停止补题'})).toBeVisible();
    await selectTreeNode(page,'其他主题');
    await expect.poll(()=>log.cancel).toBeGreaterThan(0);
    await selectTreeNode(page,'计数');
    await expect(card).toHaveAttribute('data-revision','5');
    expect(log.refills).toHaveLength(1);
  } finally { gate.resolve(); }
});

test('预备下一组后重开仍保留当前题、最后一次解析和切组历史',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('mindnova.practice.localCoach','off'));
  const log=calls(page);
  const card=await open(page);

  const first=await card.getAttribute('data-practice');
  const groups=card.getByRole('combobox',{name:'切换练习组'});
  let done=0;
  while (!(await groups.count()) && done<31) {
    await pick(card);
    await expect(card.getByRole('button',{name:'停止补题'})).toHaveCount(0);
    done++;
  }
  await expect(groups).toHaveValue(first!);
  const n=log.refills.length;
  const size=Number(log.refills.at(-1)!.count);
  expect(size).toBeGreaterThanOrEqual(31);
  expect(done).toBeLessThan(size);
  await page.reload();
  await expect(card.locator('.practice-question')).toContainText('开始有 '+done+' 个');
  expect(log.refills).toHaveLength(n);
  while (++done<size) await pick(card);
  await card.locator('.practice-option-text').filter({hasText:new RegExp('^'+(size+1)+'$')}).click();
  await expect(card).not.toHaveAttribute('data-practice',first!);
  await expect(card.locator('.practice-feedback')).toContainText('开始有 '+(size-1)+' 个');
  await expect(card.locator('.practice-question')).toContainText('开始有 '+size+' 个');
  await groups.selectOption(first!);
  await expect(card.locator('.practice-count')).toContainText('已练 '+size+' 题');
  expect(log.refills).toHaveLength(n);
});

test('补题失败保留进度且不自动重试，切换连接只在再次作答后按新版本补题',async({page})=>{
  const log=calls(page);
  const card=await open(page);
  await page.route('**/nodes/*/practices',r=>r.fulfill({status:502,json:{message:'模拟不可用'}}));
  for (let i=0;i<3;i++) await pick(card);
  await expect(card.getByRole('button',{name:'恢复连续练习'})).toBeVisible();
  await pick(card);
  expect(log.refills).toHaveLength(1);
  await page.route(/\/settings\/model\?includeVersion/,async route=>{
    const response=await forward(route);
    await route.fulfill({response,json:{...await response.json(),model:'另一连接',version:10}});
  });
  await page.reload();
  await expect(card).toHaveAttribute('data-revision','5');
  await expect(card.getByRole('button',{name:'连续练习 · 暂停'})).toBeVisible();
  expect(log.refills).toHaveLength(1);
  const sent=page.waitForRequest(r=>r.url().endsWith('/practices') && r.method()==='POST');
  await pick(card);
  expect((await sent).postDataJSON()).toMatchObject({modelVersion:10,refill:{scope:'continuous'}});
});

test('暂停只属于当前练习，其他练习仍能自动接续',async({page})=>{
  const log=calls(page);
  const card=await open(page);
  await card.getByRole('button',{name:'连续练习 · 暂停'}).click();
  await send(page,'再给我一个例子');
  await answers(page).last().getByRole('button',{name:'生题',exact:true}).click();
  await expect(card.getByRole('button',{name:'连续练习 · 暂停'})).toBeVisible();
  await expect(answers(page).first().getByRole('button',{name:'恢复连续练习'})).toBeAttached();
  for (let i=0;i<3;i++) await pick(card);
  await expect.poll(()=>log.refills.length).toBe(1);
  expect(log.refills[0].scope).toBe('continuous');
});
