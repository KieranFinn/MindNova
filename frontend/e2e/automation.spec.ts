import { expect, test, type Page } from '@playwright/test';
import { open, options, settings } from './embeddedIntent';
import { answers, artifact, composer, createRegion, openRegions, send, settingsPage } from './helpers';
import { test as reportTest, offer } from './report-session';

const modes = (page: Page) => settingsPage(page, '自动化');
const choose = (page: Page, name: string) => page.getByRole('radio', {name}).check();
const close = (page: Page) => page.getByRole('button',{name:'关闭设置'}).click();
async function automation(page: Page) {
  await openRegions(page);
  await page.getByRole('button',{name:/^设置/}).click();
  await modes(page);
}
async function chat(page: Page, text: string) {
  const sent = page.waitForRequest(r => r.method() === 'POST' && r.url().includes('/messages?stream='));
  await send(page,text);
  return (await sent).postDataJSON();
}

test('模式限制实际预测和随问整理，保留手写、已关闭项和分支预生成设置', async ({page}) => {
  const {intents} = await open(page,true);
  const input = composer(page);
  const branch = answers(page).last().getByRole('button', {name:'从这里分支'});
  await settings(page);
  await options(page).click();
  await page.getByLabel('子节点方向预测').selectOption('auto');
  await page.getByRole('switch',{name:'灵感胶囊虚影'}).click();
  await modes(page);
  await expect(page.getByRole('radio',{name:'探索模式'})).toBeChecked();
  await expect(page.locator('.automation-effective')).toContainText('预生成方向');
  await page.screenshot({path:artifact('automation.png'),animations:'disabled'});
  await choose(page,'辅助模式');
  await expect(page.locator('.automation-effective')).toContainText('点击分支看方向');
  await close(page);
  expect((await chat(page,'怎样观察光线？')).nodeReview).toBeUndefined();
  await expect(input).toHaveAttribute('placeholder','如果改变观察角度呢？');
  expect(intents).toMatchObject([{mode:'chat',automatic:true,withDirections:false,capsule:false}]);
  await branch.click();
  await expect(input).toHaveAttribute('placeholder','怎么验证？');
  expect(intents[1]).toMatchObject({mode:'branch',automatic:false,withDirections:true});
  await input.fill('自己的分支问题');
  await automation(page);
  await choose(page,'专注模式');
  await close(page);
  await expect(input).toHaveValue('自己的分支问题');
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(0);
  await page.getByRole('button',{name:'取消分支'}).click();
  expect((await chat(page,'入射光与反射光有什么关系？')).nodeReview).toBeUndefined();
  await branch.click();
  await expect(page.getByLabel('分支标题')).toBeVisible();
  await page.getByRole('button',{name:'取消分支'}).click();
  await input.fill('保留我的草稿');
  await page.reload();
  await expect(input).toHaveValue('保留我的草稿');
  await automation(page);
  await expect(page.getByRole('radio',{name:'专注模式'})).toBeChecked();
  expect(intents).toHaveLength(2);
  await choose(page,'探索模式');
  await page.getByRole('button',{name:/补全与提示设置/}).click();
  await options(page).click();
  await expect(page.getByRole('switch',{name:'灵感胶囊虚影'})).not.toBeChecked();
  await expect(page.getByLabel('子节点方向预测')).toHaveValue('auto');
  await close(page);
  expect((await chat(page,'怎样测量角度？')).nodeReview?.readAhead).toMatchObject({chat:true,directions:true,capsule:false});
  await expect.poll(()=>intents.length).toBe(3);
  expect(intents[2]).toMatchObject({mode:'chat',automatic:true,withDirections:true,capsule:false});
});

