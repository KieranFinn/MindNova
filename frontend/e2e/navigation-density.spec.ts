import { expect, test, type Page } from '@playwright/test';
import type { ConversationNode, TimelineStep } from '../src/shared/types';
import { artifact, changesThings, createRegion, nodeId, regionId } from './helpers';

const title = '海岛观察';
const axis = (page: Page) => page.getByRole('slider', { name: '时间轴' });

async function recorded(page: Page, count: number, edit?: (nodeId: string, steps: TimelineStep[]) => void) {
  await page.goto('/');
  await createRegion(page, title);
  const id = await regionId(page, title);
  const node = await nodeId(page, title);
  const sample = (i: number) => i ? '样方 ' + i : title;
  const history = Array.from({ length: count }, (_, i): TimelineStep => {
    const base = { seq: i + 1, nodeId: node, texts: [], inferred: false, at: new Date(1700000000000 + i * 60000).toISOString() };
    return i ? { ...base, kind: 'rename', data: { before: sample(i - 1), title: sample(i) } }
      : { ...base, kind: 'start', data: { title, name: title } };
  });
  edit?.(node, history);
  await page.route('**/regions/' + id + '/timeline', route => route.fulfill({ json: history }));
}

test('切换回放类别保留搜索词，只显示可到达的步骤，按住播放键不会反复暂停', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await recorded(page, 4, (nodeId, steps) => {
    const question = (i: number, text: string): TimelineStep =>
      ({ ...steps[i], nodeId, texts: [text], kind: 'sent', data: { question: text } });
    steps[1] = question(1, '如何观察珊瑚？');
    steps[2] = { ...steps[2], kind: 'knowledge', nodeId, texts: ['涨潮时的水位'], data: { cards: ['level'] } };
    steps[3] = question(3, '涨潮前后哪里水位差最大？');
  });
  await page.getByRole('button', { name: '回放', exact: true }).click();
  const play = page.locator('.timeline-play');
  await play.focus();
  for (let i = 0; i < 6; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(play).toHaveAccessibleName('暂停');
  const search = page.getByRole('searchbox', { name: '查找回放步骤' });
  await search.fill('涨潮');
  await expect(play).toHaveAccessibleName('播放');
  const type = page.getByRole('combobox', { name: '定位学习活动' });
  await expect(type.locator('option')).toHaveText(['全部', '对话', '知识与洞见', '结构']);
  await type.selectOption({ label: '对话' });
  await expect(axis(page)).toHaveValue('3');
  await expect(search).toHaveValue('涨潮');
  await expect(page.getByRole('button', { name: '下一个结果' })).toHaveCount(0);
  await type.selectOption({ label: '知识与洞见' });
  await expect(axis(page)).toHaveValue('2');
  await type.selectOption({ label: '结构' });
  await expect(axis(page)).toHaveValue('2');
  await expect(search).toHaveValue('涨潮');
});

test('长回放只画附近步骤，键盘跳到两端和快速定位时当前行都可见，减少动态效果时先停住', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await recorded(page, 5500);
  const writes: string[] = [];
  page.on('request', request => { if (changesThings(request)) writes.push(request.url()); });
  await page.getByRole('button', { name: '回放', exact: true }).click();
  const list = page.getByRole('list', { name: '全部步骤' });
  const selected = list.locator('[aria-current="step"]');
  const verify = async (index: number) => {
    await expect(axis(page)).toHaveValue(String(index));
    await expect(list.locator('li:has([aria-current="step"])')).toHaveAttribute('aria-posinset', String(index + 1));
    await expect(selected).toBeInViewport({ ratio: .98 });
    expect(await list.getByRole('button').count()).toBeLessThan(120);
  };
  await verify(0);
  await expect(page.getByRole('button', { name: '播放', exact: true })).toBeVisible();
  await selected.focus();
  for (const [key, index] of [['End', 5499], ['ArrowUp', 5498], ['Home', 0], ['ArrowRight', 1]] as const) {
    await page.keyboard.press(key);
    await verify(index);
    await expect(selected).toBeFocused();
  }
  await page.keyboard.press('PageDown');
  expect(Number(await axis(page).inputValue())).toBeGreaterThan(1);
  await page.keyboard.press('PageUp');
  await verify(1);
  // 不能只等最终位置。连续快拖时中间每一帧也必须有步骤，不能只留下高亮行。
  const gaps = await axis(page).evaluate(async input => {
    const steps = document.querySelector('.replay-steps')!;
    const box = steps.getBoundingClientRect();
    const update = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const blanks: number[] = [];
    for (const i of [5110, 3, 4019, 266, 5380, 1797, 220]) {
      update.call(input, i);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise(requestAnimationFrame);
      const middle = document.elementFromPoint(box.left + 52, box.top + box.height / 2);
      if (!middle?.closest('.replay-steps button')) blanks.push(i);
    }
    return blanks;
  });
  expect(gaps).toEqual([]);
  await verify(220);
  const search = page.getByRole('searchbox', { name: '查找回放步骤' });
  await search.fill('样方 4698');
  await search.press('Enter');
  await verify(4698);
  await expect(search).toBeFocused();
  await page.getByRole('button', { name: '上一个结果' }).click();
  await verify(4699);
  await expect(page.locator('.replay-map .react-flow__node')).toHaveText(/样方 4699/);
  await page.screenshot({ path: artifact('dense-replay.png') });
  expect(writes).toEqual([]);
});

