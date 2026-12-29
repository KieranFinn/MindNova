/** 只接入本次明确选中的空白模拟器。不触碰已安装的应用，不清数据，不结束其他进程。 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { localPort } from './android-model.mjs';

const PACKAGE = 'io.github.kieranfinn.deepmindquery';
const ORIGIN = 'https://appassets.androidplatform.net/';
const EMULATOR = /^emulator-[1-9][0-9]{0,4}$/;
const PICKER = /com\.(?:google\.)?android\.documentsui\//;
const BACKUP = /^MindNova 备份 \d{4}-\d{2}-\d{2}\.db$/;

function callAdb(args, binary = false) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const candidate = sdk && path.join(sdk, 'platform-tools', 'adb');
  return execFileSync(candidate && existsSync(candidate) ? candidate : 'adb', args, {
    encoding: binary ? 'buffer' : 'utf8', timeout: args.includes('install') ? 180_000 : 25_000,
    maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** 无参数设备发现只用于 GitHub Actions 的单模拟器环境。所有设备命令都带 -s。 */
export function emulator(env = process.env, run = callAdb) {
  let serial = env.ANDROID_SERIAL;
  if (!serial && env.GITHUB_ACTIONS === 'true') {
    const entries = run(['devices']).trim().split(/\r?\n/).slice(1).filter(Boolean);
    if (entries.length !== 1 || !/\sdevice$/.test(entries[0])) throw Error('CI 需要唯一在线的空白模拟器');
    serial = entries[0].split(/\s/)[0];
  }
  if (!EMULATOR.test(serial || '')) throw Error('请通过 ANDROID_SERIAL 指定空白模拟器，例如 emulator-5554。拒绝默认设备和真机。');
  const command = (args, binary) => run(['-s', serial, ...args], binary);
  const adb = (...args) => command(args, false).trim();
  if (adb('get-state') !== 'device' || !['ro.kernel.qemu', 'ro.boot.qemu'].some(
    prop => adb('shell', 'getprop', prop) === '1')) throw Error('设备未就绪或不能确认是 Android 模拟器');
  const installed = adb('shell', 'pm', 'list', 'packages', '-u', PACKAGE);
  if (installed) throw Error('模拟器上已有 MindNova 或无法确认安装状态。请使用没有安装记录的空白模拟器。');
  return { adb, screen: () => command(['exec-out', 'screencap', '-p'], true) };
}

async function until(label, read, limit = 30_000) {
  const end = Date.now() + limit;
  let reason = '';
  do {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) { reason = error.message; }
    await pause(300);
  } while (Date.now() < end);
  throw Error('等不到' + label + (reason ? '，' + reason : ''));
}

/** 坐标仅来自当前系统文件选择器，其他窗口即使有同名按钮也不能点击。 */
export function pickerPoint(xml, test) {
  const entries = xml.match(/<node\s[^>]+>/g) ?? [];
  for (const node of entries) {
    if (!/package="com\.(?:google\.)?android\.documentsui"/.test(node)
      || node.includes('enabled="false"') || !test(node)) continue;
    const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bounds) continue;
    const [left, top, right, bottom] = bounds.slice(1).map(Number);
    if (left < right && top < bottom) return [String((left + right) >> 1), String((top + bottom) >> 1)];
  }
}

function nativeControls(adb, cleanup) {
  const scratch = '/data/local/tmp/mindnova-' + randomUUID() + '.xml';
  cleanup.push(() => adb('shell', 'rm', '-f', scratch));
  const focus = () => adb('shell', 'dumpsys', 'window', 'windows').match(/mCurrentFocus=.*/)?.[0]
    ?? adb('shell', 'dumpsys', 'window').match(/mCurrentFocus=.*/)?.[0] ?? '';
  const active = () => {
    const window = focus();
    if (window.includes(PACKAGE + '/')) return true;
    // 不打印外部应用的包名、窗口标题或内容。
    const reason = /not responding|ANR/i.test(window) ? '系统报告无响应'
      : PICKER.test(window) ? '文件选择器' : !window || window.endsWith('=null') ? '暂无焦点' : '其他窗口';
    throw Error(reason);
  };
  const tap = async (label, test) => {
    const point = await until(label, () => {
      if (!PICKER.test(focus())) return;
      adb('shell', 'rm', '-f', scratch);
      adb('shell', 'uiautomator', 'dump', scratch);
      return pickerPoint(adb('shell', 'cat', scratch), test);
    }, 60_000);
    if (!PICKER.test(focus())) throw Error('系统文件选择器已离开前台');
    adb('shell', 'input', 'tap', ...point);
    await until('应用回到前台', active);
  };
  const downloads = () => adb('shell', 'ls', '-1', '/sdcard/Download').split(/\r?\n/).filter(name => BACKUP.test(name));
  let saved;
  return {
    active,
    async back() {
      await until('应用在前台', active);
      adb('shell', 'input', 'keyevent', 'BACK');
    },
    async saveBackup() {
      if (downloads().length) throw Error('下载目录已有同名格式备份，拒绝覆盖或读取');
      await tap('系统保存按钮', node => /resource-id="(?:android:id\/button1|[^"]+:id\/action_menu_select)"/.test(node));
      const name = await until('本次生成的数据库备份', () => downloads()[0]);
      const target = "'/sdcard/Download/" + name + "'";
      cleanup.push(() => adb('shell', 'rm', '-f', target));
      await until('数据库完整写入', () => Number(adb('shell', 'stat', '-c', '%s', target)) > 10_000);
      saved = name;
    },
    async openBackup() {
      if (!saved || !downloads().includes(saved)) throw Error('找不到刚生成的备份');
      await tap('刚生成的备份', node => [saved, saved.slice(0, -3)].includes(node.match(/\btext="([^"]+)"/)?.[1]));
    },
  };
}

