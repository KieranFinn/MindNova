// 在真正的 Windows / 安卓应用里从头走到尾。连的是装好的应用自己的窗口，不是浏览器。
//   node apps/check.mjs windows <应用.exe> <放截图的文件夹>
//   ANDROID_SERIAL=emulator-5554 node apps/check.mjs android <调试包.apk> <放截图的文件夹>
// 安卓只使用空白模拟器，退出时卸载本次测试包。动态分配的本机端口仅用于 WebView 和合成服务。
// 如需固定端口，分别设置 MINDNOVA_ANDROID_WEBVIEW_PORT 和 MINDNOVA_ANDROID_MODEL_PORT。
import { openAndroid } from './android-device.mjs';
import { startModel, exampleKey, modelName, streamProbe } from './android-model.mjs';
import { appReport } from './android-report.mjs';
import { chromium, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

const [platform, target, out] = process.argv.slice(2);
if (!['windows', 'android'].includes(platform) || !target || !out || !statSync(target).isFile()) {
  throw Error('请指定平台、应用文件和截图目录');
}
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

async function until(what, ready, limit = 60_000) {
  const end = Date.now() + limit;
  let reason = '';
  for (;;) {
    const found = await Promise.resolve().then(ready).catch((error) => { reason = error.message; });
    if (found) return found;
    if (Date.now() > end) throw new Error(`等不到：${what} ${reason}`);
    await sleep(300);
  }
}

/** Windows 的选文件窗口：输入路径，按回车。之后的提示框再按一次回车。 */
const file = path.join(path.resolve(out), 'backup.db');
const keys = (text) => execFileSync('powershell', ['-c', `(New-Object -ComObject WScript.Shell).SendKeys('${text}')`]);
async function typeFile(done) {
  await sleep(2500);
  keys(`${file}{ENTER}`);
  await done();
  await sleep(1500);
  keys('{ENTER}');
}

async function openWindows() {
  const data = path.join(process.env.USERPROFILE, '.deepmind-query');
  if (existsSync(data)) throw new Error('请使用空白 Windows 测试账户。已保留此账户的全部 MindNova 数据。');
  const app = spawn(target, { env: { ...process.env, DMQ_BROWSER_ARGUMENTS: '--remote-debugging-port=9333', UPDATE_URL: 'http://127.0.0.1:9/' } });
  const browser = await until('窗口', () => chromium.connectOverCDP('http://127.0.0.1:9333'));
  const page = await until('页面', () => browser.contexts()[0].pages().find((item) => item.url().includes('deepmind-query')));
  const saveBackup = () => {
    rmSync(file, { force: true });
    return typeFile(() => until('备份文件', () => existsSync(file) && statSync(file).size > 10_000, 20_000));
  };
  return { page, back: () => page.keyboard.press('Escape'), saveBackup, openBackup: () => typeFile(() => sleep(1500)), close: async () => {
    execFileSync('powershell', ['-c', `(Get-Process -Id ${app.pid}).CloseMainWindow()`]);
    await until('应用退出', () => app.exitCode !== null, 15_000);
    const left = execFileSync('powershell', ['-c', '@(Get-Process python -ErrorAction Ignore | Where-Object Path -like "*MindNova*").Count'], { encoding: 'utf8' }).trim();
    if (left !== '0') throw new Error(`退出后还留着 ${left} 个引擎`);
  } };
}

let current = '打开应用';
/** 在 GitHub 上直接显示在结果页，不用翻日志。 */
const report = (error) => {
  if (process.env.CI) console.log(`::error title=${current}::${error.message.replace(/\x1b\[[0-9;]*m/g, '').slice(0, 900).replace(/\n/g, '%0A')}`);
};

async function step(name, work) {
  const start = Date.now();
  current = name;
  await work();
  console.log(`✓ ${name}（${Date.now() - start} 毫秒）`);
}

const phone = platform === 'android';
const device = await (phone ? openAndroid(target) : openWindows()).catch((error) => {
  console.log(`✗ 应用没打开：${error.message}`);
  report(error);
  process.exit(1);
});
const { page, close, saveBackup, openBackup } = device;
page.setDefaultTimeout(30_000);
const soon = expect.configure({ timeout: 30_000 });
const problems = [];
page.on('pageerror', (error) => problems.push(error.message));
page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });

