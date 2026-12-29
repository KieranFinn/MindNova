import { strict as assert } from 'node:assert';
import { examples, quantiles, ui } from './figure_ui.mjs';

// 从产品自身上报的有效描述时间起算。单独保存流式预览与持久化后的历史画面。
function watch() {
  window.trace = [];
  // 仅合成测试页面。保留闭合标记首次出现和完整分行获准之间的时间，
  // 不把等服务端下一个文本分片的时间混进前端绘制，也不漏报这段等待。
  const parse = JSON.parse;
  let tail = '', request;
  JSON.parse = function(...args) {
    const payload = parse.apply(this, args);
    if (payload?.request_id && (typeof payload.text === 'string' || payload.readyFigures)) {
      const now = performance.now();
      if (request !== payload.request_id) {
        window.receipt = { began: now };
        request = payload.request_id;
        tail = '';
      }
      tail += payload.text || '';
      if (/\n\x60{3}(?:[ \t]*\r?\n|$)/.test(tail)) window.receipt.marker ??= now;
      tail = tail.slice(-12);
      if (payload.readyFigures?.includes(0)) window.receipt.approved = now;
    }
    return payload;
  };
  const first = new WeakSet();
  const changes = new MutationObserver(rows => {
    for (const { target } of rows) {
      if (!target.matches?.('.figure-body') || !target.isConnected) continue;
      const { kind, layer, ready, readyMs, firstMs, firstRenderer, renderer } = target.dataset;
      const stream = !!target.closest('[data-preview]');
      const at = performance.now();
      if (ready !== 'true' && renderer?.includes('WebGL')) window.trace.push({ kind, at, stream, gpu: renderer });
      if (ready === 'true' && !first.has(target)) {
        first.add(target);
        const { mountMs, loadedMs, submittedMs } = target.dataset;
        window.trace.push({ kind, level: Number(layer), mounted: Number(mountMs), loaded: Number(loadedMs),
          submitted: Number(submittedMs), interactive: Number(readyMs), visible: Number(firstMs), renderer: firstRenderer,
          current: renderer, at, stream });
      }
    }
  });
  changes.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-ready', 'data-renderer'] });
}

/** 在浏览器内直接读取每次改值到对应画布绘制提交的时间，排除自动化往返开销。
 * 附加一列为再等一个显示时钟的保守上界。Worker 还要等第二次绘制才含本次参数。 */
async function controls(panel) {
  const canvas = panel.querySelector('canvas[role=img]');
  const ctx = canvas.getContext('2d');
  const field = panel.querySelector('.figure-options input[type=range],.figure-options select');
  const changed = panel.querySelector('.figure-options input[type=number]') ?? field;
  const select = field.tagName === 'SELECT';
  const set = Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value').set;
  const next = () => new Promise(finish => requestAnimationFrame(() => finish(performance.now())));
  const times = [], upper = [], sync = [], mismatch = [];
  const low = +field.min || 0, high = +field.max || 0;
  const original = ctx.clearRect;
  let count = 0, submitted = 0;
  const waitFor = panel.dataset.kind === 'custom' ? 2 : 1;
  ctx.clearRect = function(...args) {
    if (++count === waitFor) queueMicrotask(() => { submitted = performance.now(); });
    return original.apply(this, args);
  };
  try {
    const baseline = await next();
    for (let i = 0; i < 18; i++) {
      const target = select ? -Number(field.value) : low + (high - low) * (.52 + .28 * Math.cos(i * .87));
      const prev = field.value;
      count = submitted = 0;
      const start = performance.now();
      set.call(field, String(target));
      const desired = field.value;
      if (prev === desired) continue;
      field.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }));
      sync.push(performance.now() - start);
      if (Number(changed.value) !== Number(desired)) mismatch.push([desired, changed.value]);
      while (!submitted && performance.now() - start < 600) await next();
      if (!submitted) throw new Error('滑动后未重绘 ' + panel.dataset.kind);
      times.push(submitted - start);
      upper.push((await next()) - start);
    }
    return { times, upper, sync, mismatch, start: baseline, end: performance.now() };
  } finally { ctx.clearRect = original; }
}

