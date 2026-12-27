// 真实模型和审核过的录制共用。只从新建的临时数据库提出下方合成问题，不打开用户的会话。
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { writeFile, stat } from 'node:fs/promises';

const { chromium, expect } = createRequire(new URL('../../frontend/package.json', import.meta.url))('@playwright/test');
const folder = process.env.LIVE_RECORD, baseURL = process.env.LIVE_URL;
const scenario = process.argv[2];
const replay = process.env.MINDNOVA_TOUR_MODE === 'replay';
const mode = replay ? 'REPLAY' : 'LIVE';
assert.equal(new URL(baseURL).hostname, '127.0.0.1');
assert.ok(process.env.LIVE_HEADER && ['figures', 'figure-extras'].includes(scenario));
const cases = [
  ['gradient', '梯度下降', '用一个可调学习率的梯度下降交互实验，说明为什么步子过大会震荡。', '学习率 η数值', .2, '把学习率调大十倍，保留其余参数。', 2],
  ['solar', '行星的轨道', '给我一个能旋转、调整地球初速与质量的三维太阳系轨道时间模拟。', '地球质量数值', 1, '把地球质量增加到原来的十倍，其他量都不变。', 10],
  ['fourier', '频谱与叠加', '用傅里叶变换交互图演示奇次谐波叠加如何接近方波，并显示频谱。', '谐波项数数值', 3, '只把谐波项数改为 9。', 9],
  ['neural', '前向传播', '可视化一个小神经网络的前向传播，让我逐步观察权重对输出的影响。', '权重 w₁数值', 1, '把第一条连接的权重设为 -2，保留其他条件。', -2],
  ['network', '概念的关系', '画出光合作用、光照、水、二氧化碳、葡萄糖和氧气之间能点选的知识关系网络。', '节点距离数值', 1, '请把图里的节点距离设为 1.3。', 1.3],
  ['function', '正弦函数', '画出动态函数 f(x)=a*sin(b*x)+c 的交互图，让我调 a、b 和 c。', 'a数值', 1.5, '只把参数 a 设为 2，保持 b 和 c 不变。', 2],
  ['algorithm', '一步步排序', '用可单步操作的图演示冒泡排序，把 6、3、8、2、7、4 升序排列。', '方向', 1, '现在改成降序，其余不变。', -1],
];
const extras = [
  ['flow', '从想法到实验', '用四个步骤的交互流程图说明从假设到得出结论的过程。', '节点间距数值', 1, '把节点间距调整到 1.4。', 1.4],
  ['tree', '树的层级', '用可点选的单根层级图呈现动物、鸟类、鱼类、麻雀和鲫鱼。', '节点间距数值', 1, '把树图的节点间距设为 1.25。', 1.25],
  ['chart', '季度的对比', '用可操作的柱状图展示四个季度的出货量 4、8、5、12。', '纵轴缩放数值', 1, '只把纵轴缩放调为 0.75。', .75],
  ['custom', '相位花环', '请用自定义交互绘图展示相位花环。用圆周上 60 个圆的半径变化表现行波，a 控制波峰个数。', 'a数值', 3, '仅把参数 a 改为 5。', 5],
];
const completed = [], errors = [], outside = [], records = [];
const size = { width: 1440, height: 960 };
const browser = await chromium.launch({
  args: ['--use-angle=metal', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'], slowMo: 50,
});
const context = await browser.newContext({
  viewport: size, locale: 'zh-CN', baseURL, recordVideo: { dir: folder, size },
  serviceWorkers: 'block', extraHTTPHeaders: { 'x-live-check': process.env.LIVE_HEADER },
});
await context.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.origin === baseURL) return route.continue();
  outside.push(url.origin);
  return route.abort();
});
const page = await context.newPage();
const film = page.video();
page.setDefaultTimeout(9000);
page.on('pageerror', error => errors.push(error.name));
await page.addInitScript(() => {
  const times = [];
  window.figureStats = times;
  const measured = new WeakSet();
  const scan = new MutationObserver(changes => {
    for (const { target } of changes) {
      if (measured.has(target) || target.dataset.ready !== 'true' || !target.matches('.figure-body')) continue;
      measured.add(target);
      const { kind, firstRenderer, readyMs, firstMs } = target.dataset;
      times.push({ kind, firstRenderer, readyMs: +readyMs, firstMs: +firstMs,
        streaming: !!target.closest('[data-preview]'), at: Math.round(performance.now()) });
    }
  });
  scan.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-ready'] });
});
const button = (box, name) => box.getByRole('button', { name, exact: true });
const answers = page.locator('.message.assistant[data-status="completed"]');
async function start(title) {
  await page.goto('/');
  const field = page.getByRole('textbox', { name: '区域名称' });
  if (!await field.isVisible()) await button(page, '＋ 新建').click();
  await field.fill(title);
  await button(page, '创建区域').click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText(title);
  await expect(answers).toHaveCount(0);
}
async function ask(question) {
  const count = await answers.count();
  await page.getByRole('textbox', { name: '输入消息' }).fill(question);
  const failed = page.locator('.composer [role=alert]');
  const t0 = performance.now();
  await button(page, '发送').click();
  await expect(answers.nth(count).or(failed)).toBeVisible({ timeout: 140000 });
  if (await failed.isVisible()) throw new Error('服务未完成请求');
  assert.ok(!(await answers.last().innerText()).includes('离线回答'));
  return Math.round(performance.now() - t0);
}
async function shot(title, scope) {
  const name = String(completed.length + 1).padStart(2, '0') + ' ' + title;
  if (scope) await scope.scrollIntoViewIfNeeded();
  await page.waitForTimeout(480);
  await page.screenshot({ path: join(folder, name + '.png') });
  completed.push({ label: name, ms: Math.round(performance.now()) });
  console.log('✓', name);
}
async function example(entry) {
  const [kind, title, prompt, key, initial, follow, expected] = entry;
  const row = { kind, title, prompt, key, initial, follow, expected, ok: false };
  records.push(row);
  await start(title);
  row.answerMs = await ask(prompt + ' 图放在两段简短的中文说明之间，正文少于 120 字。');
  const chart = answers.last().locator('[data-figure-id]').filter({ has: page.locator('[data-kind="' + kind + '"]') }).first();
  const board = chart.locator('.figure-body').first();
  await expect(chart).toBeVisible({ timeout: 4000 });
  await board.scrollIntoViewIfNeeded();
  await expect(board).toHaveAttribute('data-ready', 'true');
  const original = await chart.getAttribute('data-figure-id');
  row.inline = (await chart.locator('xpath=preceding-sibling::*[contains(@class,"markdown")]').count()) > 0
    && (await chart.locator('xpath=following-sibling::*[contains(@class,"markdown")]').count()) > 0;
  row.frames = await page.evaluate(() => window.figureStats);
  const field = chart.getByLabel(key, { exact: true });
  if (kind === 'algorithm') await field.selectOption(String(initial));
  else { await field.fill(String(initial)); await field.blur(); }
  await button(chart, '单步').click();
  await button(chart, '单步').click();
  await shot(title + ' · 模型的图示', board);
  await button(chart, '保存版本').click();
  await expect(chart).toHaveAttribute('data-version', '2');
  await button(chart, '问这张图').click();
  row.followMs = await ask(follow);
  await expect(chart).toHaveAttribute('data-figure-id', original, { timeout: 4000 });
  await expect(chart).toHaveAttribute('data-version', '3');
  await expect(field).toHaveValue(String(expected));
  await expect(chart.getByLabel('演示进度')).toHaveValue('2');
  await shot(title + ' · 追问调整', board);
  const event = page.waitForEvent('download', { timeout: 12000 });
  await button(chart, '导出交互图').click();
  const target = join(folder, kind + '.html');
  await (await event).saveAs(target);
  row.bytes = (await stat(target)).size;
  await page.reload();
  await expect(field).toHaveValue(String(expected));
  await button(chart, '版本对比').click();
  await expect(chart.locator('td.changed')).toHaveText(String(expected));
  await shot(title + ' · 比较并还原', chart.locator('.figure-history'));
  await button(chart, '恢复这个版本').click();
  await expect(chart).toHaveAttribute('data-version', '4');
  await expect(field).toHaveValue(String(initial));
  row.ok = true;
  console.log(kind, '完整回答', row.answerMs, 'ms，追问', row.followMs, 'ms，文件', row.bytes, '字节', row.frames);
}
try {
  await page.goto('/');
  assert.deepEqual((await (await page.request.get('/api/v1/regions')).json()).regions, []);
  for (const entry of scenario === 'figures' ? cases : extras) {
    try { await example(entry); }
    catch (error) {
      errors.push(entry[0]);
      await page.screenshot({ path: join(folder, entry[0] + '-核对位置.png') }).catch(() => {});
      console.error('检查未过', entry[0], error.name, String(error.message).slice(0, 260));
    }
    await writeFile(join(folder, 'figures.json'), JSON.stringify(records, null, 2));
  }
  if (scenario === 'figure-extras') {
    await start('普通文字');
    await ask('请用一句话说早上好。');
    await expect(answers.last().locator('.conversation-figure')).toHaveCount(0);
    await shot('日常问候 · 不配图');
    await page.getByLabel('回答中的交互图示').selectOption('off');
    await ask('简短解释梯度下降。');
    await expect(answers.last().locator('.conversation-figure')).toHaveCount(0);
    await shot('仅文字模式 · 不配图');
  }
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log('✓', mode, '全部场景通过，页面只连接隔离测试引擎');
} catch (e) {
  console.error('未完成', e.name, String(e.message).slice(0, 260));
  process.exitCode = 1;
} finally {
  await writeFile(join(folder, 'tour.json'), JSON.stringify({ mode, scenario, completed, outside, errors }));
  await context.close();
  await film.saveAs(join(folder, scenario + '.webm'));
  await film.delete();
  await browser.close();
}
