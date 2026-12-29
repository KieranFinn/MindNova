import { test, draw, illustrate, more } from './graphics';
import { expect, type Page } from '@playwright/test';
import { answers, artifact, branchLast, composer, createRegion, currentTitle, selectTreeNode, send } from './helpers';

test.use({ reducedMotion:'reduce' });
const figure = (page: Page) => page.locator('figure[data-figure-id]').first();
const eta = (page: Page) => figure(page).getByLabel('学习率 η数值');
const start = '请演示梯度下降与学习率变化';
async function navigateBack(page: Page) {
  await selectTreeNode(page, '图示换页');
  await expect(figure(page).locator('.figure-body').first()).toHaveAttribute('data-ready', 'true');
}

test('断网后保留当前窗口未写入的参数，切到分支再回来可原值重试', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '图示换页');
  await draw(page, start);
  await branchLast(page, '另一个节点');
  await navigateBack(page);
  let fail = true;
  await page.route('**/api/v1/nodes/*/figures/*', route =>
    route.request().method() === 'PUT' && fail ? route.abort() : route.fallback());
  await more(figure(page));
  await eta(page).fill('0.68');
  await eta(page).blur();
  await expect(figure(page).getByRole('button', { name: '重试保存' })).toBeVisible();
  await selectTreeNode(page, '另一个节点');
  await expect(figure(page)).toHaveCount(0);
  await send(page, '写一段介绍');
  await navigateBack(page);
  await more(figure(page));
  await expect(eta(page)).toHaveValue('0.68', { timeout: 2500 });
  await expect(figure(page).getByRole('button', { name: '重试保存' })).toBeVisible();
  await page.screenshot({ path: artifact('离线草稿-原节点可重试.png') });
  fail = false;
  await figure(page).getByRole('button', { name: '重试保存' }).click();
  await expect(figure(page)).toHaveAttribute('data-revision', '2');
  await page.reload();
  await more(figure(page));
  await expect(eta(page)).toHaveValue('0.68');
});

test('附图保存未返回时切换节点，直接发送普通问题且不携带旧附件', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '图示换页');
  await draw(page, start);
  await branchLast(page, '正常输入');
  await navigateBack(page);
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  let waiting = false;
  await page.route('**/api/v1/nodes/*/figures/*', async route => {
    if (route.request().method() === 'PUT') { waiting = true; await wait; }
    await route.fallback();
  });
  const sent: { figure?: unknown; content: string }[] = [];
  page.on('request', req => { if (req.method() === 'POST' && req.url().includes('messages?stream=')) sent.push(req.postDataJSON()); });
  try {
    await more(figure(page));
    await eta(page).fill('0.74');
    await eta(page).blur();
    await figure(page).getByRole('button', { name: '问这张图' }).click();
    await composer(page).fill('解释当前图示');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect.poll(() => waiting).toBe(true);
    await selectTreeNode(page, '正常输入');
    await expect(page.locator('.figure-attachment')).toHaveCount(0);
    await send(page, '不携带图示的问题');
    await page.screenshot({ path: artifact('跨节点-允许普通输入.png') });
  } finally { resume(); }
  await navigateBack(page);
  await more(figure(page));
  await expect(eta(page)).toHaveValue('0.74');
  await expect(composer(page)).toHaveValue('解释当前图示');
  expect(sent.map(row => [row.content, row.figure])).toEqual([['不携带图示的问题', undefined]]);
});

test('仅参数区可见时还能调节，画布离开视区不再推进时间', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 660 });
  await page.goto('/');
  await createRegion(page, '可见控件');
  await draw(page, start);
  await send(page, '再来一张太阳系交互图');
  const body = figure(page).locator('.figure-body').first();
  await more(figure(page));
  const input = eta(page);
  await input.scrollIntoViewIfNeeded();
  await expect(input).toBeEnabled();
  await figure(page).getByRole('button', { name: '播放', exact:true }).click();
  await input.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await expect(body).toHaveAttribute('data-in-view', 'false');
  await expect(input).toBeInViewport();
  await page.waitForTimeout(500);
  const timeline = body.getByLabel('演示进度');
  const pos = await timeline.inputValue();
  await page.waitForTimeout(650);
  expect(await timeline.inputValue()).toEqual(pos);
  await expect(input).toBeEnabled({ timeout: 1700 });
  await input.fill('0.43');
  await input.blur();
  await expect(input).toHaveValue('0.43');
  await page.screenshot({ path: artifact('仅显示参数区-离屏暂停.png') });
});

test('灵感胶囊首问默认纯文字，明确点图解后也不向下一条胶囊传递附件', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '新胶囊图示');
  await draw(page, start);
  const requests: { figures: string; figure?: unknown }[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('messages?stream=')) requests.push(req.postDataJSON());
  });
  const note = page.getByRole('textbox', { name: '新的灵感' });
  await more(figure(page));
  await figure(page).getByRole('button', { name: '问这张图' }).click();
  await note.fill('学习率与梯度下降');
  await note.press('Enter');
  await expect(currentTitle(page)).toHaveText('学习率与梯度下降');
  await expect(answers(page)).toHaveCount(1);
  await expect(figure(page)).toHaveCount(0);
  await illustrate(page);
  await expect(figure(page).locator('.figure-body')).toHaveAttribute('data-kind','scene');
  await more(figure(page));
  await figure(page).getByRole('button',{name:'问这张图'}).click();
  await note.fill('梯度下降只读');
  await note.press('Enter');
  await expect(currentTitle(page)).toHaveText('梯度下降只读');
  await expect(answers(page)).toHaveCount(1);
  await expect(figure(page)).toHaveCount(0);
  expect(requests.map(r => [r.figures, !!r.figure])).toEqual([['off', false], ['off', false]]);
  await page.screenshot({ path: artifact('胶囊首问-沿用仅文字.png') });
});