test('暂停和最小化期间不消耗回放时长，倍速从剩余时长继续', async ({ page }) => {
  const time = Date.now();
  await page.clock.install({ time: new Date(time) });
  await recorded(page, 5);
  await page.clock.pauseAt(new Date(time + 60000));
  const click = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
    .evaluate((button: HTMLButtonElement) => button.click());
  const hide = (value: boolean) => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  }, value);
  await click('回放');
  await expect(axis(page)).toHaveValue('0');
  await page.clock.runFor(700);
  await hide(true);
  await page.clock.runFor(3200);
  await expect(axis(page)).toHaveValue('0');
  await hide(false);
  await click(/播放速度 1 倍/);
  await page.clock.runFor(400);
  await expect(axis(page)).toHaveValue('0');
  await click('暂停');
  await page.clock.runFor(2000);
  await expect(axis(page)).toHaveValue('0');
  await click('播放');
  await page.clock.runFor(80);
  await expect(axis(page)).toHaveValue('1');
  await page.clock.runFor(700);
  await expect(axis(page)).toHaveValue('1');
  await page.clock.runFor(120);
  await expect(axis(page)).toHaveValue('2');
});

test('深层路径的首尾与相邻项都可达，展开时留在用户正在看的上层', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '海岛样方');
  const id = await regionId(page, '海岛样方');
  const url = '/api/v1/regions/' + id + '/nodes';
  const [root]: ConversationNode[] = await (await page.request.get(url)).json();
  const key = (i: number) => i ? 'sample-' + i : root.id;
  const nodes = Array.from({ length: 1000 }, (_, i): ConversationNode => i ? {
    ...root, title: '样方 ' + i, id: key(i), depth: i, parentId: key(i - 1),
    sources: [{ sourceId: key(i - 1), kind: 'lift', through: null }],
  } : root);
  await page.route('**' + url, route => route.fulfill({ json: nodes }));
  await page.route(/\/nodes\/sample-[^/]+\/messages(?:\?regionId=[^&]+)?$/, route => route.fulfill({ json: [] }));
  await page.route('**/nodes/sample-*/context/estimate', route => route.fulfill({ json: { total: 0, limit: 16000, parts: [] } }));
  await page.reload();
  const tree = page.getByRole('list', { name: '思维脉络' });
  const start = tree.getByRole('button', { name: '折叠 海岛样方' });
  await expect(start).toBeVisible();
  await start.press('End');
  await expect(tree.getByRole('button', { name: '样方 999', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(tree.getByRole('button', { name: '样方 998', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(tree.getByRole('button', { name: '海岛样方', exact: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(tree.getByRole('button', { name: '样方 999', exact: true })).toBeInViewport();
  await tree.getByRole('button', { name: '样方 999', exact: true }).click();
  await page.getByRole('button', { name: '查看完整路径' }).click();
  const path = page.getByRole('dialog', { name: '完整路径' }).getByRole('list');
  await path.getByRole('button').first().focus();
  await page.keyboard.press('End');
  await expect(path.getByRole('button', { name: '海岛样方' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(path.getByRole('button', { name: '样方 1', exact: true })).toBeFocused();
  await path.evaluate(el => el.scrollTop = (el.scrollHeight - el.clientHeight) / 2);
  await expect(path.getByRole('button', { name: '样方 500', exact: true })).toBeInViewport();
  await page.keyboard.press('ArrowUp');
  await expect(path.getByRole('button', { name: '样方 2', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await tree.evaluate(el => el.scrollTop = 0);
  await start.click();
  await expect(tree.getByRole('listitem')).toHaveCount(1);
  await tree.getByRole('button', { name: '展开 海岛样方' }).click();
  await expect(start).toBeInViewport();
  await expect(tree.getByRole('button', { name: '样方 1', exact: true })).toBeInViewport();
});
