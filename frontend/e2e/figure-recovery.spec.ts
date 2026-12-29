import { test, draw, forward, more } from './graphics';
import { motion } from '../tests/graphics';
import { expect, type Locator, type Page } from '@playwright/test';
import { answers, artifact, composer, createRegion, send } from './helpers';

test.use({ reducedMotion:'reduce' });
const button = (target: Page | Locator, name: string) => target.getByRole('button', { name, exact: true });
const chart = (page: Page) => page.locator('figure[data-figure-id]');
const plot = '请演示梯度下降与学习率变化';
const input = (figure: Locator) => figure.getByLabel('学习率 η数值');

test('自动保存已入库但两次回执均断线，点重试沿用同一编号只写一次', async ({ page }) => {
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
  await more(figure);
  await input(figure).fill('0.65');
  await input(figure).blur();
  await expect(button(figure, '重试保存')).toBeVisible();
  expect(requests).toHaveLength(2);
  await page.screenshot({ path: artifact('重试-01-回执丢失.png') });
  await button(figure, '重试保存').click();
  await expect(figure).toHaveAttribute('data-revision', '2', { timeout: 4000 });
  expect(requests[0]).toMatchObject({ action: 'draft', requestId: expect.any(String) });
  expect(requests).toEqual([requests[0], requests[0], requests[0]]);
  await expect(figure.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await expect(chart(page)).toHaveAttribute('data-revision', '2');
  await more(chart(page));
  await expect(input(chart(page))).toHaveValue('0.65');
  await page.screenshot({ path: artifact('重试-02-未重复入库.png') });
});

test('同一图解在旧回答和追问中共享最新现场，另一张图独立', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '同图最新现场');
  await draw(page, plot);
  const first = chart(page).first();
  await more(first);
  await button(first, '问这张图').click();
  await send(page, '把学习率调大十倍');
  await expect(chart(page)).toHaveCount(2);
  await draw(page, plot);
  await expect(chart(page)).toHaveCount(3);
  const second = chart(page).nth(1), other = chart(page).nth(2);
  const id = await first.getAttribute('data-figure-id');
  expect(await second.getAttribute('data-figure-id')).toBe(id);
  expect(await other.getAttribute('data-figure-id')).not.toBe(id);
  await more(second);
  await input(second).fill('0.37');
  await input(second).blur();
  await expect(second).not.toContainText(/待保存|保存中/);
  for (const copy of [first, second]) {
    await copy.locator('.figure-stage').first().scrollIntoViewIfNeeded();
    await more(copy);
    await expect(input(copy)).toHaveValue('0.37');
    await expect(copy).toHaveAttribute('data-version', '2');
    await expect(copy).toHaveAttribute('data-revision', '3');
  }
  await more(other);
  await expect(input(other)).not.toHaveValue('0.37');
  await page.reload();
  await expect(chart(page)).toHaveCount(3);
  await more(first);
  await expect(input(first)).toHaveValue('0.37');
  await expect(second).toHaveAttribute('data-revision', '3');
});

test('胶囊附带图示，中断并刷新后仍按原请求和图示修订重试', async ({ page }) => {
  await page.goto('/');
  const source = '资料与图示重试';
  await createRegion(page, source);
  const fresh = page.getByRole('textbox', { name: '新的灵感' });
  const name = '继续研究步长变化';
  await fresh.fill(name);
  await fresh.press('Enter');
  await expect(answers(page)).toHaveCount(1);
  await draw(page, plot);
  await expect(chart(page)).toHaveCount(1);
  const figureId = await chart(page).getAttribute('data-figure-id');
  type Context = { figure?: { id: string; revision: number } };
  const sent: (Context & { request_id: string })[] = [];
  page.on('request', req => {
    if (req.method() !== 'POST') return;
    if (req.url().includes('/messages?stream=')) sent.push(req.postDataJSON());
  });
  await more(chart(page));
  await button(chart(page), '问这张图').click();
  await composer(page).fill('[模拟中断] 梯度步长');
  await button(page, '发送').click();
  const interrupted = page.getByRole('alert').filter({ hasText: '只收到部分回答' });
  await expect(interrupted).toBeVisible();
  expect(sent[0].figure).toEqual({ id: figureId, revision: 1 });
  await page.reload();
  await page.getByRole('button', { name: '展开灵感胶囊' }).click();
  await page.locator('.capsule-row:not(.leaving)').filter({ hasText: name }).locator('.capsule').first().click();
  await button(page, '重新生成').click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[0].request_id).toEqual(expect.any(String));
  expect(sent[1].request_id).toBe(sent[0].request_id);
  expect(sent[1].figure).toEqual(sent[0].figure);
  await expect(interrupted).toBeVisible();
  await expect(page.locator('.message.user')).toHaveCount(3);
  await page.screenshot({ path: artifact('重试-06-原提问再次生成.png') });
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
      if (mode === 'focus') {
        await more(original);
        await button(original, '问这张图').click();
      }
      await page.route(/\/nodes\/[^/]+\/messages(?:\?regionId=[^&]+)?$/, async route => {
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

  test('触控修改后直接保留最新现场，刷新不回退', async ({ page }) => {
    await page.goto('/');
    await createRegion(page, '触控调参');
    await draw(page, plot);
    const figure = chart(page);
    const field = input(figure);
    await figure.locator('.figure-stage').scrollIntoViewIfNeeded();
    await more(figure);
    await field.fill('0.65');
    await field.blur();
    await expect(figure).toHaveAttribute('data-revision', '2');
    await field.fill('0.28');
    await field.blur();
    await expect(figure).toHaveAttribute('data-revision', '3');
    await page.reload();
    await more(figure);
    await expect(field).toHaveValue('0.28');
    await expect(figure).toHaveAttribute('data-version', '1');
    await expect(figure.getByRole('button', {name:/保存版本|版本对比/})).toHaveCount(0);
  });
});
