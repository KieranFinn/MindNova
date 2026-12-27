import { expect, test, type Locator, type Page } from '@playwright/test';
import { answers, artifact, composer, createRegion, send } from './helpers';

const button = (target: Page | Locator, label: string) => target.getByRole('button', { name: label, exact: true });
const saved = (page: Page) => page.locator('figure[data-figure-id]').first();

function gate() {
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  return { resume, wait };
}

test('完整回复与图示入库回执分别延迟，生成中进入全屏并改参，画布和动画保持连续', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '流式交接');
  const history = gate(), ack = gate();
  const puts: number[] = [];
  await page.route('**/api/v1/nodes/*/messages', async route => {
    if (route.request().method() === 'GET') await history.wait;
    await route.continue();
  });
  await page.route('**/api/v1/nodes/*/figures', async route => {
    if (route.request().method() === 'GET') await ack.wait;
    await route.continue();
  });
  page.on('request', req => {
    if (req.method() === 'PUT' && req.url().includes('/figures/')) puts.push(req.postDataJSON().state.params.velocity);
  });
  try {
    await composer(page).fill('看看三维太阳系和行星轨道');
    await button(page, '发送').click();
    const preview = page.locator('figure[data-preview]');
    await expect(preview.locator('.figure-body')).toHaveAttribute('data-ready', 'true');
    const canvas = await preview.locator('canvas[role=img]').elementHandle();
    await button(preview, '全屏查看').click();
    const dialog = page.getByRole('dialog');
    const speed = dialog.getByLabel('地球初速数值');
    await speed.fill('1.12');
    await speed.blur();
    await button(dialog, '播放').click();
    const progress = dialog.getByLabel('演示进度');
    await expect.poll(async () => Number(await progress.inputValue())).toBeGreaterThan(2);
    await page.screenshot({ path: artifact('交接-01-预览中已修改.png') });
    const first = Number(await progress.inputValue());
    history.resume();
    await expect(answers(page)).toHaveCount(1);
    await expect(dialog).toBeVisible();
    await expect(page.locator('.figure-unavailable')).toHaveCount(0);
    await expect(preview).toHaveCount(1);
    expect(puts).toEqual([]);
    await page.screenshot({ path: artifact('交接-02-等待回执.png') });
    ack.resume();
    await expect(saved(page)).toHaveCount(1);
    await expect(button(dialog, '暂停')).toBeVisible();
    expect(await canvas!.evaluate(el => el.isConnected)).toBe(true);
    await expect(speed).toHaveValue('1.12');
    await expect.poll(async () => Number(await progress.inputValue())).toBeGreaterThan(first);
    await page.screenshot({ path: artifact('交接-03-已保存继续播放.png') });
    await button(dialog, '暂停').click();
    const at = await progress.inputValue();
    await button(dialog, '问这张图').click();
    await expect(dialog).toHaveCount(0);
    await expect(composer(page)).toBeFocused();
    await expect(page.locator('.figure-attachment')).toContainText('仅本轮');
    await expect(saved(page).getByLabel('演示进度')).toHaveValue(at);
    await button(page, '取消附带图示').click();
    await expect.poll(() => puts.length).toBeGreaterThan(0);
    await expect(saved(page)).not.toContainText(/待保存|保存中/);
    expect(puts.every(v => v === 1.12)).toBeTruthy();
    await page.reload();
    await expect(saved(page).getByLabel('地球初速数值')).toHaveValue('1.12');
    await expect(saved(page).getByLabel('演示进度')).toHaveValue(at);
  } finally { history.resume(); ack.resume(); }
});

test('自动、优先、仅文字模式和单轮参数授权，解释不改图，取消后无附件', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '图示授权');
  const messages: { figures: string; figure?: object }[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/messages?stream=')) messages.push(req.postDataJSON());
  });
  const mode = page.getByLabel('回答中的交互图示');
  await expect(mode).toHaveValue('auto');
  await send(page, '把梯度下降的学习率翻译成英文');
  await expect(saved(page)).toHaveCount(0);
  await mode.selectOption('off');
  await send(page, '请演示梯度下降');
  await expect(saved(page)).toHaveCount(0);
  await page.reload();
  await expect(mode).toHaveValue('off');
  await mode.selectOption('prefer');
  await send(page, '请演示梯度下降与学习率');
  const chart = saved(page);
  await expect(chart).toHaveCount(1);
  await expect(chart.locator('.figure-body')).toHaveAttribute('data-ready', 'true');
  const eta = chart.getByLabel('学习率 η数值');
  await eta.fill('2');
  await eta.blur();
  await button(chart, '问这张图').click();
  await send(page, '为什么现在出现了震荡？');
  await expect(answers(page).last()).toContainText('震荡发散');
  await expect(eta).toHaveValue('2');
  await expect(chart).toHaveAttribute('data-version', '1');
  await expect(page.locator('.figure-attachment')).toHaveCount(0);
  await button(chart, '问这张图').click();
  await button(page, '取消附带图示').click();
  await mode.selectOption('auto');
  await send(page, '用一句话说明学习率');
  await expect(page.locator('figure[data-figure-id]')).toHaveCount(1);
  expect(messages.map(v => v.figures)).toEqual(['auto', 'off', 'prefer', 'prefer', 'auto']);
  expect(messages.map(v => !!v.figure)).toEqual([false, false, false, true, false]);
  expect(Object.keys(messages[3].figure!).sort()).toEqual(['id', 'revision']);
  await page.screenshot({ path: artifact('授权-仅解释与取消.png') });
});

test('服务器核验自定义程序后即可交互，图示入库时保留预览参数和同一张画布', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '自定义预览');
  const history = gate();
  await page.route('**/api/v1/nodes/*/messages', async route => {
    if (route.request().method() === 'GET') await history.wait;
    await route.continue();
  });
  try {
    await composer(page).fill('用自定义动画演示相位花环');
    await button(page, '发送').click();
    const preview = page.locator('figure[data-preview]');
    await expect(preview.locator('.figure-body[data-kind="custom"]')).toHaveAttribute('data-ready', 'true');
    await expect(preview.locator('.figure-body')).toHaveAttribute('data-renderer', 'Worker + Canvas 2D');
    const canvas = await preview.locator('canvas[role=img]').elementHandle();
    const peaks = preview.getByLabel('a数值', { exact: true });
    await peaks.fill('7');
    await peaks.blur();
    await page.screenshot({ path: artifact('隔离画布-预览中调参.png') });
    history.resume();
    await expect(saved(page).getByLabel('a数值', { exact: true })).toHaveValue('7');
    expect(await canvas!.evaluate(el => el.isConnected)).toBe(true);
    await expect(saved(page).locator('.figure-body')).toHaveAttribute('data-ready', 'true');
    await button(saved(page), '保存版本').click();
    await expect(saved(page)).toHaveAttribute('data-version', '2');
    await page.reload();
    await expect(saved(page).getByLabel('a数值', { exact: true })).toHaveValue('7');
    await page.screenshot({ path: artifact('隔离画布-重新打开.png') });
  } finally { history.resume(); }
});