const picture = async (name) => {
  const file = path.join(out, name + '.png');
  return phone ? device.picture(file) : page.screenshot({ path: file });
};
const answers = page.locator('.message.assistant[data-status="completed"]');
const box = page.getByRole('textbox', { name: '输入消息' });
// 系统键盘会异步改变 WebView 高度。真实点按前等落点稳定，切勿重试一次可能已发送的提问。
async function press(name) {
  const button = page.getByRole('button', { name, exact: true });
  if (phone && ['发送', '创建分支', '创建区域'].includes(name)) {
    if (name === '发送') await box.blur();
    else await page.locator('input:focus, textarea:focus').evaluateAll(inputs => inputs.forEach(el => el.blur()));
    await soon(button).toBeEnabled();
    await button.evaluate(element => new Promise((resolve, reject) => {
      let position = '', start = performance.now(), since = start;
      function check() {
        if (!element.isConnected || performance.now() - start > 6000) return reject(Error('输入栏没有稳定'));
        const { x, y, width, height } = element.getBoundingClientRect();
        const next = [innerHeight, visualViewport?.height, visualViewport?.offsetTop, x, y, width, height].join('/');
        if (next !== position) { position = next; since = performance.now(); }
        if (performance.now() - since > 420) resolve(true);
        else requestAnimationFrame(check);
      }
      check();
    }));
  }
  await button.click();
}
const send = async (text) => {
  const before = await answers.count();
  await box.fill(text);
  await press('发送');
  await soon(answers).toHaveCount(before + 1);
};
// 窗口窄的时候左右两栏收成抽屉，要先打开
const drawer = async (name) => {
  const side = name.includes('区域栏') ? '.left-sidebar' : '.right-sidebar';
  const panel = page.locator(side);
  const opening = name.startsWith('打开');
  // 退场期间仍在屏幕上的抽屉已不可操作。依据当前布局决定是否需要打开。
  await soon(panel).not.toHaveClass(/drawer-closing/);
  if (await panel.evaluate(el => getComputedStyle(el).position !== 'fixed')) return;
  if (await panel.evaluate(el => el.classList.contains('drawer-open')) !== opening) await press(name);
  if (opening) {
    await soon(panel).toHaveClass(/drawer-open/);
    // 外层抽屉仍在移动时，WebView 可能将首次点击送到按钮原来的位置。
    await soon.poll(() => panel.evaluate(el => el.getAnimations().some(a =>
      a.pending || a.playState === 'running'))).toBe(false);
  } else await soon(panel).not.toHaveClass(/drawer-open/);
};

const markdownText = '先读 $x^2$。\n\n```js\nconst row = "' + 'a'.repeat(280) + '";\n```\n\n'
      + '**追加说明**\n\n- 分析输入\n- 检查输出\n\n'.repeat(60) + '最后一段';