async function playback(panel) {
  const next = () => new Promise(finish => requestAnimationFrame(() => finish(performance.now())));
  const frames = [], renders = [], tasks = [];
  const ctx = panel.querySelector('canvas[role=img]').getContext('2d');
  const observer = new PerformanceObserver(list => tasks.push(...list.getEntries().map(e => e.duration)));
  observer.observe({ type: 'longtask' });
  const clear = ctx.clearRect;
  ctx.clearRect = function(...args) { renders.push(performance.now()); return clear.apply(this, args); };
  let start, last;
  try {
    panel.querySelector('button[aria-label="播放"]').click();
    last = start = await next();
    while (last - start < 1330) {
      const now = await next();
      frames.push(now - last);
      last = now;
    }
    panel.querySelector('button[aria-label="暂停"]')?.click();
    await next();
    return { frames, renders, tasks, measured: last - start, step: Number(panel.querySelector('input[aria-label="演示进度"]').value),
      renderer: panel.dataset.renderer };
  } finally { observer.disconnect(); ctx.clearRect = clear; }
}

export async function run(data) {
  const { page, calls, opts, report, measure, shot, sample, button, collect } = data;
  const { start, send, ready, extras, figure, body } = ui(data);
  report.cases = [];
  await page.addInitScript(watch);
  await page.goto('/');
  await start('十一种实验 · 响应与画面');
  await collect('baseline-gc');
  for (let pass = 0; pass < opts.repeats; pass++) {
    for (const [kind, question] of examples) {
      const row = { pass: pass + 1, kind, ok: false };
      report.cases.push(row);
      await page.evaluate(() => { window.trace = []; });
      await measure(kind + ' · 离线生成 ' + row.pass, async () => {
        row.answerMs = await send(question);
        await ready(kind);
        row.frames = await page.evaluate(k => window.trace.filter(t => t.kind === k), kind);
        row.initial = row.frames.find(f => f.stream && f.visible) ?? row.frames.find(f => f.visible);
        assert.ok(row.initial?.visible > 0);
        const receipt = await page.evaluate(() => window.receipt);
        assert.ok(receipt?.approved >= receipt?.marker && receipt.marker >= receipt.began && row.initial.stream);
        row.endMarkerWait = Math.round((receipt.approved - receipt.marker) * 100) / 100;
        row.markerToFirst = row.initial.visible + row.endMarkerWait;
        const { mounted, loaded, submitted, interactive, visible } = row.initial;
        assert.ok(0 <= mounted && mounted <= loaded && loaded <= submitted && submitted <= interactive && submitted <= visible);
      });
      await extras();
      await body.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.waitForTimeout(240);
      const before = calls.length;
      await measure(kind + ' · 调参 ' + row.pass, async () => {
        row.input = await body.evaluate(controls);
        assert.deepEqual(row.input.mismatch, []);
        assert.ok(row.input.times.length >= 12);
        row.delay = quantiles(row.input.times);
        row.delayUpper = quantiles(row.input.upper);
        row.sync = quantiles(row.input.sync);
      });
      await button(figure, '重置').click();
      await page.waitForTimeout(110);
      await measure(kind + ' · 动画 ' + row.pass, async () => {
        row.animation = await body.evaluate(playback);
        const { renders, frames, measured } = row.animation;
        row.fps = Math.round(10000 * frames.length / measured) / 10;
        row.drawFps = Math.round(10000 * (renders.length - 1) / (renders.at(-1) - renders[0])) / 10;
        row.intervals = quantiles(frames);
        assert.ok(renders.length > 10 && row.animation.step >= 1);
      });
      row.newMessages = calls.length - before;
      assert.equal(row.newMessages, 0);
      if (pass === 0) await shot(String(report.cases.length).padStart(2, '0') + ' ' + kind);
      if (kind === 'solar') await sample(kind + '-' + row.pass);
      row.ok = true;
      console.log('✓', row.pass, kind, row.initial.stream ? '流式' : '入库', row.initial.interactive, 'ms 可交互',
        row.initial.visible, 'ms 首帧上界', row.delay, 'ms 调参', row.drawFps, 'FPS', row.animation.renderer);
    }
  }
  await collect('loaded-gc');
  await start('释放实验');
  await page.waitForTimeout(780);
  await collect('released-gc');
  assert.equal(await page.locator('.figure-stage canvas').count(), 0);
  assert.equal(calls.length, examples.length * opts.repeats);
  console.log('✓ 共计', calls.length, '次离线问答，播放与调整没有调用模型。');
}
