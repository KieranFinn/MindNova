import { expect, type Locator, type Page } from '@playwright/test';
import { draw, forward, illustrate, test, more } from './graphics';
import { answers, artifact, composer, createRegion, send } from './helpers';

const button = (target: Page | Locator, label: string) => target.getByRole('button', { name: label, exact: true });
const saved = (page: Page) => page.locator('figure[data-figure-id]').first();

function gate() {
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  return { resume, wait };
}

test.use({reducedMotion:'reduce'});

test.describe('三维播放与图解回执',()=>{
  test.use({example:'solar'});

  test('原文、右栏和全屏共享同一个场景，快速往返不会把画布移出文档', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    await createRegion(page,'三维视角');
    await draw(page,'比较不同初始速度时的轨道');
    const figure = saved(page);
    const pause = button(figure, '暂停');
    await expect(pause).toBeVisible();
    await expect(button(figure,'全屏查看')).toHaveCount(0);
    await expect(figure.locator('.figure-more')).toHaveAttribute('aria-expanded','false');
    await pause.click();
    await more(figure);
    const input = figure.getByLabel('地球初速数值');
    await input.fill('1.24');
    await input.blur();
    const axis = figure.getByLabel('演示进度');
    await axis.fill('12');
    const canvas = figure.locator('canvas[role=img]');
    const original = await canvas.elementHandle();
    const count = await canvas.evaluateHandle(el => {
      const state = { removals: 0 };
      const observer = new MutationObserver(records => {
        for (const record of records) for (const node of record.removedNodes) {
          if (node.contains(el)) state.removals++;
        }
      });
      observer.observe(document.body, { subtree: true, childList: true });
      return () => { observer.disconnect(); return state.removals; };
    });
    await button(figure,'移至右侧').click();
    await expect(button(page,'移回对话')).toHaveCount(1);
    await expect(page.locator('.interaction-sheet')).toBeInViewport();
    await button(page,'收起探索工具').click();
    const sheet=page.locator('.interaction-sheet');
    await expect(sheet).toBeHidden();
    await expect(sheet).toHaveCSS('pointer-events','none');
    await expect(sheet.locator('.figure-body')).toHaveAttribute('data-in-view','false');
    await button(page,'打开探索工具').click();
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.figure-body')).toHaveAttribute('data-in-view','true');
    await expect(axis).toHaveValue('12');
    await expect(input).toHaveValue('1.24');
    await button(figure,'全屏查看').click();
    const full = page.getByRole('dialog');
    await expect(button(full, '退出全屏')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(button(figure, '全屏查看')).toBeFocused();
    await button(figure,'移回对话').click();
    await expect(button(figure, '移至右侧')).toBeFocused();
    await figure.evaluate(el => {
      const expand = el.querySelector<HTMLButtonElement>('[data-expand]')!;
      expand.click();
    });
    await expect(full).toBeVisible();
    await button(full,'收起更多操作').click();
    await button(full,'退出全屏').evaluate((el: HTMLButtonElement) => el.click());
    await expect(full).toHaveCount(0);
    await expect(button(figure,'更多')).toBeFocused();
    await more(figure);
    await expect(axis).toHaveValue('12');
    await expect(input).toHaveValue('1.24');
    expect(await canvas.evaluate((el, first) => first === el, original)).toBe(true);
    expect(await count.evaluate(stop => stop())).toBe(0);
    await page.screenshot({ path: artifact('场景原位往返.png') });
  });

  test('核验成功才创建场景，随后列表迟到时不覆盖全屏、参数或进度',async({page})=>{
    await page.goto('/');
    await createRegion(page,'图解交接');
    await send(page,'看看三维太阳系和行星轨道');
    const ack=gate(), history=gate();
    let posted=false, reading=false;
    const puts:number[]=[];
    await page.route('**/nodes/*/illustrations',async route=>{
      const response=await forward(route);
      posted=true;
      await ack.wait;
      await route.fulfill({response});
    });
    await page.route('**/nodes/*/figures?regionId=*',async route=>{
      const response=await forward(route);
      reading=true;
      await history.wait;
      await route.fulfill({response});
    });
    page.on('request',req=>{
      if(req.method()==='PUT' && req.url().includes('/figures/')) puts.push(req.postDataJSON().state.params.velocity);
    });
    try {
      await button(answers(page).last(),'图解').click();
      await expect.poll(()=>posted).toBe(true);
      await expect(saved(page)).toHaveCount(0);
      await expect(button(page,'停止图解')).toBeEnabled();
      expect(puts).toEqual([]);
      ack.resume();
      const figure=saved(page);
      await expect(figure.locator('.figure-body')).toHaveAttribute('data-ready','true');
      await expect.poll(()=>reading).toBe(true);
      const canvas=await figure.locator('canvas[role=img]').elementHandle();
      await more(figure);
      await button(figure,'全屏查看').click();
      const dialog=page.getByRole('dialog');
      const speed=dialog.getByLabel('地球初速数值');
      await speed.fill('1.12'); await speed.blur();
      await button(dialog,'播放').click();
      const progress=dialog.getByLabel('演示进度');
      await expect.poll(async()=>Number(await progress.inputValue())).toBeGreaterThan(2);
      const position=Number(await progress.inputValue());
      await expect.poll(()=>puts.includes(1.12)).toBe(true);
      await page.screenshot({path:artifact('交接-01-核验后全屏调参.png')});
      history.resume();
      await expect(dialog).toBeVisible();
      await expect(progress).not.toHaveValue('0');
      await expect.poll(async()=>Number(await progress.inputValue())).toBeGreaterThan(position);
      expect(await canvas!.evaluate(el=>el.isConnected)).toBe(true);
      await expect(speed).toHaveValue('1.12');
      await button(dialog,'暂停').click();
      const at=await progress.inputValue();
      await button(dialog,'问这张图').click();
      await expect(dialog).toHaveCount(0);
      await expect(composer(page)).toBeFocused();
      await expect(page.locator('.figure-attachment')).toContainText('仅本轮');
      await expect(figure.getByLabel('演示进度')).toHaveValue(at);
      await button(page,'取消附带图示').click();
      await expect(figure).not.toContainText(/待保存|保存中/);
      expect(puts.length).toBeGreaterThan(0);
      expect(puts.every(v=>v===1.12)).toBe(true);
      await page.reload();
      await more(figure);
      await expect(figure.getByLabel('地球初速数值')).toHaveValue('1.12');
      await expect(figure.getByLabel('演示进度')).toHaveValue(at);
    } finally { history.resume();ack.resume(); }
  });
});

