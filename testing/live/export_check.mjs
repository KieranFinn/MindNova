// 打开已生成的 HTML，无账号、无应用引擎，不复用真实调用浏览器环境。
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { readFile, mkdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
const { chromium, expect } = createRequire(new URL('../../frontend/package.json', import.meta.url))('@playwright/test');
const folder = process.argv[2];
const evidence = process.env.MINDNOVA_RECORD_DIR;
const kinds = process.argv.slice(3);
const selected = kinds.length ? kinds : ['gradient', 'solar', 'fourier', 'neural', 'network', 'function', 'algorithm', 'flow', 'tree', 'chart', 'custom'];
const media = join(evidence, 'artifacts');
await mkdir(media, { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=metal', '--host-resolver-rules=MAP * ~NOTFOUND'] });
const size = { width: 1280, height: 850 };
const context = await browser.newContext({ viewport: size, offline: true, serviceWorkers: 'block', recordVideo: { dir: evidence, size } });
const page = await context.newPage();
const errors = [], outside = [];
page.on('pageerror', e => errors.push(e.message.slice(0, 160)));
page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text().slice(0, 160)); });
page.on('request', r => { if (!/^(file|data|blob):/.test(r.url())) outside.push(new URL(r.url()).protocol); });
const main = page.locator('main');
const click = (name) => main.getByRole('button', { name, exact: true }).click();
const hash = text => createHash('sha256').update(text).digest('base64');
try {
  for (const kind of selected) {
    const file = join(folder, kind + '.html');
    const text = await readFile(file, 'utf8');
    const inline = text.match(/<script>([\s\S]+?)<\/script>/);
    const css = text.match(/<style>([\s\S]+?)<\/style>/);
    assert.ok(inline && css && text.includes("script-src 'sha256-" + hash(inline[1]) + "'")
      && text.includes("style-src 'sha256-" + hash(css[1]) + "'"));
    assert.doesNotMatch(text, /localhost|127\.0\.0\.1|api_key|Authorization|messageHandlers|dmqBridge|unsafe-inline|unsafe-eval/i);
    const data = JSON.parse(text.split('id="data">')[1].split('</script>')[0]);
    assert.deepEqual(Object.keys(data).sort(), ['spec', 'state', 'version']);
    assert.equal(data.spec.kind, kind);
    await page.goto(pathToFileURL(file).toString());
    await expect(main).toHaveAttribute('data-ready', 'true');
    const progress = main.getByLabel('演示进度');
    await expect(progress).toHaveValue(String(data.state.step));
    await click('重置');
    await click('单步');
    await expect(progress).toHaveValue('1');
    await click('播放');
    await page.waitForTimeout(430);
    await click('暂停');
    await click('全屏查看');
    await click('退出全屏');
    await click('返回导出时的状态');
    await expect(progress).toHaveValue(String(data.state.step));
    await page.screenshot({ path: join(media, kind + '-独立.png') });
    await page.setViewportSize({ width: 360, height: 760 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await page.screenshot({ path: join(media, kind + '-窄屏.png'), fullPage: true });
    await page.setViewportSize(size);
    console.log('✓', kind, (await stat(file)).size, '字节，离线参数、单步、播放、全屏、恢复、窄屏');
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log('✓', selected.length, '份独立交互 HTML，无应用引擎，零外发、零脚本错误');
} finally {
  await context.close();
  await browser.close();
}
