import { expect, type Page, type Route } from '@playwright/test';
import type { Practice } from '../src/features/practice/model';
import { forward, test } from './graphics';
import { answers, branchLast, createRegion, currentTitle, selectTreeNode, send } from './helpers';

test.use({ reducedMotion: 'reduce' });

const source = '梯度下降';
const other = '另一段对话';
const question = '梯度不变时，把学习率减半会怎样？';

// graphics 的离线模型只生成图解。题组与两次只读查询共用一份合成结果，
// 用真实请求中的回答与修订号定位，避免把另一节点的记录误当成已完成。
async function savePractice(page: Page, route: Route) {
  const { messageId, revision } = route.request().postDataJSON();
  const path = new URL(route.request().url()).pathname;
  const entry = {
    id: 'practice-a', nodeId: path.split('/').at(-2)!, messageId, sourceRevision: revision,
    number: 1, title: '学习率与步长', revision: 1,
  };
  const row: Practice = {
    ...entry, rounds: [[]], cursor: 0, orders: [[0]], helps: [{}], disputed: [],
    legacy: false, shortfall: false, extendable: false, canPreload: false, offerPreload: false,
    items: [{
      id: 'step', version: 1, mode: '单选', topic: '步长', prompt: question, clue: '梯度不变', bridge: '', correct: 0,
      options: ['步长减半', '步长不变', '步长加倍'].map((text, i) => ({
        id: 'choice-' + i, version: 1, text, why: '步长与学习率成正比。',
      })),
    }],
  };
  await page.route(url => url.pathname === path && !!url.search, r => r.fulfill({ json: [entry] }));
  await page.route(url => url.pathname === path + '/' + entry.id, r => r.fulfill({ json: row }));
  await route.fulfill({ json: row });
}

async function twoConversations(page: Page) {
  await page.goto('/');
  await createRegion(page, source);
  await send(page, '请演示梯度下降与学习率变化');
  await branchLast(page, other);
  await send(page, '解释什么是速度');
  await selectTreeNode(page, source);
}

async function holdGeneration(page: Page, endpoint: 'illustrations' | 'practices') {
  // 在生成请求发出后才切走。用显式放行控制完成时机，不靠模型速度和固定延时。
  const gate = Promise.withResolvers<boolean>();
  const sent: string[] = [];
  const cancelled: string[] = [];
  await page.route('**/nodes/*/' + (endpoint==='illustrations'?'illustrations/studio':endpoint), async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent.push(route.request().postDataJSON().requestId);
    if (!await gate.promise) return route.abort();
    if (endpoint === 'practices') return savePractice(page, route);
    return route.fallback();
  });
  page.on('request', request => {
    const match = /\/operations\/([^/]+)\/cancel$/.exec(request.url());
    if (match && request.method() === 'POST') cancelled.push(match[1]);
  });
  return { gate, sent, cancelled };
}

test.describe('手机生成提示', () => {
  test.use({ hasTouch:true, viewport:{width:390,height:844} });
  for (const [action, endpoint] of [['图解','illustrations'],['生题','practices']] as const) {
    test(action+'只显示一行进度，保留停止和无障碍说明', async({page}) => {
      await page.goto('/');
      await createRegion(page,'手机提示');
      await send(page,'请演示梯度下降与学习率变化');
      const { gate,sent } = await holdGeneration(page,endpoint);
      const answer = answers(page).last();
      const start = answer.getByRole('button',{name:action, exact:true});
      try {
        await expect(start).toHaveAccessibleDescription(/问答/);
        await expect(answer.locator('.illustration-cost:visible')).toHaveCount(0);
        await start.tap();
        await expect.poll(()=>sent.length).toBe(1);
        const progress = answer.locator('.answer-scene-progress');
        await expect(progress.getByRole('status')).toHaveCount(1);
        await expect(progress.locator('.illustration-time')).toContainText('秒');
        await expect(progress).not.toContainText(/作答记录|本机服务|http|当前聊天模型/);
        await expect(answer.locator('.illustration-cost:visible')).toHaveCount(0);
        await answer.getByRole('button',{name:'停止'+action,exact:true}).tap();
        await expect(answer).toContainText('已停止');
      } finally { gate.resolve(false); }
    });
  }
});

