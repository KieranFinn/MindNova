// 浏览器驱动。标准输入一行一个请求，标准输出一行一个回应；日志走标准错误，不混进来。
// 只做登记过的动作，不接受任意脚本。真实的鼠标、键盘和选区，和人手操作一样。
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { graph } from './ui_graph.mjs';
import { knowledge } from './ui_knowledge.mjs';
import { stress } from './stress_ui.mjs';
import { talk } from './ui_talk.mjs';

const { chromium } = createRequire(new URL('../../frontend/package.json', import.meta.url))('@playwright/test');
const ACTS = { ...talk, ...graph, ...knowledge, ...stress };
const API = '/api/v1';
const LOCAL = new Set(['127.0.0.1', 'localhost', '']);

class Window {
  constructor(page) {
    this.page = page;
    this.errors = [];
    this.outside = [];
    this.pending = new Set();
    this.lastRequest = 0;
    const done = (request) => {
      if (this.pending.delete(request)) this.lastRequest = Date.now();
    };
    page.on('requestfinished', done);
    page.on('requestfailed', done);
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const url = message.location().url;
      const endpoint = url && URL.canParse(url) ? new URL(url).pathname : '';
      this.errors.push(message.text() + (endpoint.startsWith(API + '/') ? ' ' + endpoint : ''));
    });
    page.on('pageerror', (error) => this.errors.push(String(error)));
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (LOCAL.has(url.hostname) && url.pathname.startsWith(API + '/')) this.pending.add(request);
      if (/^https?:$/.test(url.protocol) && !LOCAL.has(url.hostname)) this.outside.push(url.origin);
    });
  }

  /** 做一个动作，等它引起的那次请求有了回应。对的是方法和地址，不是“最后一个请求”。 */
  async saved(method, path, act) {
    const wanted = (item) => item.request().method() === method && path.test(new URL(item.url()).pathname.replace(API, ''));
    const waiting = this.page.waitForResponse(wanted);
    waiting.catch(() => undefined); // 动作自己先失败时，别再多报一个没人接的错
    await act();
    const response = await waiting;
    // 后台没答应：照实报上去，该不该拒绝由案例说
    if (response.status() >= 400) throw new Error(`REFUSED ${response.status()} ${await response.text()}`);
    const sent = response.request().postData();
    const json = (response.headers()['content-type'] ?? '').includes('json');
    return { status: response.status(), sent: sent ? JSON.parse(sent) : null, body: json ? await response.json() : null, response };
  }

  /** 等一样东西停稳：连着两次量到的位置一样。动画没走完就去点，会点空。 */
  async still(locator) {
    let before = null;
    for (let tries = 0; tries < 60; tries += 1) {
      const now = await locator.boundingBox();
      if (now && before && Math.abs(now.x - before.x) < 0.5 && Math.abs(now.y - before.y) < 0.5) return now;
      before = now;
      await this.page.waitForTimeout(60);
    }
    throw new Error('一直没有停稳');
  }

  async until(what, test) {
    for (let tries = 0; tries < 100; tries += 1) {
      if (await test()) return;
      await this.page.waitForTimeout(50);
    }
    throw new Error(`等不到：${what}`);
  }

  /** 现在页面上看得见的样子，交给外面核对。 */
  async look() {
    return this.page.evaluate(() => {
      const text = (element) => element?.textContent?.trim() ?? '';
      const all = (selector) => [...document.querySelectorAll(selector)];
      const graphs = all('.graph-section .react-flow__node:not(.leaving)');
      const parked = all('.graph-section .free-shelf .shelf-item');
      return {
        title: text(document.querySelector('.breadcrumbs button.current')),
        welcome: !!document.querySelector('.welcome-content textarea#first-question'),
        collapsed: document.querySelector('.region-switch')?.getAttribute('aria-expanded') === 'false',
        path: all('.breadcrumbs button').map(text),
        tree: all('[data-testid^="tree-node-"]:not(.leaving)').map((row) => ({
          id: row.dataset.testid.replace('tree-node-', ''), title: text(row.querySelector('.tree-select')), virtual: row.classList.contains('virtual'),
        })),
        // 右边开着知识或报告时没有图谱，和“图谱是空的”不是一回事
        graph: !document.querySelector('.graph-section') ? null : [...graphs, ...parked].map((node) => ({
          id: node.dataset.id ?? node.dataset.spaceNode, title: text(node.querySelector('strong')), virtual: node.classList.contains('virtual'),
        })),
        messages: all('.message[data-message-id]').map((item) => ({ id: item.dataset.messageId, status: item.dataset.status, user: item.classList.contains('user') })),
        regions: all('[data-testid^="region-"]:not(.leaving)').map((row) => ({ id: row.dataset.testid.replace('region-', ''), name: text(row.querySelector('.region-name')), active: row.classList.contains('active') })),
        capsules: all('.capsule-row:not(.leaving)').map((row) => ({ id: row.dataset.flip, title: text(row.querySelector('.capsule-title')) })),
        highlighted: document.querySelector('.message.highlighted')?.dataset.messageId ?? null,
        streaming: all('.message.streaming, .streaming').length > 0,
        alerts: all('[role="alert"]').map(text),
        dialogs: all('dialog[open]:not(.leaving)').map((item) => item.getAttribute('aria-label') ?? text(item.querySelector('h2'))),
        composer: document.querySelector('.composer textarea')?.value ?? null,
        ghost: document.querySelector('.composer textarea.question-preview')?.placeholder ?? null,
      };
    });
  }

  /** 完整核对区域时短暂展开并复原。普通 look 不改焦点或面板，弹窗盖住时也不碰底下的控件。 */
  async inspectRegions() {
    const before = await this.look();
    if (!before.collapsed || before.dialogs.length) return before;
    const toggle = this.page.locator('.region-switch');
    if (!await toggle.isVisible() || await toggle.evaluate(e => !!e.closest('[inert]'))) return before;
    await toggle.click();
    try {
      await this.until('展开区域列表', async () => await toggle.getAttribute('aria-expanded') === 'true');
      return { ...before, expandedRegions: (await this.look()).regions };
    } finally {
      if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click();
    }
  }
}

