import { strict as assert } from 'node:assert';

import { quantiles } from './figure_ui.mjs';
async function scroll(page, duration, reverse, keyInterval, reading = false) {
  return page.evaluate(async ({ duration, reverse, keyInterval, reading }) => {
    const list = document.querySelector('.message-scroll');
    const input = document.querySelector('.composer textarea');
    const native = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    const next = () => new Promise(done => requestAnimationFrame(() => done(performance.now())));
    const entered = [], typing = [], frames = [], samples = [], longTasks = [];
    const observer = new PerformanceObserver(entries => longTasks.push(...entries.getEntries().map(e => e.duration)));
    observer.observe({ type: 'longtask' });
    const before = input.value;
    const area = list.getBoundingClientRect();
    const coverage = { reserved: 0, pending: 0, drawn: 0 };
    const byKind = {};
    const inspect = () => {
      for (let i = 1; i <= 11; ++i) {
        const node = document.elementFromPoint(area.left + area.width / 2, area.top + area.height * i / 12);
        const panel = node?.closest('.figure-stage,.figure-reserved');
        if (!panel) continue;
        const kind = panel.closest('.figure-body').dataset.kind;
        const bucket = byKind[kind] ??= { reserved: 0, pending: 0, drawn: 0 };
        const status = panel.classList.contains('figure-reserved') ? 'reserved'
          : panel.querySelector('canvas[data-painted=true]') ? 'drawn' : 'pending';
        coverage[status]++;
        bucket[status]++;
      }
    };
    const first = await next();
    let prev = first, pending = 0, last = first, peak = 0, lastPos = 0;
    while (prev < first + duration) {
      const part = Math.min(1, (prev - first) / duration);
      const distance = list.scrollHeight - list.clientHeight;
      list.scrollTop = reading ? distance - part * Math.min(distance, 22000) : distance * (reverse ? part : 1 - part);
      if (prev - last >= keyInterval) {
        last = prev;
        const char = '保持输入响应，边看图边思考。'[entered.length % 13];
        entered.push(char);
        pending = performance.now();
        native.call(input, input.value + char);
        input.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: char, bubbles: true }));
      }
      const now = await next();
      if (pending) { typing.push(now - pending); pending = 0; }
      frames.push(now - prev);
      prev = now;
      if (samples.length === 0 || now - samples[samples.length - 1][0] > 80) {
        inspect();
        const active = document.querySelectorAll('.figure-stage canvas[role=img]').length;
        const pos = list.scrollTop;
        peak = Math.max(peak, active);
        samples.push([now, pos, active, document.querySelectorAll('[data-in-view="true"][data-ready="true"]').length]);
        lastPos = pos;
      }
    }
    list.scrollTop = reverse || reading ? list.scrollHeight : 0;
    const unchanged = input.value === before + entered.join('');
    observer.disconnect();
    native.call(input, '');
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    return { frames, typing, peak, samples, longTasks, unchanged, coverage, byKind, count: entered.length, max: list.scrollHeight - list.clientHeight,
      distance: Math.abs(lastPos - samples[0][1]) };
  }, { duration, reverse, keyInterval, reading });
}

