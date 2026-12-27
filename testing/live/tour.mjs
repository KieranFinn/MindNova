// 独立可见的合成案例，录下应用本身。密钥仅在服务端进程中，浏览器只拿到本次配对的口令。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { discovery } from './discovery.mjs';

const { chromium, expect } = createRequire(new URL('../../frontend/package.json', import.meta.url))('@playwright/test');
const recording = process.env.LIVE_RECORD;
const origin = process.env.LIVE_URL;
const scenario = process.argv[2];
const mode = process.env.MINDNOVA_TOUR_MODE === 'replay' ? 'REPLAY' : 'LIVE';
const completed = [];
const local = new URL(origin);
assert.equal(local.hostname, '127.0.0.1');
const browser = await chromium.launch({
  args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'], slowMo: 100,
});
const size = { width: 1440, height: 960 };
const context = await browser.newContext({
  viewport: size, locale: 'zh-CN', baseURL: origin, recordVideo: { dir: recording, size },
  serviceWorkers: 'block', extraHTTPHeaders: { 'x-live-check': process.env.LIVE_HEADER },
});
const outside = [];
await context.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.origin === origin) return route.continue();
  outside.push(url.origin);
  return route.abort();
});
const page = await context.newPage();
const recordingFile = page.video();
page.setDefaultTimeout(12000);
const graph = page.locator('.graph-section');
const input = page.getByRole('textbox', { name: '输入消息' });
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
const wait = { timeout: 120000 };
const errors = [];
page.on('pageerror', error => errors.push(error.name));
async function shot(label) {
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(recording, label + '.png') });
  completed.push({ label, ms: Math.round(performance.now()) });
  console.log('✓', label);
}

async function start(name) {
  const field = page.getByRole('textbox', { name: '区域名称' });
  if (!await field.isVisible()) await button('＋ 新建').click();
  await field.fill(name);
  const response = page.waitForResponse(r => r.url().endsWith('/regions') && r.request().method() === 'POST');
  await button('创建区域').click();
  const region = await (await response).json();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText(name);
  return region;
}

async function ask(question) {
  const answers = page.locator('.message.assistant[data-status="completed"]');
  const count = await answers.count();
  await input.fill(question);
  await button('发送').click();
  const failed = page.locator('.composer [role="alert"]');
  await expect(answers.nth(count).or(failed)).toBeVisible(wait);
  if (await failed.isVisible()) throw new Error('当前模型没有完成这次回答');
  await expect(answers).toHaveCount(count + 1, wait);
  const output = await answers.last().innerText();
  assert.ok(output.length > 25 && !output.includes('离线回答'));
  return output;
}

async function abstract() {
  await button('抽象', graph).click();
  const response = page.waitForResponse(r => r.url().endsWith('/abstract') && r.request().method() === 'POST', wait);
  await button('开始抽象').click();
  const result = await response;
  assert.equal(result.status(), 200, '抽象请求应成功');
  const preview = await result.json();
  assert.ok(preview.parent && preview.draftId);
  await expect(button('采用抽象')).toBeVisible();
  return preview;
}