const mathText = '\\(E=mc^2\\)\n\n```python\ndef f(x):\n    return x\n```';
const longText = '长问题' + '再长一点'.repeat(1000);
const branchText = '光反应在哪里发生？';
let probe;
try {
  await step('打开应用并连接隔离服务', async () => {
    await soon(page.locator('html')).toHaveAttribute('data-shell', platform);
    if (phone) {
      const form = page.getByRole('region', { name: '连接模型' });
      await soon(form).toBeVisible();
      await soon(form.getByText('离线演示')).toHaveCount(0);
      await picture('首次连接');
      probe = await startModel([markdownText, mathText, longText, branchText]);
      device.expose(probe.port);
      await press('自定义');
      await form.getByLabel('接口地址').fill(probe.address);
      await form.getByLabel('API 密钥').fill(exampleKey);
      await form.getByLabel('模型名称').fill(streamProbe);
      await press('保存并继续');
      await soon(page.locator('.settings-model')).toHaveText(streamProbe);
      await page.getByRole('button', { name: /创建第一个研究区域|打开区域栏|选择研究区域/ }).first().click();
    }
    const input = page.getByRole('textbox', { name: '区域名称' });
    if (!await input.isVisible()) await press('＋ 新建');
    await soon(input).toBeVisible();
    if (!(await page.evaluate(() => isSecureContext))) throw new Error('页面不是安全环境');
  });
  await step('新建区域、提问，回答一段一段出来', async () => {
    await page.getByRole('textbox', { name: '区域名称' }).fill('光合作用');
    await press('创建区域');
    await soon(page.locator('.breadcrumbs .current')).toHaveText('光合作用');
    await page.evaluate(() => {
      const lengths = new Set();
      let checked;
      const observer = new MutationObserver(() => {
        const reply = document.querySelector('.streaming .markdown');
        if (!reply) return;
        lengths.add(reply.textContent.length);
        const code = reply.querySelector('pre');
        const math = reply.querySelector('.katex');
        if (!checked && code && math && reply.textContent.includes('追加说明')) {
          code.scrollLeft = 137;
          checked = { code, math, left: code.scrollLeft, first: lengths.size };
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      window.checkStream = () => {
        observer.disconnect();
        return { steps: lengths.size, retained: !!checked && checked.first < lengths.size
          && checked.left > 0 && checked.code.scrollLeft === checked.left
          && checked.code.isConnected && checked.math.isConnected };
      };
    });
    await send(markdownText);
    await soon(answers.last()).toContainText('最后一段');
    const { steps, retained } = await page.evaluate(() => window.checkStream());
    if (!retained) throw new Error('后文到达时公式或代码滚动位置丢失');
    if (steps < 4) throw new Error(`应该逐段出现，只看到 ${steps} 次变化`);
  });
  await step('公式和代码', async () => {
    await send(mathText);
    await soon(answers.last().locator('.katex')).toHaveCount(1);
    await soon(answers.last().locator('.hljs-keyword').first()).toHaveText('def');
    await picture('对话');
  });
  await step('停下来，半截还在，重新生成不重复提问', async () => {
    await box.fill(longText);
    await press('发送');
    await soon(page.locator('.streaming .markdown')).toContainText(phone ? '流式校验' : '离线回答');
    await press('停止');
    await soon(page.locator('.message.assistant[data-status="interrupted"]')).toContainText(phone ? '流式校验' : '离线回答');
    await press('重新生成');
    await soon(answers).toHaveCount(3);
    await soon(page.locator('.message.user')).toHaveCount(3);
  });
  await step('分支、来源和图谱', async () => {
    await answers.first().getByRole('button', { name: '从这里分支' }).click();
    await page.getByRole('textbox', { name: '分支标题' }).fill('光反应');
    await press('创建分支');
    await soon(page.locator('.breadcrumbs .current')).toHaveText('光反应');
    await send(branchText);
    const receipt = answers.last().locator('.receipt');
    const folded = receipt.locator('> summary .receipt-toggle');
    if (await folded.isVisible()) await folded.click();
    await soon(receipt).toContainText('来源路径 2 条消息');
    await drawer('打开探索工具');
    await soon(page.locator('.react-flow__node')).toHaveCount(2);
    await picture('图谱');
    await soon(page.locator('.tool-tabs [data-panel="report"], .insight-offer')).toHaveCount(0);
    await drawer('关闭探索工具');
  });
  if (phone) {
    await step('返回键：先收起盖着的，再回父节点', async () => {
      await drawer('打开区域栏');
      await device.back();
      await soon(page.locator('.left-sidebar')).not.toHaveClass(/drawer-open/);
      await soon(page.locator('.breadcrumbs .current')).toHaveText('光反应');
      await device.back();
      await soon(page.locator('.breadcrumbs .current')).toHaveText('光合作用');
    });
    await step('转屏后还在原处', async () => {
      device.rotate(1);
      await soon.poll(() => page.evaluate(() => innerWidth > innerHeight)).toBe(true);
      await soon(answers).toHaveCount(3);
      await picture('横屏');
      device.rotate(0);
      await soon.poll(() => page.evaluate(() => innerWidth < innerHeight)).toBe(true);
    });
  }
  await appReport({ probe, device, step, drawer, press, picture, send, soon, phone });
  if (!phone) {
    await step('快捷键', async () => {
      await page.keyboard.press('Escape');
      await soon(page.getByRole('dialog')).toHaveCount(0);
      await page.keyboard.press('Control+n');
      await soon(page.getByRole('textbox', { name: '区域名称' })).toBeFocused();
      await page.keyboard.press('Control+2');
      await soon(page.locator('.analysis-section')).toBeVisible();
      await page.keyboard.press('Control+,');
      await soon(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    });
  }
  await step('备份，再从备份恢复，都走系统自己的选文件窗口', async () => {
    if (!phone) await press('数据与版本');
    await press('导出完整备份');
    await saveBackup();
    if (phone) await press('关闭设置');
    else await page.keyboard.press('Escape');
    await soon(page.getByRole('dialog')).toHaveCount(0);
    await drawer('关闭探索工具');
    await drawer('打开区域栏');
    const names = page.locator('.region-name');
    if (!(await page.getByRole('textbox', { name: '区域名称' }).isVisible())) await press('＋ 新建');
    await page.getByRole('textbox', { name: '区域名称' }).fill('备份之后建的');
    await press('创建区域');
    await soon(names.filter({ hasText: '备份之后建的' })).toHaveCount(1);
    // 新区域打开之后侧栏会自己收起，等它收完再去打开
    await soon(page.locator('.breadcrumbs .current')).toHaveText('备份之后建的');
    await drawer('打开区域栏');
    await page.getByRole('button', { name: /^设置/ }).click();
    await press('数据与版本');
    await press('从备份恢复…');
    const reload = phone ? page.waitForEvent('domcontentloaded', {timeout: 90_000}) : null;
    // 在系统选择器打开前登记重载事件。只有引擎恢复成功才会重载 WebView。
    if (phone) {
      await Promise.all([openBackup(), reload]);
      await soon(page.locator('html')).toHaveAttribute('data-shell', 'android');
      await soon(page.locator('.settings-model')).toHaveText(modelName);
    } else await openBackup();
    await drawer('打开区域栏');
    const regions = page.getByRole('button', { name: '切换研究区域' });
    if (await regions.getAttribute('aria-expanded') === 'false') await regions.click();
    await soon(names.filter({ hasText: '电路对照' })).toHaveCount(1);
    await soon(names.filter({ hasText: '光合作用' })).toHaveCount(1);
    await soon(names.filter({ hasText: '备份之后建的' })).toHaveCount(0);
  });
  await step('整个过程没有报错', async () => { if (problems.length) throw new Error(problems.join('\n')); });
} catch (error) {
  console.log(`✗ ${error.message}\n${problems.join('\n')}`);
  report(error);
  await picture('失败').catch(() => undefined);
  if (!phone) console.log(await page.evaluate(() => document.body.innerText.slice(-600)).catch(() => '读不到页面'));
  process.exitCode = 1;
} finally {
  try { await step('退出后不留下东西', async () => {
    try { await close(); } finally { await probe?.close(); }
  }); } catch (error) {
    console.error(error.message);
    report(error);
    process.exitCode = 1;
  }
}
if (!process.exitCode) console.log('应用检查全部通过');
