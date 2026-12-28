import { test, draw, forward } from './graphics';
import { motion } from '../tests/graphics';
import { expect, type Locator, type Page } from '@playwright/test';
import { answers, artifact, composer, createRegion, send } from './helpers';

test.use({ reducedMotion:'reduce' });
const button = (target: Page | Locator, name: string) => target.getByRole('button', { name, exact: true });
const chart = (page: Page) => page.locator('figure[data-figure-id]');
const plot = '请演示梯度下降与学习率变化';
const input = (figure: Locator) => figure.getByLabel('学习率 η数值');

test('手动保存已入库但两次回执均断线，点重试沿用同一编号且只生成一个版本', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '保存回执丢失');
  await draw(page, plot);
  const figure = chart(page);
  const requests: { requestId: string; action: string }[] = [];
  await page.route('**/api/v1/nodes/*/figures/*', async route => {
    const request = route.request();
    if (request.method() !== 'PUT') return route.fallback();
    requests.push(request.postDataJSON());
    if (requests.length > 2) return route.fallback();
    expect((await forward(route)).ok()).toBe(true);
    await route.abort();
  });
  await button(figure, '保存版本').click();
  await expect(button(figure, '重试保存')).toBeVisible();
  expect(requests).toHaveLength(2);
  await page.screenshot({ path: artifact('重试-01-回执丢失.png') });
  await button(figure, '重试保存').click();
  await expect(figure).toHaveAttribute('data-version', '2', { timeout: 4000 });
  expect(requests[0]).toMatchObject({ action: 'save', requestId: expect.any(String) });
  expect(requests).toEqual([requests[0], requests[0], requests[0]]);
  await expect(figure.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await expect(chart(page)).toHaveAttribute('data-version', '2');
  await button(chart(page), '版本对比').click();
  await expect(chart(page).getByLabel('选择历史版本').locator('option')).toHaveCount(2);
  await page.screenshot({ path: artifact('重试-02-未重复入库.png') });
});

test('恢复期间锁定同一图示的旧回答和追问副本，另一张图仍可调节', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '恢复与同图并发');
  await draw(page, plot);
  const first = chart(page).first();
  const initial = await input(first).inputValue();
  await button(first, '问这张图').click();
  await send(page, '把学习率调大十倍');
  await expect(chart(page)).toHaveCount(2);
  await draw(page, plot);
  await expect(chart(page)).toHaveCount(3);
  const second = chart(page).nth(1), other = chart(page).nth(2);
  const id = await first.getAttribute('data-figure-id');
  expect(await second.getAttribute('data-figure-id')).toBe(id);
  expect(await other.getAttribute('data-figure-id')).not.toBe(id);
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  let calls = 0;
  await page.route('**/api/v1/nodes/*/figures/' + id, async route => {
    if (route.request().method() === 'PUT' && route.request().postDataJSON().action === 'restore') {
      calls++;
      await wait;
    }
    await route.fallback();
  });
  await button(second, '版本对比').click();
  await second.getByLabel('选择历史版本').selectOption('1');
  try {
    await button(second, '恢复这个版本').click();
    await expect.poll(() => calls).toBe(1);
    for (const copy of [first, second]) {
      await copy.locator('.figure-stage').first().scrollIntoViewIfNeeded();
      await expect(copy.locator('.figure-body').first()).toHaveAttribute('data-ready', 'true');
      await expect(button(copy, '放大')).toBeDisabled({ timeout: 2000 });
      await expect(input(copy)).toBeDisabled();
      await expect(button(copy, '导出交互图')).toBeDisabled();
    }
    await expect(second.getByLabel('选择历史版本')).toBeDisabled();
    await page.screenshot({ path: artifact('重试-03-恢复中.png') });
    await other.locator('.figure-stage').scrollIntoViewIfNeeded();
    await input(other).fill('0.8');
    await input(other).blur();
    await expect(other).toHaveAttribute('data-revision', '2');
    await input(other).focus();
  } finally { resume(); }
  await expect(second).toHaveAttribute('data-version', '3');
  await expect(second.locator('.figure-history')).toHaveCount(0);
  await expect(input(other)).toBeFocused({ timeout: 2000 });
  for (const copy of [first, second]) {
    await copy.locator('.figure-stage').first().scrollIntoViewIfNeeded();
    await expect(input(copy)).toBeEnabled();
    await expect(input(copy)).toHaveValue(initial);
    await expect(copy).toHaveAttribute('data-version', '3');
  }
  await expect(input(other)).toHaveValue('0.8');
  await page.reload();
  await expect(input(second)).toHaveValue(initial);
  await expect(input(other)).toHaveValue('0.8');
  await page.screenshot({ path: artifact('重试-04-保留其他图改动.png') });
});

