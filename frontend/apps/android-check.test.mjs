// node --test frontend/apps/android-check.test.mjs。全部设备操作由内存函数替代，连线只到本机合成服务。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emulator, openAndroid, pickerPoint } from './android-device.mjs';
import { htmlAnswer, htmlQuestion } from './android-html.mjs';
import { figureAnswer, figureQuestion, sortAnswer, sortQuestion } from './android-figure.mjs';
import { checkText, exampleKey, localPort, modelName, questions, startModel, verify } from './android-model.mjs';

const serial = 'emulator-5554';
const env = { ANDROID_SERIAL: serial };
test('默认动态分配，指定端口只能是十进制正整数', () => {
  assert.equal(localPort(undefined), 0);
  for (const text of ['1', '12345', '65535']) assert.equal(localPort(text), Number(text));
  for (const text of ['', '0', '0001', '65536', '1e3', '+2', '-3', '5.5', '42 ', '127.0.0.1:20']) {
    assert.throws(() => localPort(text), /65535/);
  }
});
function mock({ listed = serial + '\tdevice', online = true, qemu = true, exists = false } = {}) {
  const commands = [];
  function run(args) {
    commands.push(args);
    if (args[0] === 'devices') return 'List of devices attached\n' + listed + '\n\n';
    assert.deepEqual(args.slice(0, 2), ['-s', serial]);
    const cmd = args.slice(2).join(' ');
    if (cmd === 'get-state') return online ? 'device' : 'offline';
    if (cmd.startsWith('shell getprop ro.')) return qemu ? '1' : '';
    if (cmd.startsWith('shell pm list packages -u')) return exists ? 'package:example' : '';
    throw Error('拒绝未声明的设备命令');
  }
  return { run, commands };
}

test('缺少显式选择、真机、多个设备或网络地址时不向默认设备发送任何命令', () => {
  const { run, commands } = mock();
  for (const id of ['', 'physical-device', '127.0.0.1:5555', 'emulator-5554 emulator-5556', 'emulator-5554;other']) {
    assert.throws(() => emulator({ ANDROID_SERIAL: id }, run), /ANDROID_SERIAL/);
  }
  assert.deepEqual(commands, []);
});

test('指定序列号仍须核对模拟器属性、在线状态和已有安装', () => {
  for (const condition of [{ online: false }, { qemu: false }, { exists: true }]) {
    const { run, commands } = mock(condition);
    assert.throws(() => emulator(env, run), /模拟器/);
    assert.equal(commands.some(args => args.includes('install') || args.includes('clear')), false);
  }
  const { run, commands } = mock();
  assert.equal(emulator(env, run).adb('get-state'), 'device');
  assert.ok(commands.every(args => args[1] === serial));
});

test('GitHub Actions 仅允许唯一在线的模拟器', () => {
  const ci = { GITHUB_ACTIONS: 'true' };
  for (const listed of ['', 'real-device\tdevice', serial + '\toffline', serial + '\tdevice\nreal-device\tdevice']) {
    const { run, commands } = mock({ listed });
    assert.throws(() => emulator(ci, run), /模拟器/);
    assert.deepEqual(commands, [['devices']]);
  }
  assert.equal(emulator(ci, mock().run).adb('get-state'), 'device');
});

test('端口冲突在连接前终止，应用无法启动时清理本次安装并恢复原旋转设置', async () => {
  const { run, commands } = mock();
  await assert.rejects(openAndroid('example.apk', { ...env, MINDNOVA_ANDROID_MODEL_PORT: '12345',
    MINDNOVA_ANDROID_WEBVIEW_PORT: '12345' }, run), /不同的本机端口/);
  assert.deepEqual(commands, []);
  const events = [];
  const fake = args => {
    assert.deepEqual(args.slice(0, 2), ['-s', serial]);
    const cmd = args.slice(2).join(' ');
    if (/^(get-state|shell (getprop ro\.|pm list))/.test(cmd)) return run(args);
    events.push(cmd);
    if (cmd === 'shell getprop sys.boot_completed') return '1';
    if (cmd === 'shell am wait-for-broadcast-idle') return 'All broadcast queues are idle!';
    if (cmd.startsWith('install ')) return 'Success';
    if (cmd.startsWith('shell settings get system ')) return cmd.endsWith('user_rotation') ? '2' : '1';
    if (cmd.startsWith('shell am start')) throw Error('synthetic startup failure');
    return '';
  };
  await assert.rejects(openAndroid('example.apk', env, fake), /synthetic startup failure/);
  assert.ok(events.includes('shell settings put system user_rotation 2'));
  assert.ok(events.includes('shell settings put system accelerometer_rotation 1'));
  assert.match(events.at(-1), /^uninstall /);
  assert.ok(!events.some(cmd => cmd.includes('pm clear') || cmd.includes('settings put global')));
  assert.ok(!events.some(cmd => cmd.includes('screen_off_timeout')));
  events.length = 0;
  await assert.rejects(openAndroid('example.apk', { ...env, GITHUB_ACTIONS: 'true' }, fake), /synthetic startup failure/);
  assert.deepEqual(events.slice(0, 2), ['shell getprop sys.boot_completed', 'shell am wait-for-broadcast-idle']);
  assert.deepEqual(events.filter(cmd => cmd.includes('screen_off_timeout')), [
    'shell settings get system screen_off_timeout', 'shell settings put system screen_off_timeout 600000',
    'shell settings put system screen_off_timeout 1',
  ]);
});

