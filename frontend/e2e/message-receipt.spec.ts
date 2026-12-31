import { expect, test, type Page, type Route } from '@playwright/test';
import { answers, artifact, composer, createRegion, currentTitle, regionId, rootAction } from './helpers';

const graph = (page: Page) => page.locator('.graph-section');
const ghost = (page: Page) => graph(page).locator('.react-flow__node').filter({ hasText: '牛顿法' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const next = '我正在写下一句，不能混进上一个提问。';
const channel = '**/messages?stream=v2';
const down = (route: Route) => route.fulfill({
  status: 503, json: { detail: { code: 'engine_unreachable', message: '程序内部没有响应' } },
});

async function prepare(page: Page) {
  await page.goto('/');
  await createRegion(page, '梯度下降');
  const region = await regionId(page, '梯度下降');
  await rootAction(page, '向上归纳');
  await button(page, '开始归纳').click();
  await button(page, '采用归纳').click();
  await ghost(page).click();
  await expect(currentTitle(page)).toHaveText('牛顿法');
  await composer(page).press('Enter');
  await expect(composer(page)).toHaveValue(/牛顿法.*发散/);
  await composer(page).press('End');
  await composer(page).pressSequentially(' 请给我一个反例。');
  await expect(button(page, '发送')).toBeEnabled();
  const question = await composer(page).inputValue();
  return { region, question };
}

async function verify(page: Page, question: string, region: string) {
  await expect(answers(page)).toHaveCount(1);
  await expect(answers(page)).toContainText(question);
  await expect(page.locator('.message.user')).toHaveCount(1);
  await expect(button(page, '确认关联')).toBeEnabled();
  await expect(ghost(page)).toHaveClass(/virtual/);
  await expect(composer(page)).toHaveValue(next);
  await expect(page.locator('.composer [role="alert"]')).toHaveCount(0);
  await expect(button(page, '重新生成')).toHaveCount(0);
  const steps: {kind: string}[] = await (await page.request.get('/api/v1/regions/' + region + '/timeline')).json();
  expect(steps.filter(item => item.kind === 'ask')).toHaveLength(1);
}

for (const issue of ['窗口断线', '网页断线', '缺少结束帧', '首次读回也断开']) {
  test(issue + '时只读找回已保存的回答，不重发、不覆盖新草稿、不自动确认虚节点', async ({ page }) => {
    const { question, region } = await prepare(page);
    const committed = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const names: string[] = [];
    await page.route(channel, async route => {
      names.push(route.request().postDataJSON().request_id);
      const response = await route.fetch();
      expect((await response.text())).toContain('event: done');
      committed.resolve();
      await release.promise;
      if (issue === '网页断线') return route.abort('connectionreset');
      if (issue === '缺少结束帧') return route.fulfill({
        contentType: 'text/event-stream', body: 'event: delta\ndata: {"text":"尚未收全"}\n\n',
      });
      return down(route);
    });
    try {
      await composer(page).press('Enter');
      await committed.promise;
      await composer(page).fill(next);
      if (issue === '首次读回也断开') {
        await page.route(/\/nodes\/[^/]+\/messages(?:\?regionId=[^&]+)?$/, route => route.abort('connectionreset'), { times: 1 });
      }
    } finally { release.resolve(); }
    if (issue === '首次读回也断开') {
      const read = page.getByTestId('message-list').getByRole('button', { name: '重试', exact: true });
      await expect(read).toBeVisible();
      await expect(button(page, '重试原请求')).toHaveCount(0);
      await read.click();
    }
    await verify(page, question, region);
    if (issue === '窗口断线') await page.screenshot({ path: artifact('丢失回执-确认前.png'), animations: 'disabled' });
    await button(page, '确认关联').click();
    await expect(ghost(page)).not.toHaveClass(/virtual/);
    await page.reload();
    await expect(currentTitle(page)).toHaveText('牛顿法');
    await expect(composer(page)).toHaveValue(next);
    await expect(answers(page)).toHaveCount(1);
    expect(names).toEqual([expect.any(String)]);
  });
}

test('本次提问没有送达，不能用上轮回答消除错误，只在本人重试时用原编号', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '光合作用');
  await composer(page).fill('能量去哪了？');
  await composer(page).press('Enter');
  await expect(answers(page)).toHaveCount(1);
  const ids: string[] = [];
  await page.route(channel, route => {
    ids.push(route.request().postDataJSON().request_id);
    return ids.length === 1 ? down(route) : route.continue();
  });
  const question = '能量最终以何种形式储存？';
  await composer(page).fill(question);
  await composer(page).press('Enter');
  const retry = button(page, '重试原请求');
  await expect(retry).toBeEnabled({ timeout: 4000 });
  await expect(page.getByRole('alert')).toContainText('重试可能再次计费');
  await expect(button(page, '重新生成')).toHaveCount(0);
  await expect(page.locator('.message.user').last()).toContainText(question);
  await expect(answers(page)).toHaveCount(1);
  await composer(page).fill(next);
  expect(ids).toEqual([expect.any(String)]);
  await retry.click();
  await expect(answers(page)).toHaveCount(2);
  await expect(page.locator('.message.user')).toHaveCount(2);
  await expect(composer(page)).toHaveValue(next);
  await expect(page.locator('.composer [role="alert"]')).toHaveCount(0);
  expect(ids).toEqual([ids[0], ids[0]]);
});