test('窄窗切换模式不授权已分配的 API，失效的版本授权不能恢复', async ({page}) => {
  const model = {provider:'openai',profileName:'复核',model:'review',baseUrl:'https://example.invalid/v1'};
  await page.route('**/settings/model?includeVersion=true',async route => {
    const reply = await (await route.fetch()).json();
    await route.fulfill({json:{...reply,taskModels:{coach:model,nodeContext:model,intent:model}}});
  });
  await page.addInitScript(()=>{
    localStorage.setItem('mindnova.task.access.nodeContext', JSON.stringify([-10,'nodeContext','复核','https://example.invalid','review']));
    localStorage.setItem('mindnova.intent.mode','branch');
  });
  await page.goto('/');
  await page.setViewportSize({width:375,height:780});
  await automation(page);
  await choose(page,'专注模式');
  await choose(page,'辅助模式');
  await choose(page,'探索模式');
  const summary = page.locator('.automation-effective');
  await expect(summary).toContainText('节点整理未启用');
  await expect(summary).toContainText('练习分析未启用');
  await expect(summary).not.toContainText('对话补全');
  expect(await page.locator('.settings-panel').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await page.screenshot({path:artifact('automation-phone.png'),animations:'disabled'});
  await page.getByRole('button',{name:'返回设置'}).click();
  await expect(page.getByRole('navigation', {name:'设置分类'}).getByRole('button', {name:'智能辅助'})).toBeVisible();
  expect(await page.evaluate(()=>[localStorage.getItem('mindnova.task.access.coach'),
    localStorage.getItem('mindnova.task.access.nodeContext'),localStorage.getItem('mindnova.intent.mode')]))
    .toEqual([null,JSON.stringify([-10,'nodeContext','复核','https://example.invalid','review']),'branch']);
});

reportTest('专注模式下 Big Bang 按需检查，单独确认后生成并可回看', async ({page,reports}) => {
  const paths: string[] = [];
  page.on('request',req=>{
    if (req.url().includes('/analysis/bigbang')) paths.push(req.method());
  });
  await page.goto('/');
  await automation(page);
  await choose(page,'专注模式');
  await close(page);
  await createRegion(page,'手动核对');
  for (const pair of reports.examples[0]) await send(page,...pair);
  await expect(offer(page)).toHaveCount(0);
  expect(paths).toEqual([]);
  const tab = page.locator('.tool-tabs').getByRole('button',{name:'Big Bang'});
  await tab.click();
  await expect(offer(page)).toBeVisible();
  expect(paths).toEqual(['GET']);
  await offer(page).click();
  await expect(page.getByTestId('bigbang-report')).toBeVisible();
  await page.getByRole('button',{name:'关闭 Big Bang'}).click();
  await tab.click();
  await expect(page.getByTestId('bigbang-report')).toBeVisible();
  expect(paths.filter(method=>method==='POST')).toHaveLength(1);
});

test('自动化页能看到正在预测的内容、模型，停止后迟到结果不写入',async ({page})=>{
  const gate=Promise.withResolvers<void>();
  const {intents} = await open(page,true,()=>gate.promise);
  try {
    await send(page,'观察角度改变时反光为什么改变？');
    await expect.poll(()=>intents.length).toBe(1);
    await automation(page);
    const work=page.getByRole('region',{name:'意图预测任务'});
    await expect(work).toContainText('正在生成对话补全');
    await expect(work).toContainText('Qwen3.5-2B · 本机推理');
    await expect(work).toContainText('本机控制');
    await page.screenshot({path:artifact('automation-busy.png'),animations:'disabled'});
    const stopped=page.waitForRequest(r=>r.method()==='POST' && r.url().endsWith('/cancel'));
    await work.getByRole('button',{name:'停止预测'}).click();
    await stopped;
    await expect(work).toHaveCount(0);
    gate.resolve();
    await close(page);
    await expect(page.locator('.composer-action')).toHaveAttribute('data-signal','idle');
    await expect(composer(page)).not.toHaveAttribute('placeholder','如果改变观察角度呢？');
    expect(intents).toHaveLength(1);
  } finally { gate.resolve(); }
});

test('切换模式保留现有的整理与分析授权，模型版本改变后两项都需重新允许',async ({page})=>{
  const model={provider:'openai',profileName:'复核',model:'review',baseUrl:'https://example.invalid/v1'};
  let version=71;
  await page.route('**/settings/model?includeVersion=true',async route=>{
    const reply=await (await route.fetch()).json();
    await route.fulfill({json:{...reply,version,taskModels:{intent:model,nodeContext:model,coach:model}}});
  });
  await page.goto('/');
  await page.evaluate(()=>{
    for (const key of ['nodeContext','coach']) localStorage.setItem('mindnova.task.access.'+key,
      JSON.stringify([71,key,'复核','https://example.invalid','review']));
  });
  await automation(page);
  const summary=page.locator('.automation-effective');
  const review='节点整理review · https://example.invalid';
  const coach='练习分析review · https://example.invalid';
  await expect(summary).toContainText(review);
  await expect(summary).toContainText(coach);
  await choose(page,'专注模式');
  await expect(summary).not.toContainText('example.invalid');
  await choose(page,'辅助模式');
  await expect(summary).not.toContainText(review);
  await expect(summary).not.toContainText(coach);
  await choose(page,'探索模式');
  await expect(summary).toContainText(review);
  await expect(summary).toContainText(coach);
  version++;
  await page.reload();
  await automation(page);
  await expect(summary).toContainText('节点整理未启用');
  await expect(summary).toContainText('练习分析未启用');
});