test('文件选择器拒绝非系统窗口、禁用按钮和空坐标', () => {
  const button = (pkg, enabled, x) =>
    '<node package="' + pkg + '" enabled="' + enabled + '" resource-id="android:id/button1" bounds="[10,20][' + x + ',50]" />';
  const choose = node => node.includes('android:id/button1');
  const bad = button('other', true, 30) + button('com.android.documentsui', false, 30)
    + button('com.android.documentsui', true, 10);
  assert.equal(pickerPoint(bad, choose), undefined);
  for (const pkg of ['com.google.android.documentsui', 'com.android.documentsui']) {
    assert.deepEqual(pickerPoint(bad + button(pkg, true, 35), choose), ['22', '35']);
  }
});

test('本机服务依次核对报告、HTML、Studio 三维讲解、练习和快排，拒绝错引、串入其他区域和重复请求', async () => {
  const model = await startModel();
  try {
    assert.match(model.address, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    const post = async (content, key = exampleKey, system = 'example') => {
      const res = await fetch(model.address + '/chat/completions', {
        method: 'POST', headers: { Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: modelName, stream: true,
          messages: [{ role: 'system', content: system }, { role: 'user', content }] }),
      });
      if (!res.ok) return res.status;
      const stream = await res.text();
      assert.match(stream, /data: \[DONE\]\n\n$/);
      return JSON.parse(stream.split('\n')[0].slice(6)).choices[0].delta.content;
    };
    assert.equal(await post(checkText, 'incorrect-example'), 401);
    assert.equal(await post(checkText), '正常');
    for (const [q, a] of questions) assert.equal(await post(q), a);
    const sides = questions.map(([q, a], i) => ({ 问题: q, 回答节选: a, 回答编号: i ? 'm4' : 'm2' }));
    const report = rows => post(JSON.stringify({ 先后两侧: rows }), exampleKey, 'BIGBANG_JSON\n');
    assert.equal(await report([sides[0], sides[0]]), 400);
    const result = JSON.parse(await report(sides));
    assert.deepEqual(result.insight.source_ids, ['m2', 'm4']);
    assert.equal(result.insight.verify, verify);
    assert.equal(await report(sides), 400);
    assert.equal(await post(htmlQuestion), htmlAnswer);
    assert.equal(await post(htmlQuestion), 400);
    assert.deepEqual(model.counts, { denied: 1, accepted: 5, unexpected: 3 });

    assert.equal(await post(figureQuestion), figureAnswer);
    const scene = 'MindNova Studio Studio.scene';
    const sort = 'MindNova Studio Studio.quickSort';
    const task = (name, question, answer, extra = {}) => post(
      JSON.stringify({ history: [], target: { question, answer }, summary: answer.replaceAll(/。(?!$)/g, '。 '), ...extra }), exampleKey, name);
    const gradient = (name, data) => task(name, figureQuestion, figureAnswer, data);
    assert.equal(await gradient(scene, { history: [{ question: htmlQuestion, answer: htmlAnswer }] }), 400);
    assert.equal(await gradient(sort), 400);
    assert.match(await gradient(scene), /<script>[\s\S]*Studio\.scene\([\s\S]*<\/script><\/body><\/html>$/);
    assert.equal(await gradient(scene), 400);
    const practice = JSON.parse(await gradient('PRACTICE_JSON\n', { summary: undefined, avoid: [] }));
    assert.equal(practice.items[0].answer.text, '2.56');
    assert.equal(await post(sortQuestion), sortAnswer);
    assert.equal(await gradient(sort), 400);
    assert.match(await task(sort, sortQuestion, sortAnswer), /Studio\.quickSort\(\{values:\[3,1,2\]/);
    assert.equal(await task(sort, sortQuestion, sortAnswer), 400);
    assert.deepEqual(model.counts, { denied: 1, accepted: 10, unexpected: 8 });
  } finally { await model.close(); }
});
