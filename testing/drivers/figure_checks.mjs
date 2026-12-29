import { strict as assert } from 'node:assert';
import { ui } from './figure_ui.mjs';
import { expandRegions } from './ui_regions.mjs';

const nextStep = /^下一(?:步|帧)$/;

async function damaged(data) {
  const { page, opts, expect, shot, button, calls, report } = data;
  const { answers, send, ready, figure, body } = ui(data);
  await page.addInitScript(() => {
    // 仅首个隔离画布模拟 Worker 无回音。其它 Worker、网络和正式 DOM 均保持原有行为。
    window.skipWorker = true;
    window.terminated = 0;
    const Original = window.Worker;
    window.Worker = class extends Original {
      postMessage(...args) {
        if (window.skipWorker && args[0]?.program) { window.skipWorker = false; return; }
        return super.postMessage(...args);
      }
      terminate() { window.terminated++; super.terminate(); }
    };
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(name, ...args) {
      if (name.startsWith('webgl')) return null;
      return get.call(this, name, ...args);
    };
  });
  await page.goto('/');
  await expandRegions(page);
  await expect(page.getByTestId('region-' + opts.area)).toBeVisible();
  await expect(answers).toHaveCount(2);
  await expect(page.locator('figure[data-figure-id]')).toHaveCount(2);
  await expect(page.locator('.figure-unavailable')).toHaveCount(14);
  await expect(answers.locator('pre,script,iframe,img,object,embed')).toHaveCount(0);
  await expect(answers.getByText('最后一幅图正常，这段正文也要保留。', { exact: true })).toHaveCount(2);
  await body.scrollIntoViewIfNeeded();
  await expect(body.getByRole('alert')).toContainText('计算已停止');
  assert.ok(await page.evaluate(() => window.terminated > 0));
  await shot('01 隔离线程超时已终止');
  await button(body, '重试').click();
  await ready('custom');
  await button(figure, nextStep).click();
  await expect(figure.getByLabel('演示进度')).toHaveValue('1');
  await shot('02 重试成功，后面的图与文字仍可阅读');
  const chart = answers.first().locator('figure');
  await chart.scrollIntoViewIfNeeded();
  await expect(chart.locator('.figure-body')).toHaveAttribute('data-ready', 'true');
  await button(chart, nextStep).click();
  await expect(chart.getByLabel('演示进度')).toHaveValue('1');
  await shot('03 损坏描述与正常数据分开处理');
  assert.equal(calls.length, 0);
  await send('请画三维太阳系');
  await ready('solar');
  await button(figure, '播放').click();
  await page.waitForTimeout(500);
  await button(figure, '暂停').click();
  await expect(body).toHaveAttribute('data-renderer', 'Canvas 2D');
  assert.ok(Number(await body.getByLabel('演示进度').inputValue()) > 0);
  await shot('04 无 WebGL 时轨道继续播放');
  report.counts = { rejected: 14, normal: 2, timeouts: 1, fallback: 'Canvas 2D' };
}
async function checkTouch(data) {
  const { page, inspector, expect, button, report, shot, calls, measure } = data;
  const { start, send, ready, extras, figure, body } = ui(data);
  const put = [];
  page.on('request', r => {
    if (r.method() === 'PUT' && r.url().includes('/figures/')) put.push(r.postDataJSON());
  });
  await page.goto('/');
  await start('四种主题与触摸手势');
  await send('动态函数和参数变化');
  await ready('function');
  await button(figure, nextStep).tap();
  const palettes = {};
  for (const [name, id] of [['明亮', 'light'], ['全息', 'hologram'], ['档案', 'archive'], ['工坊', 'workshop']]) {
    await page.getByRole('button', { name: /^设置/ }).tap();
    const preferences = page.getByRole('dialog', { name: '设置', exact: true });
    const input = preferences.getByRole('radio', { name, exact: true });
    await preferences.locator('label').filter({ has: page.getByRole('radio', { name, exact: true }) }).tap();
    await expect(input).toBeChecked();
    await button(preferences, '关闭设置').tap();
    await expect(page.locator('html')).toHaveAttribute('data-theme', id);
    await expect(page.locator('html[data-shifting]')).toHaveCount(0);
    await body.scrollIntoViewIfNeeded();
    await expect(figure.getByLabel('演示进度')).toHaveValue('1');
    await page.waitForTimeout(120);
    palettes[id] = await body.evaluate(panel => {
      const style = getComputedStyle(panel.querySelector('canvas[role=img]'));
      return ['--side', '--ink', '--accent', '--figure-second'].map(k => style.getPropertyValue(k).trim());
    });
    await shot('主题 ' + name);
  }
  report.colors = palettes;
  assert.equal(new Set(Object.values(palettes).map(list => list.join(''))).size, 4);
  await send('三维太阳系轨道');
  await ready('solar');
  await page.setViewportSize({ width: 390, height: 844 });
  await extras(body, true);
  await button(figure, '全屏查看').tap();
  const dialog = page.getByRole('dialog');
  const canvas = dialog.locator('canvas[role=img]');
  const bounds = await canvas.boundingBox();
  const cx = bounds.x + bounds.width / 2, cy = bounds.y + bounds.height / 2;
  const touch = (type, points) => inspector.send('Input.dispatchTouchEvent', {
    type, touchPoints: points.map(([dx, dy], id) => ({ id, x: cx + dx, y: cy + dy, force: .5, radiusX: 4, radiusY: 4 })),
  });
  await measure('真触摸事件 · 双指缩放和旋转', async () => {
    await touch('touchStart', [[-36, 0], [36, 0]]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [[-36 - i * 4, 0], [36 + i * 4, 0]]);
    await touch('touchEnd', []);
    await touch('touchStart', [[-60, 0]]);
    for (let i = 1; i <= 10; i++) await touch('touchMove', [[-60 + i * 10, i * 3]]);
    await touch('touchEnd', []);
    await button(dialog, nextStep).tap();
    await extras(dialog.locator('.figure-body').first(), true);
    await dialog.getByLabel('地球质量数值').fill('4.5');
    await dialog.getByLabel('地球质量数值').blur();
    await button(dialog, '保存版本').tap();
    await expect(figure).toHaveAttribute('data-version', '2');
    const state = put.filter(r => r.action === 'save').at(-1).state;
    assert.ok(state.view.zoom > 1.35, state.view.zoom);
    assert.ok(Math.abs(state.view.yaw) > .1);
    report.touch = state;
    await canvas.scrollIntoViewIfNeeded();
    await shot('触摸 双指放大后旋转');
  });
  await button(dialog, '退出全屏').tap();
  await expect(dialog).toHaveCount(0);
  await extras(body, true);
  await expect(figure.getByLabel('地球质量数值')).toHaveValue('4.5');
  report.sizes = [];
  for (const [width, height] of [[320, 640], [375, 667], [390, 844], [844, 390], [768, 1024], [1024, 768], [1280, 920]]) {
    await page.setViewportSize({ width, height });
    await body.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(270);
    const layout = await body.evaluate(el => {
      const targets = [el, el.closest('.message-scroll'), ...el.querySelectorAll('.figure-option,.figure-actions,.figure-timeline,.figure-reading')];
      const buttons = [...el.querySelectorAll('button:not(:disabled)')].map(el => el.getBoundingClientRect());
      return { overflow: Math.max(...targets.map(t => t.scrollWidth - t.clientWidth)), touchHeight: Math.min(...buttons.map(b => b.height)),
        width: el.clientWidth, timeline: el.querySelector('input[aria-label=演示进度]').clientWidth };
    });
    report.sizes.push({ width, height, ...layout });
    assert.ok(layout.overflow <= 1 && layout.touchHeight >= 40 && layout.timeline > 18, JSON.stringify(layout));
    await shot('布局 ' + width + ' × ' + height);
  }
  await page.reload();
  await ready('solar');
  await extras(body, true);
  await expect(figure.getByLabel('地球质量数值')).toHaveValue('4.5');
  await expect(figure.getByLabel('演示进度')).toHaveValue('1');
  await button(figure, '版本对比').tap();
  await expect(figure.locator('.figure-history .figure-body')).toHaveAttribute('data-ready', 'true');
  await button(figure, '恢复这个版本').tap();
  await expect(figure.getByLabel('地球质量数值')).toHaveValue('1');
  await expect(figure.getByLabel('演示进度')).toHaveValue('0');
  assert.equal(calls.length, 2);
  await shot('恢复 数据与视角回到初版');
}

export async function run(data) {
  if (data.opts.case === 'edge') await damaged(data);
  else await checkTouch(data);
}