for (const [action, endpoint] of [['图解', 'illustrations'], ['生题', 'practices']] as const) {
  for (const outcome of ['切回后停止', '切回后完成', '离开时完成'] as const) {
    test(`${action}在切换会话时保留原请求，${outcome}`, async ({ page }) => {
      await twoConversations(page);
      const { gate, sent, cancelled } = await holdGeneration(page, endpoint);
      const answer = answers(page).last();
      const start = answer.getByRole('button', { name: action, exact: true });
      const stop = answer.getByRole('button', { name: '停止' + action, exact: true });
      const progress = answer.locator('.answer-scene-progress');
      const result = answer.locator(endpoint === 'illustrations' ? '.studio-page' : '.practice-card');
      try {
        await start.click();
        await expect.poll(() => sent.length).toBe(1);
        await expect(stop).toBeEnabled();
        await selectTreeNode(page, other);
        await expect(start).toBeEnabled();
        await expect(stop).toHaveCount(0);
        await expect(progress).toHaveCount(0);

        if (outcome !== '离开时完成') {
          await selectTreeNode(page, source);
          await expect(stop).toBeEnabled();
          await expect(progress).toBeVisible();
          await expect(start).toHaveCount(0);
        }
        expect(cancelled).toEqual([]);
        if (outcome === '切回后停止') {
          await stop.click();
          await expect.poll(() => cancelled).toEqual([sent[0]]);
          gate.resolve(false);
          await expect(answer).toContainText('已停止');
          await expect(start).toBeEnabled();
          await expect(result).toHaveCount(0);
        } else {
          const finished = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(endpoint==='illustrations'?'/illustrations/studio':'/practices'));
          gate.resolve(true);
          const response = await finished;
          expect(response.status()).toBe(200);
          await response.finished();
          if (outcome === '离开时完成') {
            await expect(result).toHaveCount(0);
            await selectTreeNode(page, source);
          }
          await expect(result).toHaveCount(1);
          await expect(result).toBeVisible();
          if (endpoint === 'practices') await expect(result).toContainText(question);
          expect(cancelled).toEqual([]);
        }
        await expect(stop).toHaveCount(0);
        await expect(progress).toHaveCount(0);
        expect(sent).toHaveLength(1);
      } finally {
        gate.resolve(false);
      }
    });
  }
}

async function openTasks(page: Page) {
  await page.getByRole('button', { name: /后台任务/ }).click();
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText('图解');
  return panel;
}

test('在另一会话的后台任务面板停止原图解，只取消原请求', async ({ page }) => {
  await twoConversations(page);
  const { gate, sent, cancelled } = await holdGeneration(page, 'illustrations');
  try {
    await answers(page).last().getByRole('button', { name: '图解', exact: true }).click();
    await expect.poll(() => sent.length).toBe(1);
    await selectTreeNode(page, other);
    const panel = await openTasks(page);
    expect(cancelled).toEqual([]);
    await panel.getByRole('button', { name: '停止', exact: true }).click();
    await expect.poll(() => cancelled).toEqual([sent[0]]);
    gate.resolve(false);
    await expect(panel).toContainText('已停止');
    await expect(currentTitle(page)).toHaveText(other);
    expect(sent).toHaveLength(1);
  } finally {
    gate.resolve(false);
  }
});

