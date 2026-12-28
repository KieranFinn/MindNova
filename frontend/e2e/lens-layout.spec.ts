import { expect, test, type Page } from '@playwright/test';
import { addRoot, artifact, createRegion, currentTitle, regionId, send } from './helpers';

const graph = (p: Page) => p.locator('.graph-section');
const click = (p: Page, name: string) => graph(p).getByRole('button', { name, exact: true }).click();
const locate = async (p: Page, title: string) => {
  await click(p, '定位');
  await p.getByLabel('按标题查找').fill(title);
  await p.getByRole('dialog').getByRole('button', { name: title, exact: true }).click();
  await expect(currentTitle(p)).toHaveText(title);
};
async function more(p: Page, url: string, count: number) {
  for (let i = 1; i <= count; i++) {
    expect((await p.request.post(url + '/roots', { data: { title: '角度记录' + i } })).ok()).toBeTruthy();
  }
  await p.reload();
}
async function visible(p: Page) {
  return graph(p).locator('.lens-viewport .graph-canvas').evaluate(canvas => {
    const b = canvas.getBoundingClientRect();
    const cards = [...canvas.querySelectorAll('.react-flow__node-topic:not(.leaving)')].map(c => ({
      selected: c.classList.contains('selected'), r: c.getBoundingClientRect(),
    })).filter(({r}) => r.left >= b.left - .5 && r.top >= b.top - .5 && r.right <= b.right + .5 && r.bottom <= b.bottom + .5);
    return { count: cards.length, columns: new Set(cards.map(({ r }) => Math.round(r.x))).size,
      active: cards.some(c => c.selected), docked: canvas.parentElement!.parentElement!
        .querySelector('.lens-zoom .react-flow__controls')!.getBoundingClientRect().top >= b.bottom - .5 };
  });
}
test('无分类的多根主题在侧栏换列，缩放和重复定位可达，拖动只保存当前视图', async ({ page }) => {
  await page.goto('/');
  const name = '不同观测方向';
  await createRegion(page, name);
  const url = '/api/v1/regions/' + await regionId(page, name);
  await more(page, url, 46);
  const saved = async (endpoint: string) => (await page.request.get(url + endpoint)).json();
  const source = await saved('/layout');
  await click(page, '知识层级');
  const canvas = graph(page).locator('.lens-viewport .graph-canvas');
  await expect(canvas).toHaveAttribute('data-node-count', '47');
  await expect.poll(async () => (await visible(page)).count).toBeGreaterThanOrEqual(12);
  expect(await visible(page)).toMatchObject({ columns: 2, active: true, docked: true });
  await expect(canvas.locator('.react-flow__edge')).toHaveCount(0);
  await expect(canvas.locator('.has-research')).toHaveCount(0);
  await locate(page, '角度记录46');
  await expect.poll(async () => (await visible(page)).active).toBe(true);
  await canvas.hover();
  await page.mouse.wheel(0, -1300);
  await expect.poll(async () => (await visible(page)).active).toBe(false);
  await locate(page, '角度记录46');
  await expect.poll(async () => (await visible(page)).active).toBe(true);
  const old = await canvas.elementHandle();
  await click(page, '全屏');
  await expect.poll(async () => (await visible(page)).count).toBe(47);
  await expect(graph(page).locator('.lens-zoom')).toHaveCount(1);
  await click(page, '放大');
  await click(page, '适应画布');
  await expect.poll(async () => (await visible(page)).count).toBe(47);
  await click(page, '退出全屏');
  await expect.poll(async () => (await visible(page)).columns).toBe(2);
  expect(await old!.evaluate(el => el.isConnected)).toBe(true);
  await locate(page, name);
  await expect.poll(async () => (await visible(page)).active).toBe(true);
  const card = canvas.locator('.react-flow__node.selected');
  await expect(card).toContainText(name);
  const box = (await card.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const changed = page.waitForResponse(r => r.url().endsWith('/views/hierarchy') && r.request().method() === 'PUT');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 22, y, { steps: 6 });
  await page.mouse.up();
  expect((await changed).ok()).toBeTruthy();
  const manual = (await saved('/views/hierarchy')).positions;
  expect(manual).toHaveLength(1);
  await page.reload();
  await click(page, '知识层级');
  await expect(canvas).toHaveAttribute('data-node-count', '47');
  await click(page, '关系网');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const entrances = await page.evaluateHandle(() => {
    let count = 0;
    const entered = (event: AnimationEvent) => { if (event.animationName === 'node-in') count++; };
    document.addEventListener('animationstart', entered);
    return () => { document.removeEventListener('animationstart', entered); return count; };
  });
  await click(page, '看全部');
  await expect.poll(async () => (await visible(page)).count).toBeGreaterThanOrEqual(12);
  await expect(canvas.locator('.react-flow__edge')).toHaveCount(0);
  await canvas.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).filter(a => a.id === 'focus').map(a => a.finished)));
  expect(await entrances.evaluate(read => read())).toBe(0);
  await click(page, '全屏');
  await expect.poll(async () => (await visible(page)).count).toBe(47);
  await page.screenshot({ path: artifact('独立主题矩阵.png'), animations: 'disabled' });
  expect((await saved('/views/network')).positions).toEqual([]);
  expect((await saved('/views/hierarchy')).positions).toEqual(manual);
  expect(await saved('/layout')).toEqual(source);
});

