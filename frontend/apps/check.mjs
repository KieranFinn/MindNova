// 在真正的 Windows / 安卓应用里从头走到尾。连的是装好的应用自己的窗口，不是浏览器。
//   node apps/check.mjs windows <应用.exe> <放截图的文件夹>
//   node apps/check.mjs android <应用.apk> <放截图的文件夹>
import { _android, chromium, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

const [platform, target, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const PACKAGE = 'io.github.kieranfinn.deepmindquery';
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

const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', maxBuffer: 1 << 26 });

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
  if (process.env.CI) rmSync(data, { recursive: true, force: true });
  const app = spawn(target, { env: { ...process.env, DMQ_BROWSER_ARGUMENTS: '--remote-debugging-port=9333', UPDATE_URL: 'http://127.0.0.1:9/' } });
  const browser = await until('窗口', () => chromium.connectOverCDP('http://127.0.0.1:9333'));
  const page = await until('页面', () => browser.contexts()[0].pages().find((item) => item.url().includes('deepmind-query')));
  const saveBackup = () => {
    rmSync(file, { force: true });
    return typeFile(() => until('备份文件', () => existsSync(file) && statSync(file).size > 10_000, 20_000));
  };
  return { page, saveBackup, openBackup: () => typeFile(() => sleep(1500)), close: async () => {
    execFileSync('powershell', ['-c', `(Get-Process -Id ${app.pid}).CloseMainWindow()`]);
    await until('应用退出', () => app.exitCode !== null, 15_000);
    const left = execFileSync('powershell', ['-c', '@(Get-Process python -ErrorAction Ignore | Where-Object Path -like "*MindNova*").Count'], { encoding: 'utf8' }).trim();
    if (left !== '0') throw new Error(`退出后还留着 ${left} 个引擎`);
  } };
}

/** 在屏幕上找到一个系统控件，点它的正中间。 */
async function tapOnScreen(mark) {
  const bounds = await until(`屏幕上的 ${mark}`, () => {
    adb('shell', 'uiautomator', 'dump', '/data/local/tmp/ui.xml');
    const node = adb('shell', 'cat', '/data/local/tmp/ui.xml').split('<node ').find((item) => mark.test(item));
    return node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  }, 30_000);
  const [left, top, right, bottom] = bounds.slice(1).map(Number);
  adb('shell', 'input', 'tap', String((left + right) / 2 | 0), String((top + bottom) / 2 | 0));
}

/** 按键只送给最前面的窗口。模拟器慢时，系统自带的应用会弹“没有响应”挡在前面，结束它；是我们自己没响应就算没过。 */
async function inFront() {
  const windows = adb('shell', 'dumpsys', 'window').match(/mCurrentFocus=.*/g) ?? [];
  if (windows.some((line) => line.includes(`${PACKAGE}/`))) return true;
  const stuck = windows.join('\n').match(/Application Not Responding: ([\w.]+)/)?.[1];
  if (stuck && stuck !== PACKAGE) {
    console.log(`  ${stuck} 没有响应，挡在前面，结束它`);
    adb('shell', 'am', 'force-stop', stuck); // 程序没了，它的弹窗也跟着消失
  }
  throw new Error(`最前面是 ${windows.join('；')}`);
}

async function openAndroid() {
  // 模拟器慢的时候系统会弹“没有响应”，它会抢走后面按的返回键
  adb('shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1');
  adb('install', '-r', target);
  adb('shell', 'pm', 'clear', PACKAGE);
  adb('shell', 'am', 'start', '-W', '-n', `${PACKAGE}/local.deepmind.query.MainActivity`);
  const connect = async () => {
    const [found] = await _android.devices();
    found.setDefaultTimeout(60_000);
    return { device: found, view: await found.webView({ pkg: PACKAGE }) };
  };
  const { device, view } = await connect().catch((error) => {
    // 应用自己没打开或崩了，就是真的没过；应用好好的，只是调试工具没连上，才再连一次
    const crash = adb('logcat', '-d', '-b', 'crash');
    const front = adb('shell', 'dumpsys', 'window').match(/mCurrentFocus=.*/)?.[0] ?? '';
    if (crash.includes(PACKAGE) || !front.includes(PACKAGE)) throw new Error(`${error.message}\n${front}\n${crash.slice(-1500)}`);
    console.log('应用已经打开，调试工具没连上，再连一次');
    return connect();
  });
  // 系统的选文件界面不是网页，要按它自己的按钮
  const saveBackup = async () => {
    await tapOnScreen(/resource-id="android:id\/button1"/);
    await sleep(3000);
  };
  const openBackup = async () => {
    await tapOnScreen(/text="MindNova 备份[^"]*\.db"/);
    await sleep(3000);
  };
  return { page: await view.page(), saveBackup, openBackup, close: async () => { adb('shell', 'am', 'force-stop', PACKAGE); await device.close(); } };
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
const { page, close, saveBackup, openBackup } = await (phone ? openAndroid() : openWindows()).catch((error) => {
  console.log(`✗ 应用没打开：${error.message}`);
  report(error);
  process.exit(1);
});
page.setDefaultTimeout(30_000);
const soon = expect.configure({ timeout: 30_000 });
const problems = [];
page.on('pageerror', (error) => problems.push(error.message));
page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()); });

