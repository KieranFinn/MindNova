import { expect, test, type Locator, type Page } from '@playwright/test';
import { androidChannel } from './androidChannel';
import { open } from './embeddedIntent';
import { composer, currentTitle, send } from './helpers';
import { branch, buttons, nodes } from './intentModel';

test.use({ viewport:{width:390,height:844}, isMobile:true, hasTouch:true, reducedMotion:'reduce' });

const directions = [
  {title:'光源距离',question:'改变距离会怎样影响投影？'},
  {title:'光源高度',question:'改变高度会怎样影响影长？'},
];

async function preview(page: Page) {
  await androidChannel(page);
  await page.addInitScript(() => localStorage.setItem('mindnova.intent.mode','branch'));
  await open(page,true);
  const calls = { children:0, messages:0, predictions:0 };
  await page.route('**/nodes/*/intent',route => {
    calls.predictions++;
    return route.fulfill({json:{completion:'还能调哪些变量？',capsule:null,branches:directions}});
  });
  await send(page,'观察光和影子');
  page.on('request',request => {
    if (request.method() !== 'POST') return;
    if (request.url().endsWith('/children')) calls.children++;
    if (/\/messages(\?|$)/.test(request.url())) calls.messages++;
  });
  await branch(page).tap();
  await expect(page.getByRole('group',{name:'预测方向'})).toContainText(directions[1].title);
  await buttons(page,'打开探索工具').tap();
  const node = (i:number) => nodes(page).filter({hasText:directions[i].title});
  await expect(node(1)).toBeInViewport();
  return { calls, node, hint:page.locator('.intent-swipe') };
}

// 真实触摸序列，保留 Chromium 长按菜单、滚动和 pointercancel 的竞争。
async function press(page: Page, target: Locator) {
  await target.tap({trial:true});
  const rect = (await target.boundingBox())!;
  const x = rect.x + rect.width/2, y = rect.y + rect.height/2;
  const finger = await page.context().newCDPSession(page);
  const touch = (type:'touchStart'|'touchMove'|'touchEnd'|'touchCancel', dx=0) =>
    finger.send('Input.dispatchTouchEvent', {type,touchPoints:
      type==='touchEnd'||type==='touchCancel' ? [] : [{x:x+dx,y}]});
  await touch('touchStart');
  return {
    move:(dx:number) => touch('touchMove',dx),
    release:async (cancel=false) => {
      await touch(cancel ? 'touchCancel' : 'touchEnd');
      await finger.detach();
    },
  };
}

test('安卓点按虚节点只预览对应首问', async ({page}) => {
  const {calls,node,hint}=await preview(page);
  await node(1).tap();
  await expect(composer(page)).toHaveAttribute('placeholder',directions[1].question);
  await expect(composer(page)).toHaveValue('');
  await expect(hint).toHaveCount(0);
  expect(calls).toEqual({children:0,messages:0,predictions:1});
});

test('安卓长按一秒左滑，抬手才创建分支并保留未发送的首问', async ({page}) => {
  const {calls,node,hint}=await preview(page);
  const finger=await press(page,node(1));
  await expect(hint).toHaveAttribute('data-action','idle',{timeout:2500});
  await finger.move(-68);
  await expect(hint).toHaveAttribute('data-action','accept');
  expect(calls.children).toBe(0);
  const created=page.waitForResponse(r=>r.url().endsWith('/children'));
  await finger.release();
  expect((await created).ok()).toBe(true);
  await expect(hint).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText(directions[1].title);
  await expect(composer(page)).toHaveValue(directions[1].question);
  expect(calls).toEqual({children:1,messages:0,predictions:1});
});

test('安卓长按后右滑只忽略命中方向，重开不重算', async ({page}) => {
  const {calls,node,hint}=await preview(page);
  const finger=await press(page,node(0));
  await expect(hint).toHaveAttribute('data-action','idle',{timeout:2500});
  await finger.move(68);
  await expect(hint).toHaveAttribute('data-action','reject');
  await expect(node(0)).toBeVisible();
  await finger.release();
  await expect(hint).toHaveCount(0);
  await expect(node(0)).toHaveCount(0);
  await expect(node(1)).toBeVisible();
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('shell',{detail:'back'})));
  await buttons(page,'取消分支').tap();
  await branch(page).tap();
  const choices=page.getByRole('group',{name:'预测方向'});
  await expect(choices).toContainText(directions[1].title);
  await expect(choices).not.toContainText(directions[0].title);
  expect(calls).toEqual({children:0,messages:0,predictions:1});
});

test('安卓不足一秒滑动、滑回原位或系统取消都不提交', async ({page}) => {
  const {calls,node,hint}=await preview(page);
  const quick=await press(page,node(0));
  await page.waitForTimeout(650);
  await quick.move(68);
  await quick.release();
  await expect(hint).toHaveCount(0);
  for (const cancel of [false,true]) {
    const finger=await press(page,node(0));
    await expect(hint).toHaveAttribute('data-action','idle',{timeout:2500});
    await finger.move(cancel ? -68 : 68);
    await expect(hint).toHaveAttribute('data-action',cancel ? 'accept' : 'reject');
    if (!cancel) {
      await finger.move(12);
      await expect(hint).toHaveAttribute('data-action','idle');
    }
    await finger.release(cancel);
    await expect(hint).toHaveCount(0);
    await expect(nodes(page)).toHaveCount(2);
    await expect(page.locator('dialog:modal')).toHaveCount(0);
  }
  expect(calls).toEqual({children:0,messages:0,predictions:1});
});

test('安卓右滑拒绝已编辑方向后，草稿能独立找回，其他方向不受影响',async({page})=>{
  const {calls,node,hint}=await preview(page);
  await node(0).tap();
  const input=composer(page);
  await expect(input).toHaveAttribute('placeholder',directions[0].question);
  await input.fill('用手电筒和一支铅笔怎么做这个实验？');
  await page.getByLabel('分支标题').fill('我的手电筒实验');
  await buttons(page,'打开探索工具').tap();
  const finger=await press(page,node(0));
  await expect(hint).toBeInViewport({ratio:1,timeout:2500});
  await finger.move(68);
  await expect(hint).toHaveAttribute('data-action','reject');
  await finger.release();
  await expect(node(0)).toHaveCount(0);
  await node(1).tap();
  await expect(input).toHaveAttribute('placeholder',directions[1].question);
  await expect(input).toHaveValue('');
  await buttons(page,'草稿 1').tap();
  await expect(input).toHaveValue('用手电筒和一支铅笔怎么做这个实验？');
  await expect(page.getByLabel('分支标题')).toHaveValue('我的手电筒实验');
  expect(calls).toEqual({children:0,messages:0,predictions:1});
});
