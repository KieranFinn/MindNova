import { expandRegions } from './helpers';
import { expect, test, type Page } from '@playwright/test';
import { addRoot, answers, artifact, composer, createRegion, currentTitle, regionId, selectTreeNode, rootAction } from './helpers';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const shelf = (page: Page) => page.getByRole('button', { name: /^未发送的草稿/ });
const title = '梯度下降';
const original = '这个起点的原草稿不能被改动';

async function enter(page: Page) {
  await page.goto('/');
  await createRegion(page, title);
  const id = await regionId(page, title);
  await composer(page).fill(original);
  return '/api/v1/regions/' + id;
}

for (const submit of [true, false]) {
  test('同级没有建成，' + (submit ? '已按发送的提问' : '未发送的改写') + '可找回且不交给其他节点', async ({ page }) => {
    const region = await enter(page);
    const release = Promise.withResolvers<void>();
    const question = '如果损失曲面不光滑，应该怎样选步长？';
    let temp = '';
    const calls: string[] = [];
    page.on('request', req => {
      const path = new URL(req.url()).pathname;
      if ((temp && path.includes('/' + temp + '/')) || (req.method() === 'POST' && path.endsWith('/messages'))) calls.push(path);
    });
    await page.route('**/regions/*/roots', async route => {
      temp = route.request().postDataJSON().id;
      await release.promise;
      await route.fulfill({ status: 500, json: { detail: '同级没有写入' } });
    });
    try {
      await addRoot(page, '未保存的起点');
      await composer(page).fill(question);
      if (submit) {
        await composer(page).press('Enter');
        await expect(page.locator('.message.user')).toContainText(question);
      }
    } finally { release.resolve(); }
    await expect(page.locator('.global-error')).toContainText('同级没有写入');
    await expect(currentTitle(page)).toHaveText(title);
    await expect(composer(page)).toHaveValue(original);
    await expect(button(page, '找回草稿')).toBeVisible({ timeout: 3000 });
    expect(temp).toBeTruthy();
    await expect(page.getByRole('alert')).not.toContainText(question);
    if (submit) await page.screenshot({ path: artifact('写入被拒-找回入口.png'), animations: 'disabled' });
    await button(page, '找回草稿').click();
    const draft = page.getByRole('textbox', { name: '未发送的草稿 1' });
    await expect(draft).toHaveValue(question);
    await expect(draft).not.toBeEditable();
    if (submit) await page.screenshot({ path: artifact('写入被拒-找回问题.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(draft).toHaveCount(0);
    await page.reload();
    await expect(composer(page)).toHaveValue(original);
    await expect(shelf(page)).toBeVisible();
    await shelf(page).click();
    await expect(draft).toHaveValue(question);
    await button(page, '删除草稿').click();
    await button(page, '取消').click();
    await expect(draft).toHaveValue(question);
    await button(page, '删除草稿').click();
    await button(page, '确认删除').click();
    await expect(draft).toHaveCount(0);
    await page.reload();
    await expect(composer(page)).toHaveValue(original);
    await expect(shelf(page)).toHaveCount(0);
    expect(calls).toEqual([]);
    expect(await (await page.request.get(region + '/nodes')).json()).toHaveLength(1);
  });
}

test('抽象写入被拒绝，父主题和虚节点里的两份改写分开保留，窄屏能选中复制', async ({ page }) => {
  await enter(page);
  const release = Promise.withResolvers<void>();
  const notes = ['父主题上的想法', '请从一个反例说明牛顿法为什么会发散。'];
  await page.route('**/abstract/apply', async route => {
    await release.promise;
    await route.fulfill({ status: 409, json: { detail: '预览已过期' } });
  });
  try {
    const graph = page.locator('.graph-section');
    await rootAction(page, '向上归纳');
    await button(page, '开始归纳').click();
    await button(page, '采用归纳').click();
    await expect(currentTitle(page)).toHaveText('优化方法');
    await composer(page).fill(notes[0]);
    await graph.locator('.react-flow__node').filter({ hasText: '牛顿法' }).click();
    await composer(page).press('Tab');
    await expect(composer(page)).toHaveValue(/牛顿法/);
    await composer(page).fill(notes[1]);
  } finally { release.resolve(); }
  await expect(currentTitle(page)).toHaveText(title);
  await expect(composer(page)).toHaveValue(original);
  await page.setViewportSize({ width: 340, height: 568 });
  await button(page, '找回草稿').click();
  const dialog = page.getByRole('dialog', { name: '未发送的草稿' });
  const texts = dialog.getByRole('textbox');
  await expect(texts).toHaveCount(2);
  expect(await texts.evaluateAll(items => items.map(item => (item as HTMLTextAreaElement).value).sort())).toEqual([...notes].sort());
  expect(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1)).toBeTruthy();
  await page.screenshot({ path: artifact('抽象失败-两份草稿.png'), animations: 'disabled' });
  // 没有剪贴板权限时仍可手动选中复制。
  await page.evaluate(() => { Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }); });
  await dialog.getByRole('button', { name: '复制草稿' }).last().click();
  await expect(dialog.getByText('复制失败')).toBeVisible();
  await expect(texts).toHaveCount(2);
  // 用隔离剪贴板逐字比对，不接触电脑上的剪贴板。
  await page.evaluate(() => {
    let saved = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => { saved = text; }, readText: async () => saved },
    });
  });
  const item = texts.first();
  await dialog.getByRole('button', { name: '复制草稿' }).first().click();
  await expect(dialog.getByText('已复制')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toEqual(await item.inputValue());
  await page.keyboard.press('Escape');
  await expect(composer(page)).toHaveValue(original);
});