test('普通回答只在点图解后建图，附图追问限一轮，单纯解释或取消都不改图',async({page})=>{
  await page.goto('/');
  await createRegion(page,'图示授权');
  const messages:{figures:string;figure?:object}[]=[];
  let drawings=0;
  page.on('request',req=>{
    if(req.method()!=='POST')return;
    if(req.url().endsWith('/illustrations'))drawings++;
    if(req.url().includes('/messages?stream='))messages.push(req.postDataJSON());
  });
  await send(page,'把梯度下降的学习率翻译成英文');
  await send(page,'请演示梯度下降');
  await page.reload();
  await send(page,'请演示梯度下降与学习率');
  await expect(saved(page)).toHaveCount(0);
  expect(drawings).toBe(0);
  const first=await illustrate(page);
  const chart=saved(page);
  await more(chart);
  const eta=chart.getByLabel('学习率 η数值');
  await eta.fill('2');await eta.blur();
  await button(chart,'问这张图').click();
  await send(page,'为什么现在出现了震荡？');
  await expect(answers(page).last()).toContainText('为什么现在出现了震荡');
  await expect(eta).toHaveValue('2');
  await expect(chart).toHaveAttribute('data-version','1');
  await expect(page.locator('.figure-attachment')).toHaveCount(0);
  await button(chart,'问这张图').click();
  await button(page,'取消附带图示').click();
  await send(page,'用一句话说明学习率');
  await expect(page.locator('figure[data-figure-id]')).toHaveCount(1);
  expect(drawings).toBe(1);
  expect(messages.map(v=>v.figures)).toEqual(['off','off','off','auto','off']);
  expect(messages.map(v=>!!v.figure)).toEqual([false,false,false,true,false]);
  expect(messages[3].figure).toEqual({id:first.id,revision:2});
  await page.screenshot({path:artifact('授权-仅解释与取消.png')});
});