test('刷新后只读已提交的图解回执，跳过旧知识卡和重复索引', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, source);
  await send(page, '请演示梯度下降与学习率变化');
  const sent: string[] = [];
  const operations: string[] = [];
  const ack = Promise.withResolvers<void>();
  let committed = false;
  let reloaded = false;
  await page.route('**/nodes/*/illustrations/studio', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent.push(route.request().postDataJSON().requestId);
    // 让隔离引擎实际落库，只扣住旧页面的响应。重载后不应再次生成。
    const response = await forward(route);
    expect(response.status()).toBe(200);
    committed = true;
    await ack.promise;
    await route.abort();
  });
  const retired = 'a1000000-0000-4000-8000-000000000001';
  const key = 'mindnova.pending-analysis.v1';
  page.on('request', request => {
    if (request.url().includes('/operations/' + sent[0]) || request.url().includes(retired)) {
      operations.push(request.method() + ' ' + request.url().split('/').at(-1));
    }
  });
  try {
    await answers(page).last().getByRole('button', { name: '图解', exact: true }).click();
    await expect.poll(() => committed).toBe(true);
    await expect(page.getByRole('button', { name: '停止图解', exact: true })).toBeEnabled();
    await page.evaluate(({ key, retired }) => {
      const [pending] = JSON.parse(localStorage.getItem(key)!);
      const legacy = { ...pending, kind: 'knowledge', requestId: retired };
      localStorage.setItem(key, JSON.stringify([legacy, pending, pending]));
    }, { key, retired });
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) reloaded = true;
    });
    const [lookup, panel] = await Promise.all([
      page.waitForRequest(r => reloaded && r.url().endsWith('/operations/' + sent[0])),
      (async () => {
        await page.reload();
        ack.resolve();
        return openTasks(page);
      })(),
    ]);
    const receipt = await lookup.response();
    expect(await receipt?.json()).toMatchObject({ requestId: sent[0], state: 'committed' });
    await expect(panel).toContainText('已完成');
    expect(operations).toEqual(['GET ' + sent[0]]);
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
    expect(sent).toHaveLength(1);
  } finally {
    ack.resolve();
  }
});

test('两条会话同时生成，按来源跳回，结束一项不影响另一项', async ({ page }) => {
  await twoConversations(page);
  const figure = await holdGeneration(page, 'illustrations');
  const practice = await holdGeneration(page, 'practices');
  const answer = answers(page).last();
  try {
    await answer.getByRole('button', { name: '图解', exact: true }).click();
    await expect.poll(() => figure.sent.length).toBe(1);
    await selectTreeNode(page, other);
    await answer.getByRole('button', { name: '生题', exact: true }).click();
    await expect.poll(() => practice.sent.length).toBe(1);
    await expect(page.locator('.task-launcher')).toContainText('2 项进行中');
    const panel = await openTasks(page);
    await expect(panel.locator('.task-item')).toHaveCount(2);
    await panel.getByRole('button', { name: new RegExp(source) }).click();
    await expect(currentTitle(page)).toHaveText(source);
    await expect(answer.locator('.illustration-time')).toContainText('秒');
    practice.gate.resolve(true);
    await expect(page.locator('.task-notice')).toContainText(other + ' · 生题已完成');
    await expect(answer.locator('.practice-card')).toHaveCount(0);
    await expect(answer.getByRole('button', { name: '停止图解' })).toBeEnabled();
    figure.gate.resolve(true);
    await expect(answer.locator('.studio-page')).toHaveCount(1);
    await openTasks(page);
    await panel.getByRole('button', {name:'清除已结束记录'}).click();
    await expect(page.locator('.task-launcher')).toHaveCount(0);
    await selectTreeNode(page, other);
    await expect(answer.locator('.practice-card')).toContainText(question);
    expect(figure.sent).toHaveLength(1);
    expect(practice.sent).toHaveLength(1);
    expect(figure.cancelled).toEqual([]);
  } finally {
    practice.gate.resolve(false);
    figure.gate.resolve(false);
  }
});

test('离开后生成失败，打开原任务只读错误，主动重试才发新请求', async ({ page }) => {
  await twoConversations(page);
  const release = Promise.withResolvers<void>();
  const ids: string[] = [];
  await page.route('**/nodes/*/illustrations/studio', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    ids.push(route.request().postDataJSON().requestId);
    if (ids.length > 1) return route.fallback();
    await release.promise;
    await route.fulfill({ status: 409, json: {detail: '本次未能生成图解'} });
  });
  const start = answers(page).last().getByRole('button', { name: '图解', exact: true });
  try {
    await start.click();
    await expect.poll(() => ids.length).toBe(1);
    await selectTreeNode(page, other);
    release.resolve();
    await expect(page.locator('.task-launcher')).toContainText('图解未完成');
    const panel = await openTasks(page);
    await panel.getByRole('button', {name:'回到原会话核对后重试'}).click();
    await expect(currentTitle(page)).toHaveText(source);
    await expect(answers(page).last().getByRole('alert')).toContainText('本次未能生成图解');
    expect(ids).toHaveLength(1);
    await start.click();
    await expect(answers(page).last().locator('.studio-page')).toHaveCount(1);
    expect(new Set(ids).size).toBe(2);
    expect(ids).toHaveLength(2);
  } finally {
    release.resolve();
  }
});

