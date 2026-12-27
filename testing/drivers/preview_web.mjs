// 在临时主目录启动和关闭独立网页两次，验证没有沿用终端设置和正式库。
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { mkdir, stat, readFile } from 'node:fs/promises';
import { ui } from './figure_ui.mjs';

const { chromium, expect } = createRequire(new URL('../../frontend/package.json', import.meta.url))('@playwright/test');
const record = process.env.MINDNOVA_RECORD_DIR;
assert.ok(record && process.argv[2]);
const assets = resolve(process.argv[2]);
const base = join(record, 'isolated');
const output = join(record, 'artifacts');
await mkdir(base, { recursive: true });
await mkdir(output, { recursive: true });
const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
socket.close();
await once(socket, 'close');
const address = 'http://127.0.0.1:' + port;
const bundled = process.argv[3] === '--launcher';
const command = bundled ? assets : 'backend/.venv/bin/python';
const args = bundled ? ['--port', String(port)]
  : ['-I', '-B', 'scripts/preview_web.py', '--assets', assets, '--port', String(port)];
const env = {
  HOME: base, LANG: 'zh_CN.UTF-8', PATH: '/usr/bin:/bin', ENV_FILE: join(base, 'ignore.env'), LLM_PROVIDER: 'openai',
  DATABASE_URL: 'sqlite+aiosqlite:///' + join(base, 'incorrect.db'), MODEL_SETTINGS_PATH: join(base, 'wrong.json'),
  UPDATE_PLATFORM: 'mac', DEEPSEEK_API_KEY: 'synthetic-disabled', OPENAI_API_KEY: 'synthetic-disabled',
  OPENAI_BASE_URL: 'http://127.0.0.1:9/disabled',
};
const browser = await chromium.launch({ args: ['--enable-gpu', '--use-angle=metal', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 }, baseURL: address, serviceWorkers: 'block',
  recordVideo: { size: { width: 1400, height: 950 }, dir: record } });
const outside = [], errors = [], generated = [];
await ctx.route('**/*', route => {
  const endpoint = new URL(route.request().url());
  if (endpoint.origin === address) return route.continue();
  outside.push(endpoint.protocol);
  return route.abort();
});
const page = await ctx.newPage();
const film = page.video();
page.setDefaultTimeout(10000);
page.on('pageerror', e => errors.push(e.message.slice(0, 100)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 145)); });
page.on('request', r => {
  if (r.method() === 'POST' && r.url().includes('/messages?stream=')) generated.push(r.postDataJSON().figures);
});
const button = (root, name) => root.getByRole('button', { name, exact: true });
const { start, send, figure, ready } = ui({ page, expect, button });
const startEngine = () => spawn(command, args, { env, stdio: ['ignore', 'inherit', 'inherit'] });
let proc;
async function launch() {
  assert.equal(proc, undefined);
  proc = startEngine();
  for (let i = 0; i < 200; i++) {
    if (proc.exitCode !== null) throw new Error('预览服务异常退出');
    const health = await fetch(address + '/health').catch(() => null);
    if (health?.ok) {
      assert.equal((await health.json()).llm_provider, 'fake');
      assert.ok(health.headers.get('x-mindnova-preview').startsWith('MindNova-local-figures-'));
      return;
    }
    await delay(100);
  }
  throw new Error('预览服务没有就绪');
}
async function end() {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    const closing = once(proc, 'exit');
    proc.kill('SIGTERM');
    const alarm = setTimeout(() => proc?.kill('SIGKILL'), 9000);
    const [code, signal] = await closing;
    clearTimeout(alarm);
    assert.ok(code === 0 || signal === 'SIGTERM');
  }
  proc = undefined;
}
const shot = async label => {
  await page.screenshot({ path: join(output, label + '.png') });
  console.log('✓', label);
};
try {
  await launch();
  const again = startEngine();
  assert.equal((await once(again, 'exit'))[0], 0);
  const front = await fetch(address);
  assert.ok(front.ok);
  const policy = front.headers.get('content-security-policy');
  assert.ok(policy.includes("frame-ancestors 'none'") && policy.includes('worker-src blob:') && !policy.includes('unsafe-eval'));
  for (const headers of [{ Origin: 'https://example.invalid' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
    const r = await fetch(address + '/api/v1/regions', { headers });
    assert.equal(r.status, 403);
  }
  assert.equal((await fetch(address + '/docs')).status, 403);
  assert.deepEqual((await (await fetch(address + '/api/v1/regions')).json()).regions, []);
  console.log('✓ 单实例、空预览库、来源核对、内容策略与隔离设置。');
  await page.goto('/');
  await start('本机网页 · 图示体验');
  await send('请演示梯度下降与学习率变化');
  await ready('gradient');
  await button(figure, '问这张图').click();
  await send('把学习率调大十倍');
  await ready('gradient');
  await expect(figure.getByLabel('学习率 η数值')).toHaveValue('2');
  await shot('01 追问学习率');
  await send('请演示三维太阳系与轨道时间');
  await ready('solar');
  await button(figure, '全屏查看').click();
  await button(figure, '播放').click();
  await page.waitForTimeout(880);
  await button(figure, '暂停').click();
  await shot('02 网页全屏轨道');
  await button(figure, '退出全屏').click();
  await send('自定义交互图示，画相位花环');
  await ready('custom');
  await button(figure, '单步').click();
  await button(figure, '保存版本').click();
  await expect(figure).toHaveAttribute('data-version', '2');
  await shot('03 本机自定义画布');
  const download = page.waitForEvent('download');
  await button(figure, '导出交互图').click();
  const file = join(output, 'custom.html');
  await (await download).saveAs(file);
  assert.ok((await readFile(file, 'utf8')).includes('Content-Security-Policy'));
  await page.goto('about:blank');
  await end();
  const db = join(base, 'Library', 'Application Support', 'MindNova 图示网页预览', 'preview.db');
  assert.ok((await stat(db)).size > 0);
  assert.equal((await stat(db)).mode & 0o077, 0);
  for (const file of ['.deepmind-query', 'incorrect.db', 'wrong.json']) {
    await assert.rejects(stat(join(base, file)), { code: 'ENOENT' });
  }
  await launch();
  await page.goto('/');
  await ready('custom');
  await expect(figure.getByLabel('演示进度')).toHaveValue('1');
  await expect(figure).toHaveAttribute('data-version', '2');
  await shot('04 服务重启后恢复原进度');
  assert.equal(generated.length, 4);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log('✓ 临时目录只写预览库，4 次合成问答，无外发、错误和重启时模型调用。');
} catch (e) {
  console.error(e.stack?.slice(0, 750), errors);
  await shot('中断处').catch(() => {});
  process.exitCode = 1;
} finally {
  await ctx.close();
  await film.saveAs(join(record, '图示网页.webm'));
  await film.delete();
  await browser.close();
  await end();
}
