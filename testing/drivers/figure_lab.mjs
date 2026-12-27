import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';

const { chromium, expect } = createRequire(new URL('../../frontend/package.json', import.meta.url))('@playwright/test');
const root = process.env.FIGURE_DIR;
const local = process.env.FIGURE_URL;
const opts = JSON.parse(process.env.FIGURE_OPTIONS);
assert.equal(new URL(local).hostname, '127.0.0.1');
const stress = ['stress', 'mobile'].includes(opts.case), touch = ['mobile', 'functional'].includes(opts.case);
const bridge = promisify(execFile);
const evidence = join(root, 'artifacts');
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    ...(opts.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--enable-gpu', '--use-angle=metal'])],
});
const size = opts.case === 'mobile' ? { width: 390, height: 844 }
  : touch ? { width: 1280, height: 920 } : { width: 1440, height: 960 };
const context = await browser.newContext({ viewport: size, baseURL: local, locale: 'zh-CN', deviceScaleFactor: touch ? 2 : 1,
  isMobile: touch, hasTouch: touch, recordVideo: { dir: root, size }, serviceWorkers: 'block' });
const outside = [], errors = [], calls = [];
await context.route('**/*', route => {
  const url = new URL(route.request().url());
  if (url.origin === local) return route.continue();
  outside.push(url.protocol);
  return route.abort();
});
const page = await context.newPage();
const video = page.video();
page.setDefaultTimeout(18000);
page.on('pageerror', e => errors.push(e.name + ' ' + e.message.slice(0, 110)));
page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text().slice(0, 132)); });
page.on('request', req => {
  const url = new URL(req.url());
  if (url.pathname.endsWith('/messages') && req.method() === 'POST') calls.push(Date.now());
});
const inspector = await context.newCDPSession(page);
const processInfo = await browser.newBrowserCDPSession();
const name = (await processInfo.send('SystemInfo.getInfo')).gpu.auxAttributes.glRenderer;
const report = { opts, renderer: name, size, chromium: browser.version(), errors, outside, calls,
  samples: [], stages: [], captures: [], counts: {}, start: Date.now() };
console.log('渲染设备', name, '界面', size.width, '×', size.height);
const button = (within, label) => within.getByRole('button', { name: label, exact: true });
const save = async () => writeFile(join(root, 'measurements.json'), JSON.stringify(report, null, 1));
const shot = async name => {
  report.captures.push([Date.now(), name]);
  await page.screenshot({ path: join(evidence, name + '.png') });
  console.log('✓', name);
};
async function measure(label, run) {
  const stage = { label, start: Date.now() };
  report.stages.push(stage);
  try { return await run(); }
  finally { stage.end = Date.now(); await save(); }
}
let collecting = false;
async function sample(source = 'during') {
  if (collecting && source === 'during') return;
  collecting = true;
  try {
    const [mem, dom, procs] = await Promise.all([inspector.send('Runtime.getHeapUsage'),
      inspector.send('Memory.getDOMCounters'), processInfo.send('SystemInfo.getProcessInfo')]);
    const row = { at: Date.now(), source, heap: mem.usedSize, buffers: mem.backingStorageSize, nodes: dom.nodes, listeners: dom.jsEventListeners };
    report.samples.push(row);
    if (process.platform === 'darwin') {
      const types = new Map(procs.processInfo.map(({ id, type }) => [id, type]));
      const output = await bridge('/bin/ps', ['-p', [...types.keys()].join(','), '-o', 'pid=,rss=']);
      for (const line of output.stdout.trim().split('\n')) {
        const [pid, rss] = line.trim().split(/\s+/).map(Number);
        const key = types.get(pid) + 'RSS';
        if (types.has(pid)) row[key] = (row[key] ?? 0) + rss * 1024;
      }
    }
  } catch (error) {
    if (!report.sampleProblem) report.sampleProblem = String(error).slice(0, 100);
  } finally { collecting = false; }
}
async function collect(label) {
  await inspector.send('HeapProfiler.collectGarbage');
  await page.waitForTimeout(110);
  await sample(label);
}
const timer = setInterval(() => sample(), 450);
const data = { local, opts, page, report, browser, context, inspector, expect, measure, collect, save, shot, button, sample, calls, errors };
try {
  await measure('空白基线', () => page.waitForTimeout(1200));
  if (stress) await (await import('./figure_stress.mjs')).run(data);
  else if (opts.case === 'latency') await (await import('./figure_latency.mjs')).run(data);
  else await (await import('./figure_checks.mjs')).run(data);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  assert.ok(report.samples.some(r => r.heap > 0));
  console.log('✓ 采样', report.samples.length, '次，未捕获异常和外部请求均为零');
} catch (error) {
  console.error('未通过', error.stack?.slice(0, 800));
  await shot('核对中断处').catch(() => {});
  process.exitCode = 1;
} finally {
  clearInterval(timer);
  report.end = Date.now();
  await save();
  await context.close();
  await video.saveAs(join(root, opts.case + '.webm'));
  await video.delete();
  await browser.close();
}