for (const stage of ['还在生成', '旧清单晚到', '已完成但读不回']) {
  test(stage + '时按当前请求刷新，不能用早期快照清空回复或让用户再次付款', async ({ page }) => {
    const { question, region } = await prepare(page);
    const first = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const back = Promise.withResolvers<void>();
    let posted = 0;
    await page.route(channel, async route => {
      posted++;
      const response = await route.fetch();
      expect(await response.text()).toContain('event: done');
      const path = new URL(route.request().url()).pathname;
      await page.route(url => url.pathname === path && url.searchParams.get('regionId') === region, async lookup => {
        const messages = await lookup.fetch();
        const rows = await messages.json();
        expect(rows).toHaveLength(2);
        expect(rows[1].requestId).toBe(route.request().postDataJSON().request_id);
        first.resolve();
        if (stage === '还在生成') {
          await lookup.fulfill({ json: [rows[0], { ...rows[1], content: '', status: 'generating' }] });
        } else if (stage === '旧清单晚到') {
          await release.promise;
          await lookup.fulfill({ json: [] });
        } else await lookup.abort('connectionreset');
        back.resolve();
      }, { times: 1 });
      if (stage === '已完成但读不回') return route.fulfill({ response });
      return down(route);
    });
    try {
      await composer(page).press('Enter');
      await first.promise;
      await composer(page).fill(next);
      if (stage === '还在生成') {
        await expect(page.locator('.message.assistant[data-status="generating"]')).toBeVisible();
        await expect(button(page, '重试原请求')).toHaveCount(0);
        await expect(button(page, '确认关联')).toHaveCount(0);
      } else if (stage === '旧清单晚到') {
        await graph(page).locator('.react-flow__node').filter({ hasText: '梯度下降' }).click();
        await expect(currentTitle(page)).toHaveText('梯度下降');
        await ghost(page).click();
        await expect(answers(page)).toHaveCount(1);
      } else {
        const read = page.getByTestId('message-list').getByRole('button', { name: '重试', exact: true });
        await expect(read).toBeVisible();
        await expect(button(page, '重试原请求')).toHaveCount(0);
        await expect(button(page, '重新生成')).toHaveCount(0);
        await read.click();
      }
    } finally { release.resolve(); }
    await back.promise;
    await verify(page, question, region);
    expect(posted).toBe(1);
  });
}

test('按停止前回答已经保存，重新核对后显示待确认，不再提示停止或重发', async ({ page }) => {
  const { question, region } = await prepare(page);
  const saved = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  await page.route(channel, async route => {
    calls++;
    const response = await route.fetch();
    expect(await response.text()).toContain('event: done');
    saved.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  try {
    await composer(page).press('Enter');
    await saved.promise;
    await composer(page).fill(next);
    await composer(page).press('Escape');
    await expect(answers(page)).toHaveCount(1);
  } finally { release.resolve(); }
  await verify(page, question, region);
  expect(calls).toBe(1);
});

test('等待只有消息位置的一个状态和停止键，短问题按字数收窄，晚到的拒绝保留下一句', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '核对等待');
  const held = Promise.withResolvers<Route>();
  await page.route(channel, route => held.resolve(route));
  await composer(page).fill('好？');
  await composer(page).press('Enter');
  const original = await held.promise;
  const panel = page.locator('.conversation-panel');
  await expect(panel.locator('.thinking, .waiting')).toHaveCount(1);
  await expect(panel.locator('.thinking')).toContainText('正在准备回答');
  await expect(panel).not.toContainText('还没有对话');
  await expect(composer(page)).not.toHaveAttribute('placeholder', /正在|生成中/);
  await expect(button(page, '停止')).toBeEnabled();
  expect((await panel.locator('.message.user').boundingBox())!.width).toBeLessThan(140);
  await composer(page).fill(next);
  await original.fulfill({ status: 422, json: { detail: '请分开提问' } });
  await expect(panel.getByRole('alert')).toHaveText(/请分开提问.*未发送的草稿/);
  await expect(panel.locator('.message.user')).toContainText('好？');
  await expect(composer(page)).toHaveValue(next);
  await expect(button(page, '重新生成')).toHaveCount(0);
  await page.reload();
  await expect(composer(page)).toHaveValue(next);
  await page.getByRole('button', { name: /^未发送的草稿/ }).click();
  await expect(page.getByRole('textbox', { name: '未发送的草稿 1' })).toHaveValue('好？');
});
