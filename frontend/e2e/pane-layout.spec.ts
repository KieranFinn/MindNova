import { expect, type Locator, type Page } from '@playwright/test';
import { artifact, composer, createRegion, currentTitle, expandRegions, send } from './helpers';
import { test } from './report-session';

const box = async (item: Locator) => (await item.boundingBox())!;
const button = (page:Page, name:string) => page.getByRole('button', { name, exact:true });
const grip = (page:Page, name:string) => page.getByRole('separator', { name, exact:true });
const size = (item:Locator, key:'height'|'width') => box(item).then(rect => Math.round(rect[key]));
const high = (item:Locator) => size(item,'height');
const wide = (item:Locator) => size(item,'width');
async function slide(el:Locator, dx:number, dy:number, cancel=false) {
  const {x, y, width, height} = await box(el);
  const page = el.page();
  const px = x + width / 2, py = y + height / 2;
  await page.mouse.move(px, py);
  await page.mouse.down();
  await page.mouse.move(px + dx, py + dy, { steps: 6 });
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.app-shell')).not.toHaveAttribute('data-sizing');
}

test.beforeEach(async ({page, reports}) => {
  void reports;
  await page.setViewportSize({ width:1280, height:820 });
  await page.emulateMedia({ reducedMotion:'reduce', colorScheme:'dark' });
  // 比较前后像素高度时保持画布可用高度一致，避免首访提示在重载后消失。
  await page.addInitScript(() => localStorage.setItem('mindnova_hints', '{"mode":"always"}'));
  await page.goto('/');
  await createRegion(page, '庭院里的光照');
});

test('三栏拖宽、单独开合与重开保留比例和对话草稿，窄窗不覆盖原比例', async ({page}) => {
  const left = page.locator('.left-sidebar'), right = page.locator('.right-sidebar');
  const a = grip(page, '调整左栏与对话的宽度'), b = grip(page, '调整对话与右栏的宽度');
  const initial = await wide(left), rightWidth = await wide(right);
  const draft = '一排窗前的绿植，哪几盆需要补光？';
  await composer(page).fill(draft);
  const calls:string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && !request.url().includes('context/estimate')) calls.push(request.url());
  });
  await slide(a, 60, 0);
  await slide(b, -80, 0);
  expect(await wide(left)).toBe(initial + 60);
  expect(await wide(right)).toBe(rightWidth + 80);
  await slide(a, -35, 0, true);
  await slide(b, 40, 0, true);
  expect(await wide(left)).toBe(initial + 60);
  expect(await wide(right)).toBe(rightWidth + 80);
  await button(page,'收起左侧栏').click();
  await expect(left).toBeHidden();
  await expect(a).toBeHidden();
  await button(page,'收起右侧栏').click();
  await expect(right).toBeHidden();
  expect(await wide(page.locator('.conversation-panel'))).toBe(1280);
  await button(page,'展开左侧栏').click();
  await button(page,'展开右侧栏').click();
  expect(await wide(left)).toBe(initial + 60);
  expect(await wide(right)).toBe(rightWidth + 80);
  await expect(composer(page)).toHaveValue(draft);
  expect(calls).toEqual([]);
  await page.reload();
  await expect(currentTitle(page)).toHaveText('庭院里的光照');
  await expect(composer(page)).toHaveValue(draft);
  for (const width of [1040, 820, 610, 1440, 1280]) {
    await page.setViewportSize({width, height:780});
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect.poll(() => wide(page.locator('.conversation-panel'))).toBeGreaterThanOrEqual(400);
    if (width < 1000) await expect(b).toBeHidden();
    if (width < 700) await expect(a).toBeHidden();
    if (width >= 1280) {
      await expect.poll(() => wide(left)).toBe(Math.round((initial + 60) * width / 1280));
      await expect.poll(() => wide(right)).toBe(Math.round((rightWidth + 80) * width / 1280));
    }
  }
  await a.press('Shift+ArrowRight');
  expect(await wide(left)).toBe(initial + 124);
  await b.press('End');
  expect(await wide(page.locator('.conversation-panel'))).toBe(400);
  // 中央短条负责开合，在短条之外双击分隔线仍可复位。
  await a.dblclick({position:{x:6,y:90}});
  await b.press('Enter');
  expect(await wide(left)).toBe(initial);
  expect(await wide(right)).toBe(rightWidth);
});