async function roots() {
  const region = await start('梯度下降');
  await ask('用不到一百字说明梯度下降怎样调整步长，给一个山坡的直观例子。');
  await shot('01 真实模型回答');
  const preview = await abstract();
  assert.ok(preview.siblings.length >= 1 && preview.siblings.length <= 2);
  await shot('02 单个起点找到上层主题和同级建议');
  await button('采用抽象').click();
  const pending = graph.locator('.react-flow__node.virtual');
  await expect(pending).toHaveCount(preview.siblings.length);
  await shot('03 虚线候选');
  await pending.first().click();
  await expect(input).toBeFocused();
  const ghost = await input.getAttribute('placeholder');
  assert.ok(ghost && ghost.length > 4);
  await shot('04 预设提问仍是虚影');
  for (const key of ['Tab', 'Enter']) {
    await input.fill('');
    await input.press(key);
    await expect(input).toHaveValue(ghost);
    await expect(page.locator('.message.user')).toHaveCount(0);
  }
  await ask(ghost + ' 请用一个直观例子在150字内解释，并说说和梯度下降的联系。');
  await expect(pending).toHaveCount(preview.siblings.length);
  await expect(button('确认关联')).toBeVisible();
  await shot('05 改写后的问题得到回答，仍需确认');
  const persisted = page.waitForResponse(r => r.url().endsWith('/confirm') && r.request().method() === 'POST');
  await button('确认关联').click();
  assert.ok((await persisted).ok());
  await page.reload();
  await expect(pending).toHaveCount(preview.siblings.length - 1);
  const saved = await page.request.get('/api/v1/regions/' + region.id + '/nodes');
  const nodes = await saved.json();
  const linked = nodes.find(n => n.parentId && n.id !== region.rootNodeId && !n.virtual);
  assert.ok(linked && linked.rounds === 1);
  assert.equal(nodes.find(n => n.id === linked.parentId).title, preview.parent);
  await shot('06 确认后转实，刷新仍关联');
  await start('水循环中的蒸发');
  await button('添加同级起点', graph).click();
  await page.getByRole('textbox', { name: '同级主题' }).fill('水循环中的降水');
  await button('创建起点').click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('水循环中的降水');
  const multiple = await abstract();
  assert.equal(multiple.siblings.length, 0);
  await shot('07 全部起点共同抽象且不增添虚节点');
  await button('采用抽象').click();
  await expect(graph.locator('.react-flow__node')).toHaveCount(3);
  await expect(graph.locator('.react-flow__node.virtual')).toHaveCount(0);
  await shot('08 两个原起点完整保留');
}

async function analysis() {
  await start('带动量的梯度下降');
  await ask('解释 Polyak 重球法的更新公式、与 Nesterov 动量的差别，在一维二次函数上计算前两步迭代并给出具体数值。说明可复用的收敛条件。限三百字。');
  await shot('01 合成科学问题');
  await button('追问建议').click();
  await expect(page.locator('.suggestion-list > button').first()).toBeVisible(wait);
  await shot('02 真实追问建议');
  await button('知识卡', page.locator('.message.assistant').last()).click();
  await button('从所选回答提取 / 刷新').click();
  const cards = page.locator('.knowledge-card').first();
  const empty = page.getByText('没有新的知识，已有的不会重复');
  await expect(cards.or(empty).or(page.locator('[role=alert]')).first()).toBeVisible(wait);
  await expect(cards).toBeVisible();
  await shot('03 提取知识卡');
  await button('✦ 生成 BigBang 区域报告').click();
  await expect(button('生成区域报告')).toBeDisabled();
  await expect(page.locator('.report-section .empty-panel')).toContainText('还差 2 轮');
  await ask('为何动量能加快狭长谷底的优化？限100字。');
  await ask('如果首两步损失升高，怎样区分动量过大和步长过大？给两个诊断步骤，限100字。');
  await expect(button('生成区域报告')).toBeEnabled();
  await button('生成区域报告').click();
  const report = page.getByTestId('bigbang-report');
  await expect(report.or(page.locator('.report-section [role=alert]'))).toBeVisible(wait);
  await expect(report).toBeVisible();
  await shot('04 生成区域报告');
  await page.locator('.report-content .citation').first().click();
  await expect(page.locator('.message.highlighted')).toBeVisible();
  await shot('05 从报告回到原话');
}

try {
  await page.goto('/');
  assert.deepEqual((await (await page.request.get('/api/v1/regions')).json()).regions, []);
  if (scenario === 'roots') await roots();
  else if (scenario === 'analysis') await analysis();
  else if (scenario === 'discovery') await discovery({ page, expect, graph, wait, shot, start, ask, button });
  else throw new Error('当前没有这个真实场景');
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log('✓ ' + mode + ' 检查通过，浏览器仅连接本次测试引擎');
} catch (error) {
  const alert = await page.locator('[role=alert]').first().textContent({ timeout: 800 }).catch(() => '');
  console.error('未完成', scenario, error.name, String(error.message).slice(0, 420), '页面反馈', alert || '无');
  await page.screenshot({ path: join(recording, '中断位置.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(recording, 'tour.json'), JSON.stringify({ mode, scenario, completed, outside, errors }));
  await context.close();
  await recordingFile.saveAs(join(recording, scenario + '.webm'));
  await recordingFile.delete();
  await browser.close();
}
