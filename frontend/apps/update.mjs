// Windows 上真的更新一次：装好的应用发现新版 → 下载 → 装上 → 自己重新打开。
//   node apps/update.mjs <装好的应用.exe> <版本号是 99.0 的安装包.exe> <放截图的文件夹>
import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

const [app, installer, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const body = readFileSync(installer);
const site = createServer((request, response) => {
  if (request.url === '/new.exe') return response.end(body);
  const url = `http://127.0.0.1:${site.address().port}/new.exe`;
  const windows = { url, size: body.length, sha256: createHash('sha256').update(body).digest('hex') };
  return response.end(JSON.stringify({ version: '99.0', notes: '测试用的新版', packages: { windows } }));
});
await new Promise((ready) => { site.listen(0, '127.0.0.1', ready); });

/** 连上窗口。更新时旧窗口会消失、新窗口过一会儿才出现，所以一直试。 */
async function openWindow(limit) {
  const end = Date.now() + limit;
  for (;;) {
    try {
      const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
      const page = browser.contexts()[0].pages().find((item) => item.url().includes('deepmind-query'));
      if (page) return page;
      await browser.close();
    } catch { /* 还没打开 */ }
    if (Date.now() > end) throw new Error('等不到窗口');
    await new Promise((done) => { setTimeout(done, 500); });
  }
}
const versionShown = async (page) => {
  await page.getByRole('button', { name: /^设置/ }).click();
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '数据与版本' }).click();
  return page.getByRole('dialog', { name: '设置' }).getByText(/现在是/).textContent();
};

try {
  const old = spawn(app, {
    env: {
      ...process.env, DMQ_BROWSER_ARGUMENTS: '--remote-debugging-port=9333',
      UPDATE_URL: `http://127.0.0.1:${site.address().port}/latest.json`,
    },
  });
  const page = await openWindow(60_000);
  const notice = page.getByRole('region', { name: '新版本' });
  await expect(notice).toContainText('有新版 99.0', { timeout: 30_000 });
  await page.screenshot({ path: path.join(out, '有新版.png') });
  const gone = new Promise((done) => { old.once('exit', done); });
  await notice.getByRole('button').click();
  await gone;
  console.log('✓ 下载好以后，旧版退出');
  const after = await openWindow(120_000);
  const text = await versionShown(after);
  if (!text.includes('99.0')) throw new Error(`重新打开后还是旧版：${text}`);
  await after.screenshot({ path: path.join(out, '更新之后.png') });
  console.log('✓ 装上新版，自己重新打开');
  process.exit(0);
} catch (error) {
  console.log(`::error title=自动更新::${error.message.slice(0, 900).replace(/\n/g, '%0A')}`);
  process.exit(1);
}