const picture = async (name) => {
  if (!phone) return page.screenshot({ path: path.join(out, `${name}.png`) });
  adb('shell', 'screencap', '-p', '/data/local/tmp/shot.png');
  return adb('pull', '/data/local/tmp/shot.png', path.join(out, `${name}.png`));
};
const answers = page.locator('.message.assistant[data-status="completed"]');
const box = page.getByRole('textbox', { name: '输入消息' });
const send = async (text) => {
  const before = await answers.count();
  await box.fill(text);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await soon(answers).toHaveCount(before + 1);
};
const press = (name) => page.getByRole('button', { name, exact: true }).click();
// 窗口窄的时候左右两栏收成抽屉，要先打开
const drawer = async (name) => {
  const side = name.includes('区域栏') ? '.left-sidebar' : '.right-sidebar';
  if (name.startsWith('打开') && await page.locator(`${side}.drawer-open`).count()) return;
  const button = page.getByRole('button', { name, exact: true });
  if (await button.isVisible()) await button.click();
};

try {
  await step('打开就能用，界面和引擎接上了', async () => {
    await soon(page.locator('html')).toHaveAttribute('data-shell', platform);
    if (phone) await page.getByRole('button', { name: /创建第一个研究区域|打开区域栏/ }).first().click();
    await soon(page.getByRole('textbox', { name: '区域名称' })).toBeVisible();
    if (!(await page.evaluate(() => isSecureContext))) throw new Error('页面不是安全环境');
  });
  await step('新建区域、提问，回答一段一段出来', async () => {
    await page.getByRole('textbox', { name: '区域名称' }).fill('光合作用');
    await press('创建区域');
    await soon(page.locator('.breadcrumbs .current')).toHaveText('光合作用');
    await page.evaluate(() => {
      window.lengths = new Set();
      new MutationObserver(() => {
        const now = document.querySelector('.streaming .markdown')?.textContent.length;
        if (now) window.lengths.add(now);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    // 回答要够长：慢的机器会把挨得近的几次更新合成一次画出来
    await send(`能量去哪了？${'再说细一点。'.repeat(300)}`);
    const steps = await page.evaluate(() => window.lengths.size);
    if (steps < 4) throw new Error(`应该逐段出现，只看到 ${steps} 次变化`);
  });
  await step('公式和代码', async () => {
    await send('\\(E=mc^2\\)\n\n```python\ndef f(x):\n    return x\n```');
    await soon(answers.last().locator('.katex')).toHaveCount(1);
    await soon(answers.last().locator('.hljs-keyword').first()).toHaveText('def');
    await picture('对话');
  });
  await step('停下来，半截还在，重新生成不重复提问', async () => {
    // 离线回答和问题一样长；太短的话，慢的机器上还没按到“停止”就写完了
    await box.fill(`长问题${'再长一点'.repeat(1000)}`);
    await press('发送');
    await soon(page.locator('.streaming .markdown')).toContainText('离线回答');
    await press('停止');
    await soon(page.locator('.message.assistant[data-status="interrupted"]')).toContainText('离线回答');
    await press('重新生成');
    await soon(answers).toHaveCount(3);
    await soon(page.locator('.message.user')).toHaveCount(3);
  });
  await step('分支、图谱和报告', async () => {
    await answers.first().getByRole('button', { name: '从这里分支' }).click();
    await page.getByRole('textbox', { name: '分支标题' }).fill('光反应');
    await press('创建分支');
    await soon(page.locator('.breadcrumbs .current')).toHaveText('光反应');
    await send('光反应在哪里发生？');
    await soon(answers.last().locator('.receipt')).toContainText('来源路径 2 条消息');
    await drawer('打开探索工具');
    await soon(page.locator('.react-flow__node')).toHaveCount(2);
    await picture('图谱');
    await press('报告');
    await press('生成区域报告');
    await soon(page.getByTestId('bigbang-report')).toBeVisible();
    await picture('报告');
    await drawer('关闭探索工具');
  });
  if (phone) {
    await step('返回键：先收起盖着的，再回父节点', async () => {
      // 键盘开着时，返回键按系统的规矩先收键盘
      await page.evaluate(() => document.activeElement?.blur());
      await until('键盘收起', () => adb('shell', 'dumpsys', 'input_method').includes('mInputShown=false'), 15_000);
      await until('应用在最前面', inFront, 30_000);
      await press('打开区域栏');
      await soon(page.locator('.left-sidebar')).toHaveClass(/drawer-open/);
      adb('shell', 'input', 'keyevent', 'BACK');
      await soon(page.locator('.left-sidebar')).not.toHaveClass(/drawer-open/);
      adb('shell', 'input', 'keyevent', 'BACK');
      await soon(page.locator('.breadcrumbs .current')).toHaveText('光合作用');
    });
    await step('转屏后还在原处', async () => {
      adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0');
      adb('shell', 'settings', 'put', 'system', 'user_rotation', '1');
      await soon.poll(() => page.evaluate(() => innerWidth > innerHeight)).toBe(true);
      await soon(answers).toHaveCount(3);
      await picture('横屏');
      adb('shell', 'settings', 'put', 'system', 'user_rotation', '0');
      await soon.poll(() => page.evaluate(() => innerWidth < innerHeight)).toBe(true);
    });
  }
  await step('连外面的服务：加密连接正常，错误说得清楚', async () => {
    await drawer('打开区域栏');
    await page.getByRole('button', { name: /^设置/ }).click();
    const dialog = page.getByRole('dialog', { name: '设置' });
    await dialog.getByText('接入真正的模型', { exact: true }).click();
    await dialog.getByLabel('API 密钥').fill('not-a-real-key');
    await dialog.getByRole('button', { name: '测试连接' }).click();
    await soon(dialog.getByRole('status')).toContainText('密钥无效');
    await dialog.getByText('工坊').click();
    await picture('设置');
    await dialog.getByText('明亮').click();
    await soon(dialog.getByRole('button', { name: '备份对话…' })).toBeVisible();
  });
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
    await press('备份对话…');
    await saveBackup();
    await page.keyboard.press('Escape');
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
    await press('从备份恢复…');
    await openBackup();
    await soon(names.filter({ hasText: '光合作用' })).toHaveCount(1);
    await soon(names.filter({ hasText: '备份之后建的' })).toHaveCount(0);
  });
  await step('整个过程没有报错', async () => { if (problems.length) throw new Error(problems.join('\n')); });
  await step('退出后不留下东西', close);
  console.log('应用检查全部通过');
  process.exit(0);
} catch (error) {
  console.log(`✗ ${error.message}\n${problems.join('\n')}`);
  report(error);
  await picture('失败').catch(() => undefined);
  console.log(await page.evaluate(() => document.body.innerText.slice(-600)).catch(() => '读不到页面'));
  process.exit(1);
}