test('真实分类与展示组共存，隐藏分类不借用原分支，关系网只显示保留的联系', async ({page}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '几何变换');
  await send(page, '不同几何变换中的中心与角度怎样确定？');
  const url = '/api/v1/regions/' + await regionId(page, '几何变换');
  await addRoot(page, '旋转');
  await send(page, '旋转这种几何变换中的中心与角度怎样确定？');
  await click(page, '寻找联系');
  const panel = page.getByRole('region', { name: '寻找联系' });
  await panel.getByRole('button', { name: '标注联系', exact: true }).click();
  await panel.getByLabel('联系类型').selectOption('hierarchy');
  await panel.getByRole('button', { name: '交换方向' }).click();
  await panel.getByLabel('判断理由').fill('旋转属于几何变换。');
  await panel.getByRole('button', { name: '保留联系' }).click();
  await expect(panel).toContainText('已保留联系');
  await panel.getByRole('button', { name: '关闭寻找联系' }).click();
  await more(page, url, 9);
  await click(page, '知识层级');
  const edges = graph(page).locator('.react-flow__edge');
  await expect(edges).toHaveCount(0);
  await click(page, '生成分类树');
  const modal = page.getByRole('dialog');
  await expect(modal).toContainText('1 条主线');
  await modal.getByRole('button', { name: '采用分类树' }).click();
  await expect(edges).toHaveCount(1);
  await click(page, '管理分组');
  await modal.getByLabel('主题名称').fill('补充记录');
  for (const title of ['角度记录1', '角度记录2']) await modal.getByLabel(title, { exact: true }).check();
  await modal.getByRole('button', { name: '保存分组' }).click();
  await expect(edges).toHaveCount(3);
  await click(page, '全屏');
  await expect.poll(async () => (await visible(page)).count).toBe(12);
  await page.screenshot({path: artifact('分类和展示组.png')});
  await graph(page).locator('.topic-group').click();
  await expect(modal.getByLabel('主题名称')).toHaveValue('补充记录');
  await modal.getByRole('button', {name: '取消'}).click();
  await click(page, '分类线');
  await expect(edges).toHaveCount(2);
  await click(page, '主题组');
  await expect(edges).toHaveCount(0);
  await click(page, '关系网');
  await expect(graph(page).locator('.network-wire')).toHaveCount(1);
  await expect.poll(async () => (await visible(page)).count).toBe(11);
  await click(page, '知识层级');
  await expect(edges).toHaveCount(3);
});