test('回执连续失联保留待核对，刷新和手动核对只查询原请求', async ({ page }) => {
  await twoConversations(page);
  const key = 'mindnova.pending-analysis.v1';
  const requestId = 'a2000000-0000-4000-8000-000000000001';
  const pending = await answers(page).first().evaluate((el, { key, requestId }) => {
    const regionId = localStorage.getItem('deep_mind_hybrid_last_region')!;
    const nodeId = localStorage.getItem('deep_mind_hybrid_node_' + regionId)!;
    const record = { requestId, kind: 'studioDiagram', nodeId, regionId,
      messageId: el.getAttribute('data-message-id'), startedAt: Date.now() };
    localStorage.setItem(key, JSON.stringify([record]));
    return [record];
  }, { key, requestId });
  const calls: string[] = [];
  let state: 'unknown' | 'committed' | undefined;
  page.on('request', req => {
    if (req.url().includes(requestId) || (req.method() !== 'GET' && /\/(illustrations\/studio|practices)$/.test(req.url()))) {
      calls.push(req.method());
    }
  });
  await page.route('**/operations/' + requestId, route =>
    state ? route.fulfill({ json: { requestId, state } }) : route.fulfill({ status: 503, body: '{}' }));
  const read = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), key);
  await page.reload();
  const panel = await openTasks(page);
  await expect(panel.getByText('待核对', { exact: true })).toBeVisible();
  await expect(panel).not.toContainText('未完成');
  await expect(panel.getByRole('button', { name: '清除已结束记录' })).toHaveCount(0);
  expect(await read()).toEqual(pending);
  expect(calls).toEqual(Array(5).fill('GET'));
  state = 'unknown';
  await page.reload();
  await openTasks(page);
  await expect(panel.getByText('待核对', { exact: true })).toBeVisible();
  expect(await read()).toEqual(pending);
  state = 'committed';
  await panel.getByRole('button', { name: '重新核对回执' }).click();
  await expect(panel).toContainText('已完成');
  expect(await read()).toBeNull();
  expect(calls).toEqual(Array(7).fill('GET'));
});

test('停止图解未确认时不误报完成，核对仍用原编号且不再发生成请求', async ({ page }) => {
  await twoConversations(page);
  const { gate, sent, cancelled } = await holdGeneration(page, 'illustrations');
  const stored = () => page.evaluate(() => localStorage.getItem('mindnova.pending-analysis.v1'));
  let state = 'unknown';
  await page.route('**/operations/**', route => route.fulfill({ json: { state, requestId: sent[0] } }));
  try {
    const answer = answers(page).last();
    await answer.getByRole('button', { name: '图解', exact: true }).click();
    await expect.poll(() => sent.length).toBe(1);
    await answer.getByRole('button', { name: '停止图解' }).click();
    await expect.poll(() => cancelled).toEqual([sent[0]]);
    gate.resolve(false);
    await expect(answer.getByRole('button', { name: '核对图解回执' })).toBeVisible();
    const panel = await openTasks(page);
    await expect(panel.getByText('待核对', { exact: true })).toBeVisible();
    await expect(panel).not.toContainText('已完成');
    expect(await stored()).toContain(sent[0]);
    state = 'cancelled';
    const read = page.waitForRequest(r => r.method() === 'GET' && r.url().endsWith('/operations/' + sent[0]));
    await panel.getByRole('button', { name: '重新核对回执' }).click();
    await read;
    await expect(panel).toContainText('已停止');
    expect(await stored()).toBeNull();
    expect(sent).toHaveLength(1);
  } finally { gate.resolve(false); }
});