test.describe('参数曲线',()=>{
  test.use({example:'custom'});
  test('模型生成的声明式花环在全屏切换中复用画布，改参后自动保存并重新打开', async({page})=>{
    await page.goto('/');
    await createRegion(page,'相位花环');
    const row=await draw(page,'用通用场景演示相位花环');
    const figure=saved(page),body=figure.locator('.figure-body');
    await expect(body).toHaveAttribute('data-kind','scene');
    await expect(body).toHaveAttribute('data-renderer',/^(WebGL2|Canvas 3D)$/);
    const canvas=await body.locator('canvas[role=img]').elementHandle();
    await more(figure);
    const peaks=figure.getByLabel('a数值',{exact:true});
    await peaks.fill('7');await peaks.blur();
    await button(figure,'全屏查看').click();
    await expect(page.getByRole('dialog').getByLabel('a数值',{exact:true})).toHaveValue('7');
    await page.keyboard.press('Escape');
    await expect(figure).toHaveAttribute('data-revision','2');
    expect(await canvas!.evaluate(el=>el.isConnected)).toBe(true);
    await page.screenshot({path:artifact('隔离画布-已调参.png')});
    await expect(figure).not.toContainText(/待保存|保存中/);
    await expect(figure).toHaveAttribute('data-version','1');
    await page.reload();
    await expect(figure).toHaveAttribute('data-figure-id',row.id);
    await more(figure);
    await expect(peaks).toHaveValue('7');
    await page.screenshot({path:artifact('隔离画布-重新打开.png')});
  });
});

test.describe('同一规律上的预测与实测',()=>{
  test.use({example:'probes'});
  test('预测在对话、右栏和全屏间连续，实测单独记入个人知识',async({page})=>{
    await page.goto('/');
    await createRegion(page,'对照实验');
    await send(page,'两个摆的质量和长度怎样影响周期？');
    const reply=page.waitForResponse(r=>r.url().endsWith('/illustrations')&&r.request().method()==='POST');
    await button(answers(page).last(),'图解').click();
    expect((await reply).status()).toBe(200);
    const figure=saved(page), choices=figure.locator('.probe-choices button');
    // 第一次只画图。预测题要展开「更多」后主动点，图和进度不变。
    await expect(choices).toHaveCount(0);
    await more(figure);
    await figure.getByRole('button',{name:/^出预测题/}).click();
    await expect(choices).toHaveCount(3);
    await expect(figure.locator('.lesson-notes')).toBeHidden();
    const drag=async()=>{
      const layer=figure.locator('.probe-layer');
      await layer.scrollIntoViewIfNeeded();
      const b=(await layer.boundingBox())!;
      await page.mouse.move(b.x+b.width*.38,b.y+b.height*.52);
      await page.mouse.down();
      await page.mouse.move(b.x+b.width*.58,b.y+b.height*.52,{steps:5});
      await page.mouse.up();
    };
    await drag();
    await expect(figure.locator('.figure-body')).toHaveAttribute('data-playing','false');
    await choices.nth(2).click();
    await button(figure,'移至右侧').click();
    await expect(choices.nth(2)).toHaveAttribute('aria-pressed','true');
    await button(figure,'全屏查看').click();
    await page.keyboard.press('Escape');
    await expect(choices.nth(2)).toHaveAttribute('aria-pressed','true');
    const record=page.waitForResponse(r=>r.url().endsWith('/predictions')&&r.request().method()==='POST');
    await drag();
    await expect(figure.locator('.probe-readings')).toContainText('计时中');
    const response=await record;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({matched:false,observed:{relation:'eq'}});
    await expect(figure.locator('.probe-status')).toContainText('已记入个人实验记录');
    await expect(figure.locator('.probe-reflect')).toContainText('惯性');
    await button(figure,'下一题').click();
    await expect(figure.locator('.probe-header')).toContainText('乙的摆长减半');
    await expect(figure.locator('.probe-readings')).toHaveCount(0);
    await page.reload();
    await expect(figure.locator('.probe-header')).toContainText('乙的摆长减半');
  });
});