test('同级已建成却丢回执，核对期间排队的提问只发一次，不产生未发送草稿', async ({ page }) => {
  const region = await enter(page);
  const check = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const question = '在线学习时如何取小批量的大小？';
  const posts: string[] = [];
  const events: string[] = [];
  let peer = '';
  page.on('request', req => {
    if (!peer) return;
    const { pathname } = new URL(req.url());
    if (pathname.includes('/nodes/' + peer + '/')) events.push(pathname);
    if (req.method() === 'POST' && pathname.endsWith('/messages')) posts.push(pathname);
  });
  await page.route('**/regions/*/nodes', async route => {
    if (peer) {
      check.resolve();
      await release.promise;
    }
    await route.continue();
  });
  await page.route('**/regions/*/roots', async route => {
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    peer = (await response.json()).id;
    await route.fulfill({ status: 503, json: { detail: '桥接中断' } });
  });
  try {
    await addRoot(page, '小批量');
    await check.promise;
    await composer(page).fill(question);
    await composer(page).press('Enter');
    await expect(page.locator('.message.user')).toContainText(question);
    await expect(page.locator('.thinking')).toBeVisible();
    expect(events).toEqual([]);
  } finally { release.resolve(); }
  // 首批字已经可见时回复仍可能在写入。刷新中断回答有单独用例，这里验证提交后的轮数和幂等性。
  await expect(answers(page)).toHaveCount(1);
  await expect(answers(page)).toContainText('在线学习');
  await expect(shelf(page)).toHaveCount(0);
  await page.reload();
  await expect(currentTitle(page)).toHaveText('小批量');
  await expect(page.locator('.message.user')).toHaveCount(1);
  await expect(page.locator('.message.user').getByText(question, { exact: true })).toHaveCount(1);
  await expect(composer(page)).toHaveValue('');
  await expect(shelf(page)).toHaveCount(0);
  expect(posts).toEqual(['/api/v1/nodes/' + peer + '/messages']);
  const nodes = await (await page.request.get(region + '/nodes')).json();
  expect(nodes).toHaveLength(2);
  expect(nodes.find((n: { id: string }) => n.id === peer).rounds).toBe(1);
});

test('分支没建成，切到别的区域后找回改写，主动清空的输入不恢复', async ({ page }) => {
  const firstId = (await enter(page)).split('/').pop();
  await createRegion(page, '回归分析');
  const otherId = await regionId(page, '回归分析');
  await composer(page).fill('另一份不相关的草稿');
  await expandRegions(page);
  await page.getByTestId('region-' + firstId).locator('.region-select').click();
  await expect(composer(page)).toHaveValue(original);
  await composer(page).press('Enter');
  await expect(page.locator('.message.assistant')).toBeVisible();
  const block = Promise.withResolvers<void>();
  await page.route('**/children', async route => {
    await block.promise;
    await route.fulfill({ status: 500, json: { detail: '分支没有保存' } });
  });
  try {
    await button(page, '从这里分支').click();
    await page.getByRole('textbox', { name: '分支标题' }).fill('随手一问');
    await button(page, '创建分支').click();
    await expect(currentTitle(page)).toHaveText('随手一问');
    await composer(page).fill('分支里刚写的字');
    await expandRegions(page);
    await page.getByTestId('region-' + otherId).locator('.region-select').click();
  } finally { block.resolve(); }
  await expect(currentTitle(page)).toHaveText('回归分析');
  await expect(composer(page)).toHaveValue('另一份不相关的草稿');
  await button(page, '找回草稿').click();
  await expect(page.getByRole('textbox', { name: '未发送的草稿 1' })).toHaveValue('分支里刚写的字');
  await page.keyboard.press('Escape');
  const end = Promise.withResolvers<void>();
  await page.route('**/regions/*/roots', async route => {
    await end.promise;
    await route.fulfill({ status: 500, json: { detail: '这一次没写成' } });
  });
  try {
    await addRoot(page, '清空');
    await composer(page).fill('不用留');
    await composer(page).clear();
  } finally { end.resolve(); }
  await expect(page.locator('.global-error')).toContainText('这一次没写成');
  await expect(composer(page)).toHaveValue('另一份不相关的草稿');
  await expect(shelf(page)).toContainText('1');
  await button(page, '找回草稿').click();
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveCount(1);
});

test('两个窗口分别改写同一片图的不同节点，重新打开后都能接着写', async ({ page }) => {
  const region = await enter(page);
  await addRoot(page, '分批训练');
  await expect.poll(async () => (await (await page.request.get(region + '/nodes')).json()).length).toBe(2);
  const second = await page.context().newPage();
  try {
    await second.goto('/');
    await expect(currentTitle(second)).toHaveText('分批训练');
    await selectTreeNode(second, title);
    await expect(composer(second)).toHaveValue(original);
    await composer(page).fill('留在第一个窗口的同级提问');
    await expect(composer(page)).toHaveValue('留在第一个窗口的同级提问');
    await composer(second).fill('第二个窗口改写的最早提问');
    await expect(composer(second)).toHaveValue('第二个窗口改写的最早提问');
    await page.reload();
    await expect(currentTitle(page)).toHaveText(title);
    await expect(composer(page)).toHaveValue('第二个窗口改写的最早提问');
    await selectTreeNode(page, '分批训练');
    await expect(composer(page)).toHaveValue('留在第一个窗口的同级提问', { timeout: 3000 });
    await expect(shelf(page)).toHaveCount(0);
  } finally { await second.close(); }
});