function rotation(adb, cleanup) {
  // 新版模拟器可能忽略直接修改 settings 的请求。优先走窗口管理器，退出时恢复原有模式。
  let mode;
  try { mode = adb('shell', 'wm', 'user-rotation'); } catch { /* 旧系统 */ }
  if (/^(?:free|lock [0-3])$/.test(mode)) {
    cleanup.push(() => adb('shell', 'wm', 'user-rotation', ...mode.split(' ')));
    const rotate = value => adb('shell', 'wm', 'user-rotation', 'lock', String(value));
    rotate(0);
    return rotate;
  }
  for (const key of ['accelerometer_rotation', 'user_rotation']) {
    const before = adb('shell', 'settings', 'get', 'system', key);
    if (!/^(?:[0-3]|null)$/.test(before)) throw Error('不能安全恢复转屏设置');
    cleanup.push(() => before === 'null' ? adb('shell', 'settings', 'delete', 'system', key)
      : adb('shell', 'settings', 'put', 'system', key, before));
  }
  adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0');
  const rotate = value => adb('shell', 'settings', 'put', 'system', 'user_rotation', String(value));
  rotate(0);
  return rotate;
}

/** 只转发此应用进程的 WebView，不枚举其他设备或页面，不安装第三方驱动。 */
async function appPage(adb, cleanup, chosen) {
  const socket = await until('调试版应用的 WebView', () => {
    const pid = adb('shell', 'pidof', PACKAGE);
    if (!/^\d+$/.test(pid)) return;
    const name = 'webview_devtools_remote_' + pid;
    return adb('shell', 'cat', '/proc/net/unix').split(/\r?\n/).some(line => line.endsWith('@' + name)) && name;
  }, 60_000);
  const bound = adb('forward', '--no-rebind', 'tcp:' + chosen, 'localabstract:' + socket);
  const port = chosen ? String(chosen) : bound;
  if (!/^\d+$/.test(port)) throw Error('没有取得 WebView 转发端口');
  cleanup.push(() => adb('forward', '--remove', 'tcp:' + port));
  const browser = await until('WebView 调试通道', () => chromium.connectOverCDP(
    'ws://127.0.0.1:' + port + '/devtools/browser', { isWebView: true, noDefaults: true, timeout: 12_000 }));
  cleanup.push(() => browser.close());
  return until('应用首页', () => browser.contexts().flatMap(c => c.pages()).find(p => p.url() === ORIGIN));
}

export async function openAndroid(apk, env = process.env, run = callAdb) {
  const port = localPort(env.MINDNOVA_ANDROID_WEBVIEW_PORT);
  const modelPort = localPort(env.MINDNOVA_ANDROID_MODEL_PORT);
  if (port && port === modelPort) throw Error('WebView 和合成服务需要不同的本机端口');
  const { adb, screen } = emulator(env, run);
  const cleanup = [];
  async function close() {
    const errors = [];
    while (cleanup.length) {
      try { await cleanup.pop()(); } catch (error) { errors.push(error.message); }
    }
    if (errors.length) throw Error('模拟器清理未完成：' + errors.join('，'));
  }
  try {
    if (env.GITHUB_ACTIONS === 'true') {
      // 冷启动时 boot_completed 可能早于系统广播和窗口管理器就绪。
      await until('模拟器启动完成', () => adb('shell', 'getprop', 'sys.boot_completed') === '1');
      await until('系统处理开机广播', () => adb('shell', 'am', 'wait-for-broadcast-idle'), 60_000);
    }
    const installed = adb('install', path.resolve(apk));
    if (!/\bSuccess\b/.test(installed)) throw Error('没有成功安装调试包');
    cleanup.push(() => adb('uninstall', PACKAGE));
    if (env.GITHUB_ACTIONS === 'true') {
      // 仅在已核对的临时模拟器里延长亮屏，任务提前退出也恢复原值。
      const previous = adb('shell', 'settings', 'get', 'system', 'screen_off_timeout');
      if (/^\d+$/.test(previous) && Number(previous) < 600_000) {
        const timeout = ms => adb('shell', 'settings', 'put', 'system', 'screen_off_timeout', ms);
        cleanup.push(() => timeout(previous));
        timeout('600000');
      }
    }
    const rotate = rotation(adb, cleanup);
    const controls = nativeControls(adb, cleanup);
    cleanup.push(() => adb('shell', 'am', 'force-stop', PACKAGE));
    adb('shell', 'am', 'start', '-W', '-n', PACKAGE + '/local.deepmind.query.MainActivity');
    const page = await appPage(adb, cleanup, port);
    return {
      page, close, rotate, ...controls,
      async back() {
        await page.evaluate(() => document.activeElement?.blur());
        await until('键盘收起', () => /mInputShown=false|mImeWindowVis=0x0\b/.test(adb('shell', 'dumpsys', 'input_method')));
        await controls.back();
      },
      async picture(file) {
        await until('应用回到前台，只记录应用自己的窗口', controls.active, 10_000);
        const png = screen();
        controls.active(); // 窗口变化时抛错，不落盘。
        if (png.toString('ascii', 1, 4) !== 'PNG') throw Error('没有取得设备画面');
        writeFileSync(file, png);
      },
      expose(port) {
        const socket = 'tcp:' + port;
        adb('reverse', '--no-rebind', socket, socket);
        cleanup.push(() => adb('reverse', '--remove', socket));
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