export async function run({ page, opts, calls, report, measure, shot, sample, collect, expect, button }) {
  const narrow = opts.case === 'mobile';
  const all = page.locator('figure[data-figure-id]');
  const drawer = () => button(page, '打开区域栏');
  const list = page.locator('.message-scroll');
  const area = async id => {
    const row = page.getByTestId('region-' + id);
    if (narrow) await drawer().click();
    await row.locator('.region-select').click();
  };
  const waiting = () => expect(page.locator('.figure-body[data-in-view="true"][data-ready=true]').first()).toBeVisible();
  report.rounds = [];
  const begin = Date.now();
  await measure('长对话进入', async () => {
    await page.goto('/');
    await expect(list).toBeVisible();
    if (!await page.getByTestId('region-' + opts.many).evaluate(e => e.classList.contains('active'))) await area(opts.many);
    await expect(all).toHaveCount(opts.total);
    await waiting();
    report.entryMs = Date.now() - begin;
  });
  await page.waitForTimeout(600);
  await sample('before');
  await shot('01 载入历史对话');
  const playback = all.last();
  await playback.scrollIntoViewIfNeeded();
  await button(playback, '播放').click();
  await page.waitForTimeout(370);
  await expect(button(playback, '暂停')).toBeVisible();
  await list.evaluate(el => { el.scrollTop = 0; });
  await page.waitForTimeout(780);
  await expect(playback.locator('canvas')).toHaveCount(0);
  const from = await playback.getByLabel('演示进度').inputValue();
  await page.waitForTimeout(430);
  assert.equal(await playback.getByLabel('演示进度').inputValue(), from);
  await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await playback.scrollIntoViewIfNeeded();
  await expect(playback.locator('.figure-body')).toHaveAttribute('data-ready', 'true');
  await expect(playback.getByLabel('演示进度')).toHaveValue(from);
  console.log('✓ 离屏暂停，卸载画布后重新可见时保持步数', from);
  report.reading = await measure('逐图浏览与输入', () => scroll(page, 7800, false, 78, true));
  const visible = report.reading;
  visible.typeStats = quantiles(visible.typing);
  visible.fps = Math.round(visible.frames.length * 10000 / visible.frames.reduce((a, b) => a + b, 0)) / 10;
  console.log('✓ 逐图浏览', visible.fps, 'FPS · 已绘制与待绘制采样', visible.coverage, '· 输入', visible.count, '次');
  assert.ok(visible.unchanged && visible.count > 25 && visible.peak <= 12 && visible.coverage.drawn > 0);
  await page.waitForTimeout(740);
  await waiting();
  for (let index = 0; index < 2; index++) {
    // 不同程序时，先测高速第一次经过，避免只测回程的缓存命中。
    const fast = opts.varied ? !index : !!index;
    const duration = fast ? 3900 : 7600;
    const result = await measure(fast ? '高速滑动与输入' : '滚动与输入', () => scroll(page, duration, !!index, 78));
    result.duration = duration;
    report.rounds.push(result);
    result.frameStats = quantiles(result.frames);
    result.typeStats = quantiles(result.typing);
    result.fps = Math.round(result.frames.length * 10000 / result.frames.reduce((a, b) => a + b, 0)) / 10;
    console.log('✓', result.fps, 'FPS · 帧间隔 P50/P95/P99/max', result.frameStats, '输入到帧', result.typeStats,
      result.count, '次 · 画布峰值', result.peak, '长任务', result.longTasks.length, '滚动', Math.round(result.distance), 'px', result.coverage);
    assert.ok(result.unchanged && result.count > 25 && result.peak <= 12 && result.distance > .88 * result.max);
    await page.waitForTimeout(660);
    await waiting();
    await shot(index ? '03 回到最后一轮' : '02 定位到第一轮');
  }
  await sample('after');
  await collect('loaded-gc');
  report.counts.still = await page.locator('.figure-stage canvas[role=img]').count();
  assert.ok(report.counts.still < 6);
  report.counts.overflow = await list.evaluate(el => el.scrollWidth - el.clientWidth);
  assert.ok(report.counts.overflow < 2);
  await measure('释放对话', async () => {
    await area(opts.small);
    await expect(all).toHaveCount(0);
    await expect(page.locator('.figure-stage canvas')).toHaveCount(0);
    await page.waitForTimeout(660);
    await sample('released');
    await collect('released-gc');
  });
  await shot('04 切走后画布已释放');
  const t0 = Date.now();
  await measure('返回历史', async () => {
    await area(opts.many);
    await expect(all).toHaveCount(opts.total);
    await waiting();
    report.backMs = Date.now() - t0;
  });
  await expect(playback.getByLabel('演示进度')).toHaveValue(from);
  await shot('05 重新打开读取相同状态');
  assert.equal(calls.length, 0);
  console.log('✓ 载入', report.entryMs, 'ms · 返回', report.backMs, 'ms · 静止画布', report.counts.still, '· 生成请求 0 次');
}
