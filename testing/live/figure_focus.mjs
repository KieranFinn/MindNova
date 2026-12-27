// 同一张图多轮追问。每个问题都合成，不接触已有工作区和个人资料。
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';

const { chromium, expect } = createRequire(new URL('../../frontend/package.json', import.meta.url))('@playwright/test');
const scenario = process.argv[2];
const mode = process.env.MINDNOVA_TOUR_MODE.toUpperCase();
const folder = process.env.LIVE_RECORD, baseURL = process.env.LIVE_URL;
assert.equal(scenario, 'figure-focus');
assert.equal(new URL(baseURL).hostname, '127.0.0.1');
assert.ok(['PRACTICE', 'REPLAY', 'LIVE'].includes(mode));
if (mode !== 'PRACTICE') assert.ok(process.env.LIVE_HEADER);
const outside = [], completed = [], errors = [], turns = [], messages = [];
const size = { width: 1440, height: 960 };
const browser = await chromium.launch({
  args: ['--enable-gpu', '--use-angle=metal', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'], slowMo: 65,
});
const context = await browser.newContext({
  baseURL, viewport: size, locale: 'zh-CN', recordVideo: { dir: folder, size }, serviceWorkers: 'block',
  extraHTTPHeaders: mode === 'PRACTICE' ? {} : { 'x-live-check': process.env.LIVE_HEADER },
});
await context.route('**/*', route => {
  const request = route.request(), url = new URL(request.url());
  if (url.origin !== baseURL) { outside.push(url.protocol); return route.abort(); }
  if (request.method() === 'POST' && url.pathname.endsWith('/messages')) {
    messages.push(request.postDataJSON());
    if (messages.length > 8) return route.abort();
  }
  return route.continue();
});
const page = await context.newPage();
const film = page.video();
page.setDefaultTimeout(13000);
page.on('pageerror', e => errors.push(e.name));
const b = (loc, name) => loc.getByRole('button', { name, exact: true });
const answers = page.locator('.message.assistant[data-status="completed"]');
const last = answers.last();
const original = page.locator('figure[data-figure-id]').first();
const latest = page.locator('figure[data-figure-id]').last();
const field = (fig, name) => fig.getByLabel(name + '数值', { exact: true });
async function start(name) {
  const title = page.getByRole('textbox', { name: '区域名称' });
  if (!await title.isVisible()) await b(page, '＋ 新建').click();
  await title.fill(name);
  await b(page, '创建区域').click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText(name);
  await expect(answers).toHaveCount(0);
}
async function ask(prompt, attached = true) {
  if (attached) {
    await b(latest, '问这张图').click();
    await expect(page.locator('.figure-attachment')).toContainText('仅本轮');
  }
  const count = await answers.count();
  await page.getByRole('textbox', { name: '输入消息' }).fill(prompt);
  const then = performance.now();
  await b(page, '发送').click();
  const alert = page.locator('.composer [role=alert]');
  await expect(answers.nth(count).or(alert)).toBeVisible({ timeout: 145000 });
  assert.equal(await alert.count(), 0);
  const elapsed = Math.round(performance.now() - then);
  const body = messages.at(-1);
  assert.equal(!!body.figure, attached);
  assert.equal(messages.length, turns.length + 1);
  if (attached) {
    assert.deepEqual(Object.keys(body.figure).sort(), ['id', 'revision']);
    assert.equal(body.figure.id, await original.getAttribute('data-figure-id'));
    await expect(page.locator('.figure-attachment')).toHaveCount(0);
  }
  if (mode !== 'PRACTICE') assert.ok(!(await last.innerText()).includes('离线回答'));
  turns.push({ prompt, attached, elapsed });
}
async function still(kind, version, expected, chart = latest) {
  await expect(chart).toHaveAttribute('data-version', String(version));
  const body = chart.locator('.figure-body').first();
  await body.scrollIntoViewIfNeeded();
  await expect(body).toHaveAttribute('data-kind', kind);
  await expect(body).toHaveAttribute('data-ready', 'true');
  await expect(chart).toHaveAttribute('data-figure-id', await original.getAttribute('data-figure-id'));
  for (const [label, value] of Object.entries(expected)) await expect(field(chart, label)).toHaveValue(String(value));
  await expect(chart.getByLabel('演示进度')).toHaveValue('2');
}
async function begin(kind, title, prompt, settings) {
  await start(title);
  await ask(prompt, false);
  await expect(original.locator('.figure-body')).toHaveAttribute('data-kind', kind);
  for (const [label, value] of Object.entries(settings)) {
    await field(original, label).fill(String(value));
    await field(original, label).blur();
  }
  for (let i = 0; i < 2; i++) await b(original, '单步').click();
  await b(original, '保存版本').click();
  await still(kind, 2, settings);
}
async function shot(title, explanation = false) {
  const label = String(completed.length + 1).padStart(2, '0') + ' ' + title;
  if (explanation) {
    await expect(last.locator('figure, .figure-pending, .figure-unavailable')).toHaveCount(0);
    const reply = (await last.locator('.markdown').allTextContents()).join(' ').trim();
    assert.ok(reply.length > 12);
    turns.at(-1).answer = reply;
    await last.scrollIntoViewIfNeeded();
  }
  await page.waitForTimeout(550);
  await page.screenshot({ path: join(folder, label + '.png') });
  completed.push({ label, ms: Math.round(performance.now()) });
  console.log('✓', label, turns.at(-1).elapsed, 'ms');
}
try {
  await page.goto('/');
  assert.deepEqual((await (await page.request.get('/api/v1/regions')).json()).regions, []);
  const values = { '学习率 η': 1.5, '曲率 κ': 2, '初始 x': 4 };
  await begin('gradient', '步长与震荡', '请直接在两小段说明之间嵌入一幅可调学习率和曲率的梯度下降实验图，展示二次函数的迭代。', values);
  await shot('二次函数手动调至震荡发散');
  const gradientRevision = await original.getAttribute('data-revision');
  await ask('为什么现在出现了震荡？请根据当前学习率和曲率，算出每一步的倍率并解释收敛性。只解释，不改动，100 字以内。');
  await still('gradient', 2, values);
  assert.equal(await original.getAttribute('data-revision'), gradientRevision);
  await shot('只解释震荡，保留进度和原值', true);
  await ask('把学习率改成 0.1，其他条件保持不变。');
  await still('gradient', 3, { ...values, '学习率 η': .1 });
  await shot('仅改变学习率');
  await ask('把学习率调大十倍。');
  await still('gradient', 4, { ...values, '学习率 η': 1 });
  await shot('根据现有值计算十倍');
  const orbit = { '时间流速': 2, '地球质量': 1, '地球初速': 1 };
  await begin('solar', '质量与速度', '用简短说明和可旋转的三维太阳系交互图演示地球轨道，支持调地球质量和初始速度。', orbit);
  await shot('固定播放倍率与日期');
  await ask('把地球质量增加到当前的十倍，保留其他条件。');
  await still('solar', 3, { ...orbit, '地球质量': 10 });
  await shot('增加地球质量');
  await ask('保留其他条件，只修改初始速度，把地球初速倍率改为 1.1。');
  const final = { ...orbit, '地球质量': 10, '地球初速': 1.1 };
  await still('solar', 4, final);
  await shot('只修改初始速度，地球质量保持十倍');
  const revision = await latest.getAttribute('data-revision');
  await ask('为什么地球质量达到原来的十倍后，对日地公转周期的影响仍然很小？仅解释，不修改，100 字以内。');
  await still('solar', 4, final);
  assert.equal(await latest.getAttribute('data-revision'), revision);
  await shot('只解释质量对公转周期的影响', true);
  await page.reload();
  await still('solar', 4, final);
  assert.equal(messages.length, 8);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log('✓', mode, '两轮解释都未更改数据，四次连续局部修订保留其他条件。');
} catch (e) {
  errors.push(e.name);
  console.error('检查中断', e.name, String(e.message).slice(0, 460));
  await page.screenshot({ path: join(folder, '核对中断处.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await writeFile(join(folder, 'focus.json'), JSON.stringify(turns, null, 2));
  await writeFile(join(folder, 'tour.json'), JSON.stringify({ mode, scenario, completed, outside, errors }));
  await context.close();
  await film.saveAs(join(folder, scenario + '.webm'));
  await film.delete();
  await browser.close();
}
