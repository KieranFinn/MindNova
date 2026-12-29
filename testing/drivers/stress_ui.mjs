// 浏览器内部计时，扣掉驱动通信开销。历史切换门槛与 frontend/e2e/speed.spec.ts 同一场景和统计定义。
import { verifyReplay, verifyViewport } from './stress_viewport.mjs';
import { expandRegions } from './ui_regions.mjs';

/** 快速切换后还会平移至焦点，截图前核对选中节点已进入画布，且位置不再漂移。 */
async function settle(ui, scope, expected = null) {
  const canvas = ui.page.locator(scope + ' .graph-canvas');
  const selected = canvas.locator('.react-flow__node.selected:not(.leaving)');
  await ui.until('选中节点进入画布', async () => {
    if (await selected.count() !== 1) return false;
    if (expected && await selected.getAttribute('data-id') !== expected) return false;
    const rect = await canvas.boundingBox();
    const item = await selected.boundingBox();
    if (!item || !rect) return false;
    const x = item.x + item.width / 2;
    const y = item.y + item.height / 2;
    return rect.x < x && x < rect.x + rect.width && rect.y < y && y < rect.y + rect.height;
  });
  await ui.still(selected);
}

async function visit(ui, { region, ids, baseline }) {
  const { page } = ui;
  const row = page.getByTestId('region-' + region);
  if (!await row.count()) await expandRegions(page);
  await row.waitFor({ state: 'attached' });
  if (!(await row.evaluate((element) => element.classList.contains('active')))) {
    await row.locator('.region-select').click();
  }
  await page.waitForFunction((expected) => {
    const graph = [...document.querySelectorAll('.graph-section .react-flow__node:not(.leaving)')];
    const found = new Set(graph.map((node) => node.dataset.id));
    const tree = new Set([...document.querySelectorAll('[data-testid^="tree-node-"]:not(.leaving)')].map((item) => item.dataset.testid.replace('tree-node-', '')));
    if (tree.size !== expected.length || !expected.every((id) => tree.has(id))) return false;
    if (expected.length <= 320) return graph.length === expected.length && expected.every((id) => found.has(id));
    return graph.length > 0 && [...found].every((id) => tree.has(id));
  }, ids);
  const elapsed = await page.evaluate(async (historical) => {
    const buttons = [...document.querySelectorAll('.tree-select')];
    const targets = historical ? buttons.slice(20, 40) : buttons.slice(1, 21);
    if (targets.length !== Math.min(20, buttons.length - 1)) throw new Error('切换目标没有载入');
    const times = [];
    for (const button of targets) {
      const started = performance.now();
      button.click();
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      if (document.querySelector('.breadcrumbs .current')?.textContent !== button.textContent) throw new Error('没有切换');
      times.push(performance.now() - started);
    }
    return times.sort((a, b) => a - b);
  }, baseline);
  if (baseline) return { baselineSwitchMs: elapsed[Math.floor(elapsed.length / 2)] };
  const input = page.locator('.composer textarea').first();
  await input.waitFor();
  const render = await input.evaluate(async (textarea) => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    const type = async (value) => {
      set.call(textarea, value);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      if (textarea.value !== value) throw new Error('输入框内容丢失');
    };
    const started = performance.now();
    await type('观察一轮学习率变化');
    const elapsed = performance.now() - started;
    await type('');
    return elapsed;
  });
  await settle(ui, '.graph-section');
  return { switchMs: elapsed, inputToRenderMs: render, domNodes: await page.locator('*').count() };
}

async function replay(ui, { ids, steps, scene }) {
  const { page } = ui;
  const started = performance.now();
  await page.getByRole('button', { name: '回放', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '演化回放' });
  await dialog.getByRole('button', { name: '暂停' }).click();
  const replayOpenMs = performance.now() - started;
  const slider = dialog.getByRole('slider', { name: '时间轴' });
  if (Number(await slider.getAttribute('max')) !== steps - 1) throw new Error('时间轴长度与历史不符');
  const seekMs = [];
  for (const index of [0, Math.floor(steps / 2), steps - 1]) {
    const before = performance.now();
    await slider.fill(String(index));
    await page.waitForFunction((i) => document.querySelector('.timeline-where strong')?.textContent === String(i + 1), index);
    seekMs.push(performance.now() - before);
    await page.waitForFunction((i) => {
      const list = document.querySelector('.replay-steps');
      const row = list.querySelector('[aria-current="step"]')?.closest('li');
      if (!row) return false;
      const position = row.getAttribute('aria-posinset');
      if (position && Number(position) !== i + 1) return false;
      const item = row.getBoundingClientRect();
      const box = list.getBoundingClientRect();
      return item.top >= box.top - 1 && item.bottom <= box.bottom + 1;
    }, index);
  }
  await page.waitForFunction((expected) => {
    const seen = new Set([...document.querySelectorAll('.replay .react-flow__node:not(.leaving)')].map((item) => item.dataset.id));
    if (expected.length <= 320) return seen.size === expected.length && expected.every((id) => seen.has(id));
    return seen.size > 0 && seen.has(expected.at(-1)) && [...seen].every((id) => expected.includes(id));
  }, ids);
  const replayDomNodes = await page.locator('*').count();
  let rewindPeakNodes;
  if (steps > 1000) {
    const list = dialog.getByRole('list', { name: '全部步骤' });
    const rendered = await list.getByRole('button').count();
    if (rendered > 100) throw new Error('回放同时载入了过多步骤');
    await list.evaluate((element) => { element.scrollTop = 0; });
    await list.locator('li[aria-posinset="1"] button').click();
    await page.waitForFunction(() => document.querySelector('.timeline-where strong')?.textContent === '1');
    rewindPeakNodes = await page.evaluate(async () => {
      const count = () => document.querySelectorAll('.replay .react-flow__node').length;
      let peak = count();
      for (let index = 0; index < 8; index += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        peak = Math.max(peak, count());
      }
      return peak;
    });
    if (rewindPeakNodes > 320) throw new Error('跳回开头时瞬间重建大量节点：' + rewindPeakNodes);
    await slider.fill(String(steps - 1));
    await page.waitForFunction((max) => document.querySelector('.timeline-where strong')?.textContent === String(max), steps);
  }
  await settle(ui, '.replay', ids.at(-1));
  const checked = ids.length > 320 ? await verifyReplay(page, scene) : {};
  return { replayOpenMs, seekMs, replayDomNodes, rewindPeakNodes, ...checked };
}

export const stress = {
  'stress.visit': visit, 'stress.replay': replay,
  'stress.viewport': (ui, { scene }) => verifyViewport(ui, scene, settle),
};