test('区域和胶囊分配高度，拖动不收起清单，保留草稿并在重开后恢复尺寸', async ({page}) => {
  for (const name of ['石榴树','阳台上的蔬菜','向日葵','室内湿度','向阳的房间','气象站']) await createRegion(page,name);
  await page.evaluate(async () => {
    for (let i=1; i<=8; i++) {
      const res = await fetch('/api/v1/capsules',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({title:'第' + i + '天的观察'})});
      if (!res.ok) throw Error('建立样本失败');
    }
  });
  await page.reload();
  const region = page.locator('.region-section'), capsule = page.locator('.capsule-section');
  const upper = grip(page,'调整研究区域高度'), lower = grip(page,'调整灵感胶囊高度');
  const input = page.getByRole('textbox',{name:'新的灵感'});
  await expect(page.locator('.capsule-row')).toHaveCount(8);
  await slide(lower,0,160);
  await expect(page.locator('.capsule-list')).toBeVisible();
  await input.fill('保留这句，稍后再问');
  await slide(lower,0,35,true);
  await expect(input).toHaveValue('保留这句，稍后再问');
  await expandRegions(page);
  await expect(page.locator('.region-row')).toHaveCount(7);
  const first = await high(region), second = await high(capsule);
  await slide(upper,0,40);
  await expect(page.locator('.region-row')).toHaveCount(7);
  await expect.poll(() => high(region)).toBe(first+40);
  expect(await high(capsule)).toBe(second);
  await slide(lower,0,-36);
  await expect.poll(() => high(capsule)).toBe(second-36);
  expect(await high(region)).toBe(first+40);
  await expect(input).toHaveValue('保留这句，稍后再问');
  await page.screenshot({path:artifact('工作区高度.png')});
  await input.fill('');
  await expandRegions(page);
  await page.reload();
  await expect.poll(() => high(region)).toBe(first+40);
  await expect.poll(() => high(capsule)).toBe(second-36);
  await button(page,'收起灵感胶囊').click();
  await expect.poll(() => high(capsule)).toBeLessThan(second-36);
  await button(page,'展开灵感胶囊').click();
  await expect.poll(() => high(capsule)).toBe(second-36);
  await expandRegions(page);
  await upper.dblclick();
  await lower.press('Enter');
  await expect.poll(() => high(region)).toBe(first);
  await expect(page.locator('.settings-button')).toBeInViewport();
});

test('两处自由区的高度各自独立，全屏退回保留原高，键盘可复位',async({page})=>{
  const left = page.locator('.tree-shelf'), right = page.locator('.free-shelf');
  const a = grip(page,'调整左栏自由区高度'), b = grip(page,'调整图谱自由区高度');
  const first = await high(left), second = await high(right);
  await slide(a,0,-52);
  await slide(b,0,-46);
  await expect.poll(() => high(left)).toBe(first+52);
  await expect.poll(() => high(right)).toBe(second+46);
  await button(page,'全屏').click();
  await expect(page.locator('.graph-full')).toBeVisible();
  await b.press('Home');
  await expect.poll(() => high(right)).toBe(46);
  await slide(b,0,-68,true);
  await expect(page.locator('.graph-full')).toBeVisible();
  await button(page,'退出全屏').click();
  await expect.poll(() => high(right)).toBe(second+46);
  await page.reload();
  await expect.poll(() => high(left)).toBe(first+52);
  await expect.poll(() => high(right)).toBe(second+46);
  await b.dblclick();
  await a.press('Enter');
  await expect.poll(() => high(right)).toBe(second);
  await expect.poll(() => high(left)).toBe(first);
});

