import { test as base, expect, type Request, type Page, type Route } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createRegion, currentTitle, send } from './helpers';
import type { BigBangReport } from '../src/shared/types';

type Reply = { status: number; contentType: string; body: string };
type Pair = [string, string][];
type Reports = {
  examples: Pair[];
  remoteLabels: boolean;
  reply(request: Request): Promise<Reply>;
};

/** 同一测试的多个窗口共用一个临时内存库。通过标准输入输出透传真实 HTTP 路由，不占用端口。 */
export const test = base.extend<{ reports: Reports }>({
  reports: async ({ context }, use) => {
    const engine = spawn('.venv/bin/python', ['-m', 'tests.report_browser'], {
      cwd: '../backend', stdio: ['pipe', 'pipe', 'inherit'], env: { PYTHONUTF8: '1' },
    });
    const done = once(engine, 'close');
    const lines = createInterface({ input: engine.stdout })[Symbol.asyncIterator]();
    async function receive() {
      const line = await lines.next();
      if (line.done) throw new Error('合成报告测试引擎已经退出');
      return JSON.parse(line.value);
    }
    try {
      const reports: Reports = {
        examples: await receive(),
        remoteLabels: false,
        reply(request) {
          const url = new URL(request.url());
          engine.stdin.write(JSON.stringify([request.method(), url.pathname + url.search, request.postData()]) + '\n');
          return receive();
        },
      };
      await context.route('**/api/v1/**', async route => {
        const req = route.request();
        const reply = await reports.reply(req);
        if (req.url().endsWith('/settings/model?includeVersion=true')) {
          // 仅改变界面展示的测试标签。引擎内的模型固定为离线实现。
          const target = (model: string) => ({ provider: 'openai', profileName: '研究模板', model,
            baseUrl: reports.remoteLabels ? `https://${model}.invalid/v1` : 'http://127.0.0.1:1/v1' });
          const tasks = reports.remoteLabels ? { followUps: target('follow'), knowledge: target('cards') } : {};
          return route.fulfill({ json: { ...JSON.parse(reply.body), taskModels: { ...tasks, report: target('report') } } });
        }
        return route.fulfill(reply);
      });
      await use(reports);
    } finally {
      await context.unrouteAll({ behavior: 'wait' });
      engine.stdin.end();
      expect((await done)[0]).toBe(0);
    }
  },
});

export const offer = (page: Page) => page.getByRole('button', { name: '✦ 生成 Big Bang', exact: true });

export async function compare(page: Page, [first, second]: Pair, checkFirst = false) {
  await send(page, ...first);
  if (checkFirst) {
    const review = page.waitForResponse(res => res.url().includes('/analysis/bigbang/opportunity'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const response = await review;
    expect(response.ok()).toBeTruthy();
    expect((await response.json()).opportunity).toBeFalsy();
    await expect(page.locator('.tool-tabs').getByRole('button', { name: 'Big Bang' })).toHaveCount(0);
    await expect(offer(page)).toHaveCount(0);
  }
  await send(page, ...second);
  await expect(offer(page)).toBeVisible();
}

function readReport(request: Request, body: string) {
  expect(request.postDataJSON()).toEqual({
    requestId: expect.any(String), modelVersion: expect.any(Number),
    opportunity: expect.stringMatching(/^[0-9a-f]{32}$/), includeStudy: false,
  });
  const frame = /event: report\r?\ndata: ([^\n]+)/.exec(body);
  expect(frame).toBeTruthy();
  const result: BigBangReport = JSON.parse(frame![1]);
  expect(new URL(request.url()).pathname).toBe('/api/v1/regions/' + result.regionId + '/analysis/bigbang');
  return result;
}

/** 对照材料来自已写入的两轮。生成和回读均经本次测试的正式应用路由。 */
export async function openBigBang(page: Page, reports: Reports, pair = reports.examples[0]) {
  await page.locator('.tool-tabs').getByRole('button', { name: '图谱', exact: true }).click();
  const sent = page.waitForResponse(res => res.url().endsWith('/analysis/bigbang') && res.request().method() === 'POST');
  await offer(page).click();
  const response = await sent;
  expect(response.ok()).toBe(true);
  const result = readReport(response.request(), await response.text());
  const shown = page.getByTestId('bigbang-report');
  await expect(shown.locator('.insight-sides .citation')).toHaveCount(2);
  for (const [, answer] of pair) await expect(shown).toContainText(answer);
  return result;
}

/** 暂时无法查找新机会，不能把用户正在看的旧版换成“最新一份”。 */
async function interruptedInspection(page: Page) {
  const reads: string[] = [];
  page.on('request', request => {
    if (request.method() === 'GET' && request.url().endsWith('/analysis/bigbang')) reads.push(request.url());
  });
  await page.route('**/analysis/bigbang/opportunity*', route => route.fulfill({ status: 503 }), { times: 1 });
  for (const status of [503, 200]) {
    const result = page.waitForResponse(response => response.url().includes('/analysis/bigbang/opportunity')
      && response.status() === status);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (await result).finished();
  }
  expect(reads).toEqual([]);
}

export async function concurrentReports(page: Page, reports: Reports, ending: string) {
  await page.goto('/');
  await createRegion(page, '找回报告' + ending);
  await compare(page, reports.examples[0]);
  const saved = Promise.withResolvers<{ id: string; route: Route }>();
  const posts: string[] = [];
  await page.route('**/analysis/bigbang', async route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    posts.push(req.postDataJSON().requestId);
    const { status, body } = await reports.reply(req);
    expect(status).toBe(200);
    saved.resolve({ id: readReport(req, body).id, route });
  });
  await offer(page).click();
  const first = await saved.promise;
  const other = await page.context().newPage();
  await other.goto('/');
  await expect(currentTitle(other)).toHaveText('找回报告' + ending);
  await compare(other, reports.examples[1]);
  const { id: second } = await openBigBang(other, reports, reports.examples[1]);
  await expect(other.getByLabel('回看历次 Big Bang')).toHaveValue(second);
  expect(second).not.toBe(first.id);
  await other.close();
  const found = page.waitForResponse(res => res.url().includes('/analysis/bigbang?requestId='));
  if (ending === '断线') await first.route.abort('connectionreset');
  else await page.getByRole('button', { name: '停止生成', exact: true }).click();
  const response = await found;
  expect(new URL(response.url()).searchParams.get('requestId')).toBe(posts[0]);
  expect(response.request().method()).toBe('GET');
  const recovered = await response.json();
  expect(recovered.id).toBe(first.id);
  const archive = page.getByLabel('回看历次 Big Bang');
  await expect(archive).toHaveValue(first.id);
  await expect(page.getByTestId('bigbang-report')).toContainText(reports.examples[0][0][1]);
  if (ending === '断线') {
    await interruptedInspection(page);
    await expect(archive).toHaveValue(first.id);
    await expect(page.getByTestId('bigbang-report')).toContainText(reports.examples[0][0][1]);
  } else {
    // 已点选新版却收到旧编号时，不能用错误内容填充当前版本。
    await page.route('**/analysis/bigbang?reportId=*', route => route.fulfill({ json: recovered }), { times: 1 });
  }
  await archive.selectOption(second);
  if (ending === '停止') {
    await expect(page.getByRole('alert')).toContainText('报告与当前选择不符');
    await expect(page.getByTestId('bigbang-report')).toHaveCount(0);
    await page.getByRole('button', { name: '重试读取' }).click();
  }
  await expect(page.getByTestId('bigbang-report')).toContainText(reports.examples[1][0][1]);
  expect(posts).toHaveLength(1);
}