test('胶囊附带图示和知识卡，中断并刷新后再次授权时仍指向原图和原修订', async ({ page }) => {
  await page.goto('/');
  const source = '资料与图示重试';
  await createRegion(page, source);
  await send(page, '梯度 这张卡有步长');
  await button(answers(page).last(), '知识卡').click();
  await button(page, '从所选回答提取 / 刷新').click();
  await expect(page.locator('.knowledge-card')).toHaveCount(1);
  const selected = page.locator('.region-row.active').filter({hasText:source});
  const id = (await selected.getAttribute('data-testid'))!.replace('region-', '');
  const fresh = page.getByRole('textbox', { name: '新的灵感' });
  const name = '继续研究步长变化';
  await fresh.fill(name);
  await fresh.press('Enter');
  await expect(answers(page)).toHaveCount(1);
  await draw(page, plot);
  await expect(chart(page)).toHaveCount(1);
  const figureId = await chart(page).getAttribute('data-figure-id');
  const choose = async (retry = false) => {
    const panel = page.getByRole('dialog', { name: retry ? '重新确认本次参考' : '参考研究区域' });
    await panel.getByRole('combobox').selectOption(id);
    await expect(panel).toContainText('这张卡有步长');
    const card = panel.getByRole('checkbox');
    await expect(card).not.toBeChecked();
    await card.check();
    if (retry) await page.screenshot({ path: artifact('重试-05-重新授权.png') });
    await button(panel, retry ? '确认并重新生成' : '仅用于这一问').click();
  };
  type Context = { referenceDraftId: string; selectedIds: string[]; figure?: { id: string; revision: number } };
  const sent: (Context & { request_id: string })[] = [];
  const estimates: (Context & { requestId?: string })[] = [];
  page.on('request', req => {
    if (req.method() !== 'POST') return;
    if (req.url().includes('/messages?stream=')) sent.push(req.postDataJSON());
    if (req.url().endsWith('/context/estimate')) estimates.push(req.postDataJSON());
  });
  await button(chart(page), '问这张图').click();
  await composer(page).fill('[模拟中断] 梯度步长');
  await button(page, '参考研究区域').click();
  await choose();
  await button(page, '发送').click();
  const interrupted = page.getByRole('alert').filter({ hasText: '模拟回答中途断开' });
  await expect(interrupted).toBeVisible();
  expect(sent[0].figure).toEqual({ id: figureId, revision: 1 });
  await page.reload();
  await page.locator('.capsule-row:not(.leaving)').filter({ hasText: name }).locator('.capsule').first().click();
  await button(page, '重新生成').click();
  await choose(true);
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[0].request_id).toEqual(expect.any(String));
  expect(sent[1].request_id).toBe(sent[0].request_id);
  expect(sent[1].figure).toEqual(sent[0].figure);
  expect(sent[0].selectedIds).toHaveLength(1);
  expect(sent[1].selectedIds).toEqual(sent[0].selectedIds);
  for (const request of sent) {
    expect(request.referenceDraftId).toEqual(expect.any(String));
    expect(estimates).toContainEqual(expect.objectContaining({
      referenceDraftId: request.referenceDraftId, selectedIds: request.selectedIds, figure: sent[0].figure,
    }));
  }
  expect(estimates).toContainEqual(expect.objectContaining({ requestId: sent[0].request_id, figure: sent[0].figure }));
  await expect(interrupted).toBeVisible();
  await expect(page.locator('.message.user')).toHaveCount(3);
  await page.screenshot({ path: artifact('重试-06-原提问再次生成.png') });
});

test('恢复已入库但回执中断，保留版本选择并重试，恢复成功后历史不重复', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '恢复回执丢失');
  await draw(page, plot);
  const figure = chart(page);
  const field = input(figure);
  const initial = await field.inputValue();
  await field.fill('0.75');
  await field.blur();
  await expect(figure).toHaveAttribute('data-revision', '2');
  await button(figure, '保存版本').click();
  await expect(figure).toHaveAttribute('data-version', '2');
  const sent: { requestId: string; action: string; version: number }[] = [];
  await page.route('**/api/v1/nodes/*/figures/*', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    sent.push(route.request().postDataJSON());
    if (sent.length > 2) return route.fallback();
    expect((await forward(route)).ok()).toBe(true);
    await route.abort();
  });
  await button(figure, '版本对比').click();
  await figure.getByLabel('选择历史版本').selectOption('1');
  await button(figure, '恢复这个版本').click();
  await expect(button(figure, '重试恢复版本 1')).toBeVisible();
  await expect(figure.getByRole('alert')).toHaveCount(1);
  await expect(button(figure, '重新读取')).toHaveCount(0);
  await expect(field).toHaveValue('0.75');
  await page.screenshot({ path: artifact('重试-07-保留恢复目标.png') });
  await button(figure, '重试恢复版本 1').click();
  await expect(figure).toHaveAttribute('data-version', '3');
  await expect(figure.locator('.figure-history')).toHaveCount(0);
  expect(sent[0]).toMatchObject({ requestId: expect.any(String), action: 'restore', version: 1 });
  expect(sent).toEqual([sent[0], sent[0], sent[0]]);
  await page.reload();
  await expect(field).toHaveValue(initial);
  await expect(figure).toHaveAttribute('data-version', '3');
  await button(figure, '版本对比').click();
  await expect(figure.getByLabel('选择历史版本').locator('option')).toHaveCount(3);
  await page.screenshot({ path: artifact('重试-08-恢复未重复入库.png') });
});