test('调宽或开合时保持长回答的阅读段落，回到末尾仍可跟读', async ({ page }) => {
  const text = Array.from({length:24}, (_, i) =>
    '第' + (i + 1) + '天，在同一位置记录从日出到正午的影子长度，画出方向随时间的变化，' +
    '并标出当天温度和云量。哪些日子适合用来互相对照？').join('\n\n');
  await send(page, text);
  const scroll = page.getByTestId('message-list');
  const paragraph = page.locator('.message.assistant p').filter({hasText:'第15天，'}).first();
  const offset = async () => (await box(paragraph)).y - (await box(scroll)).y;
  const third = (await high(scroll)) / 3;
  await scroll.evaluate((el, delta) => { el.scrollTop += delta; }, await offset() - third + 8);
  await expect.poll(offset).toBeCloseTo(third - 8, 0);
  const before = await offset();
  const edge = grip(page, '调整对话与右栏的宽度');
  await slide(edge, -252, 0);
  await expect.poll(async () => Math.abs(await offset() - before)).toBeLessThan(32);
  await button(page, '收起右侧栏').click();
  await expect.poll(async () => Math.abs(await offset() - before)).toBeLessThan(32);
  await button(page, '展开右侧栏').click();
  await expect.poll(async () => Math.abs(await offset() - before)).toBeLessThan(32);
  await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await slide(edge, 140, 0);
  await expect.poll(() => scroll.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
});

test('极限尺寸仍能新建区域和访问设置，失焦撤销调宽', async ({page}) => {
  const side = page.locator('.left-sidebar');
  const width = grip(page,'调整左栏与对话的宽度');
  const previous = await wide(side);
  const handle = button(page,'收起左侧栏');
  const start = await box(handle);
  await page.mouse.move(start.x + 8,start.y + 12);
  await page.mouse.down();
  await page.mouse.move(start.x + 118,start.y + 12,{steps:5});
  await expect.poll(() => wide(side)).toBe(previous + 110);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  await expect.poll(() => wide(side)).toBe(previous);
  await expect(side).toBeVisible();
  await grip(page,'调整研究区域高度').press('End');
  await grip(page,'调整灵感胶囊高度').press('End');
  await width.press('Home');
  await page.setViewportSize({width:1000,height:480});
  await page.locator('.region-section .section-heading .small-button').click();
  const name = page.getByRole('textbox',{name:'区域名称'});
  await name.fill('一次尚未创建的区域，准备等明天再提问');
  await expect(button(page,'创建区域')).toBeInViewport({ratio:.98});
  await expect.poll(() => side.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
  const bottom = page.locator('.settings-button');
  await bottom.scrollIntoViewIfNeeded();
  await expect(bottom).toBeInViewport({ratio:.98});
  await expect(side.locator('.chat-picker-toggle')).toBeInViewport({ratio:.98});
  await page.setViewportSize({width:1380,height:920});
  await expect(name).toHaveValue('一次尚未创建的区域，准备等明天再提问');
  await expect(bottom).toBeInViewport({ratio:.98});
  await expect(side.locator('.chat-picker-toggle')).toBeInViewport({ratio:.98});
  await expect(page.locator('.tree-shelf')).toBeInViewport({ratio:.98});
});

test('两侧只在悬停时显示一根短条，拖动保持显示，折叠后可从边缘展开',async({page})=>{
  const handle=page.locator('.boundary-left .edge-toggle');
  const other=page.locator('.boundary-right .edge-toggle');
  const left=page.locator('.left-sidebar');
  const width=await wide(left);
  const opacity=(el:Locator)=>el.evaluate(e=>Number(getComputedStyle(e,'::after').opacity));
  await page.mouse.move(640,320);
  await expect.poll(()=>opacity(handle)).toBe(0);
  await expect.poll(()=>opacity(other)).toBe(0);
  await expect(page.locator('.pane-boundary svg')).toHaveCount(0);
  await expect(handle).toHaveCSS('border-top-width','0px');
  await expect(handle).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  await page.mouse.move(width,200);
  await expect.poll(()=>opacity(handle)).toBeGreaterThan(0);
  expect(await opacity(other)).toBe(0);
  const center=await box(handle);
  const x=center.x+center.width/2, y=center.y+center.height/2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+52,y+85,{steps:4});
  await expect.poll(()=>opacity(handle)).toBeGreaterThan(0);
  await page.mouse.up();
  await expect.poll(()=>wide(left)).toBe(width+52);
  await handle.click();
  await expect(left).toBeHidden();
  await expect.poll(()=>opacity(handle)).toBe(0);
  await page.mouse.move(2,y);
  await expect.poll(()=>opacity(handle)).toBeGreaterThan(0);
  await handle.click();
  await expect.poll(()=>wide(left)).toBe(width+52);
  await other.hover();
  await expect.poll(()=>opacity(other)).toBeGreaterThan(0);
  await expect.poll(()=>opacity(handle)).toBe(0);
  await page.mouse.move(640,320);
  await expect.poll(()=>opacity(other)).toBe(0);
});