let browser;
const windows = new Map();

const METHODS = {
  async open({ window = 'main', url, width = 1440, height = 960, touch = false, seconds = 15 }) {
    browser ??= await chromium.launch({
      executablePath: process.env.MINDNOVA_CHROMIUM || undefined,
      // 页面也一步都出不去：除了本机，什么名字都解析不到
      args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost'],
    });
    const video = process.env.MINDNOVA_VIDEO;
    const context = await browser.newContext({
      viewport: { width, height }, hasTouch: touch, isMobile: touch, baseURL: url,
      recordVideo: video ? { dir: video, size: { width, height } } : undefined,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(seconds * 1000);
    windows.set(window, new Window(page));
    await page.goto('/');
    await page.locator('.left-sidebar').waitFor({ state: 'attached' });
    return { browser: browser.version() };
  },
  async act({ window = 'main', type, target, input }) {
    const run = ACTS[type];
    if (!run) throw new Error(`没有登记过这个动作：${type}`);
    return (await run(windows.get(window), input ?? {}, target)) ?? {};
  },
  look: ({ window = 'main' }) => windows.get(window).look(),
  inspectRegions: ({ window = 'main' }) => windows.get(window).inspectRegions(),
  async beforeRestart() {
    // 正常重开先让提示检查（850 ms）与空闲灵感（1600 ms）读完，再停引擎。
    // 故障中断案例仍由各自的注入点触发，所有控制台错误照常上报。
    const start = Date.now();
    await Promise.all([...windows.values()].map(ui => ui.until('本机请求结束', () =>
      !ui.pending.size && Date.now() - start >= 1850 && Date.now() - ui.lastRequest >= 350)));
    return {};
  },
  async shot({ window = 'main', path }) {
    await windows.get(window).page.screenshot({ path });
    return { path };
  },
  problems({ window = 'main' }) {
    const { errors, outside } = windows.get(window);
    return { errors: errors.splice(0), outside: outside.splice(0) };
  },
  supports: () => ({ acts: Object.keys(ACTS) }),
  async close() {
    for (const [key, { page }] of windows) {
      const recording = page.video();
      await page.context().close();
      if (recording) {
        const safe = key.replace(/[^A-Za-z0-9_-]/g, '_');
        await recording.saveAs(`${process.env.MINDNOVA_VIDEO}/${safe}.webm`);
        await recording.delete();
      }
    }
    await browser?.close();
    return {};
  },
};

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const { id, method, params } = JSON.parse(line);
  try {
    if (!METHODS[method]) throw new Error(`没有这个方法：${method}`);
    process.stdout.write(`${JSON.stringify({ id, ok: true, result: await METHODS[method](params ?? {}) })}\n`);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ id, ok: false, error: String(error?.message ?? error).split('\n').slice(0, 12).join('\n') })}\n`);
  }
  if (method === 'close') process.exit(0);
}