test.describe('流式图解权限', () => {
  test.use({ example:'network' });

  test('仅文字与指定图示追问时，即使流中临时出现新图也不预览或加载三维模块', async ({ page }) => {
    // 有意点击图解时会预热。重开同一窗口里的已存二维图，核对两次聊天期间没有加载三维模块。
    await page.goto('/');
    await createRegion(page, '核对流中配图权限');
    await draw(page, '给我一张知识关系网络');
    const loading: string[] = [];
    page.on('request', req => {
      if (req.url().includes('/interactive/scene/index.')) loading.push(req.url());
    });
    await page.reload();
    const original = chart(page);
    await expect(original).toHaveAttribute('data-version', '1');
    await expect(original.locator('.figure-body')).toHaveAttribute('data-kind', 'network');
    await expect(original.locator('.figure-body')).toHaveAttribute('data-ready', 'true');
    expect(loading).toEqual([]);
    for (const mode of ['off', 'focus']) {
      let resume!: () => void;
      const wait = new Promise<void>(resolve => { resume = resolve; });
      if (mode === 'focus') await button(original, '问这张图').click();
      await page.route('**/api/v1/nodes/*/messages', async route => {
        await wait;
        await route.fallback();
      }, { times: 1 });
      await page.route('**/messages?stream=v2', async route => {
        const originalReply = await forward(route);
        expect(originalReply.ok()).toBe(true);
        const text = '流中临时插入的片段\n\n```mindnova\n' + JSON.stringify(motion) + '\n```\n\n尾段';
        await route.fulfill({ contentType: 'text/event-stream',
          body: 'event: delta\ndata: ' + JSON.stringify({ text,readyFigures:[0] }) + '\n\nevent: done\ndata: {}\n\n' });
      }, { times: 1 });
      try {
        await composer(page).fill('用一句话解释当前现象');
        await button(page, '发送').click();
        await expect(page.locator('.streaming')).toContainText('尾段');
        await page.screenshot({ path: artifact('重试-权限-' + mode + '.png') });
        await expect(page.locator('figure[data-preview],.figure-body[data-kind="scene"]')).toHaveCount(0);
        await expect(chart(page)).toHaveCount(1);
        expect(loading).toEqual([]);
      } finally { resume(); }
      await expect(page.locator('.streaming')).toHaveCount(0);
      await expect(original).toHaveAttribute('data-version', '1');
    }
  });
});

test.describe('窄屏触控', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });

  test('引擎忙时可以暂不恢复，保留当前值并继续编辑', async ({ page }) => {
    await page.goto('/');
    await createRegion(page, '暂不恢复');
    await draw(page, plot);
    const figure = chart(page);
    const field = input(figure);
    await figure.locator('.figure-stage').scrollIntoViewIfNeeded();
    await field.fill('0.65');
    await field.blur();
    await expect(figure).toHaveAttribute('data-revision', '2');
    await button(figure, '保存版本').tap();
    await expect(figure).toHaveAttribute('data-version', '2');
    const actions: string[] = [];
    await page.route('**/api/v1/nodes/*/figures/*', async route => {
      if (route.request().method() !== 'PUT') return route.fallback();
      const { action } = route.request().postDataJSON();
      actions.push(action);
      if (action !== 'restore') return route.fallback();
      await route.fulfill({ status: 409, json: { detail: { code: 'figure_busy', message: '图示正忙，请稍后重试' } } });
    });
    await button(figure, '版本对比').tap();
    await button(figure, '恢复这个版本').tap();
    await expect(button(figure, '重试恢复版本 1')).toBeVisible();
    const leave = button(figure, '暂不恢复');
    await leave.scrollIntoViewIfNeeded();
    await expect(leave).toBeInViewport();
    expect(await figure.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: artifact('重试-窄屏-暂不恢复.png') });
    await leave.tap();
    await expect(figure.getByRole('alert')).toHaveCount(0);
    await button(figure, '收起').tap();
    await figure.locator('.figure-stage').scrollIntoViewIfNeeded();
    await expect(field).toHaveValue('0.65');
    await field.fill('0.82');
    await field.blur();
    await expect(figure).toHaveAttribute('data-revision', '4');
    expect(actions).toEqual(['restore', 'draft']);
    await page.reload();
    await expect(field).toHaveValue('0.82');
    await expect(figure).toHaveAttribute('data-version', '2');
    await page.screenshot({ path: artifact('重试-窄屏-继续编辑.png') });
  });
});
