import { nodeActions } from './helpers';
import { expandRegions } from './helpers';
import { expect, test, type Page, type Route } from '@playwright/test';
import { answers, branchLast, composer, createRegion, currentTitle, regionId, selectTreeNode, send, rootAction } from './helpers';

/** 后台故意慢这么久；界面要在它回话之前就动起来。 */
const SLOW = 2500;
/** 点下去之后，最迟这么久就要看到变化。 */
const SOON = { timeout: 500 };

const own = (name: string) => `${name}${test.info().repeatEachIndex || ''}`;
const graph = (page: Page) => page.locator('.graph-section');
const drawn = (page: Page, title: string) => graph(page).locator('.react-flow__node:not(.leaving)').filter({ hasText: title });

/** 界面跑在后台前面时，最容易去读还不存在的东西。 */
function refusals(page: Page): string[] {
  const list: string[] = [];
  page.on('response', (item) => { if (item.status() >= 400) list.push(`${item.status()} ${item.url()}`); });
  return list;
}

/** 改动类的请求一律慢下来，或者干脆失败。 */
async function make(page: Page, url: string, how: 'slow' | 'broken') {
  await page.route(url, async (route: Route) => {
    if (route.request().method() === 'GET') return route.continue();
    await new Promise((done) => { setTimeout(done, how === 'slow' ? SLOW : 700); });
    return how === 'slow' ? route.continue() : route.fulfill({ status: 500, json: { detail: '后台出了问题' } });
  });
}

test('后台再慢，点下去图谱也马上就动：新建、分支、追问、同级', async ({ page }) => {
  const refused = refusals(page);
  await page.goto('/');
  await createRegion(page, own('马上动'));
  await send(page, '第一个问题');
  await make(page, '**/api/v1/regions', 'slow');
  await make(page, '**/children', 'slow');
  await make(page, '**/roots', 'slow');

  await page.getByRole('button', { name: '从这里分支' }).click();
  await page.getByRole('textbox', { name: '分支标题' }).fill('先长出来');
  await page.getByRole('button', { name: '创建分支', exact: true }).click();
  await expect(drawn(page, '先长出来')).toBeVisible(SOON);
  await expect(currentTitle(page)).toHaveText('先长出来', SOON);
  await expect(composer(page)).toBeFocused();
  // 分支还没建好就能提问，会自己排队
  await composer(page).fill('建好之前就问');
  await composer(page).press('Enter');
  await expect(page.locator('.message.user')).toContainText('建好之前就问', SOON);
  await expect(page.locator('.thinking')).toBeVisible(SOON);
  await expect(answers(page)).toHaveCount(1);
  await expect(drawn(page, '先长出来')).toContainText('1 轮');

  await page.getByRole('button', { name: '追问建议' }).click();
  await page.getByRole('textbox', { name: '自己写一个追问' }).fill('追着问');
  await page.getByRole('button', { name: '分支追问' }).click();
  await expect(drawn(page, '追着问')).toBeVisible(SOON);
  await expect(page.locator('.message.user')).toContainText('追着问', SOON);
  await expect(answers(page)).toHaveCount(1);

  await rootAction(page, '新思路');
  await page.getByRole('textbox', { name: '思路名称' }).fill('并排的起点');
  await page.getByRole('button', { name: '开始对话' }).click();
  await expect(drawn(page, '并排的起点')).toBeVisible(SOON);
  await expect(page.getByRole('dialog')).toHaveCount(0, SOON);

  await page.getByRole('button', { name: '＋ 新建' }).click();
  await page.getByRole('textbox', { name: '区域名称' }).fill(own('马上建'));
  await page.getByRole('button', { name: '创建区域', exact: true }).click();
  await expect(currentTitle(page)).toHaveText(own('马上建'), SOON);
  await expect(drawn(page, own('马上建'))).toBeVisible(SOON);
  await page.waitForTimeout(SLOW + 500);
  await page.reload();
  await expect(drawn(page, own('马上建'))).toBeVisible();
  await expandRegions(page);
  await page.locator('.region-select').filter({ has: page.getByText(own('马上动'), { exact: true }) }).click();
  await expect(graph(page).locator('.react-flow__node')).toHaveCount(4);
  expect(refused).toEqual([]);
});

test('抽象：点开始线就往上汇，点采用图谱就长；确认关联、删除也是点了就动', async ({ page }) => {
  const refused = refusals(page);
  await page.goto('/');
  await createRegion(page, '梯度下降'); // 离线示例精确匹配这个标题，重复执行也保持相同输入
  await send(page, '第一个问题');
  await make(page, '**/abstract', 'slow');
  await make(page, '**/abstract/apply', 'slow');
  await make(page, '**/confirm', 'slow');
  await rootAction(page, '向上归纳');
  await page.getByRole('button', { name: '开始归纳' }).click();
  await expect(page.locator('.converge-core')).toBeVisible(SOON);
  await expect(page.locator('.converge-threads path')).toHaveCount(1, SOON);
  const before = await graph(page).locator('.react-flow__node').count();
  await page.getByRole('button', { name: '采用归纳' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, SOON);
  await expect.poll(() => graph(page).locator('.react-flow__node').count(), SOON).toBeGreaterThan(before);
  const candidate = graph(page).locator('.react-flow__node.virtual').first();
  await expect(candidate).toBeVisible(SOON);
  // 预设提问随预览一起返回，保存很慢时也可以先改写
  await candidate.click();
  await expect(composer(page)).toHaveAttribute('placeholder', /牛顿法.*发散/);
  await send(page, '自己改写的问题');
  const title = (await currentTitle(page).textContent())!;
  await page.getByRole('button', { name: '确认关联' }).click();
  await expect(drawn(page, title)).not.toHaveClass(/virtual/, SOON);
  await expect(page.locator('.confirm-link')).toHaveCount(0, SOON);

  await make(page, '**/nodes/*', 'slow');
  await nodeActions(page, title);
  await page.getByRole('button', { name: `删除节点 ${title}` }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await expect(drawn(page, title)).toHaveCount(0, SOON);
  await page.waitForTimeout(SLOW + 700);
  await expect(drawn(page, title)).toHaveCount(0);
  expect(refused).toEqual([]);
});

test('灵感胶囊：回车就在列表里，删除就收走，落下不等后台', async ({ page }) => {
  const refused = refusals(page);
  await page.goto('/');
  await createRegion(page, own('慢吞吞的后台'));
  await make(page, '**/capsules**', 'slow');
  await make(page, '**/capsules/**', 'slow');
  const box = page.getByRole('region', { name: '灵感胶囊' });
  const row = box.locator('.capsule-row:not(.leaving)').filter({ hasText: own('马上记下') });
  await box.getByRole('textbox', { name: '新的灵感' }).fill(own('马上记下'));
  await box.getByRole('textbox', { name: '新的灵感' }).press('Enter');
  await expect(row).toBeVisible(SOON);
  await expect(page.locator('.message.user')).toContainText(own('马上记下'), SOON);
  await expect(answers(page)).toHaveCount(1);
  await page.getByRole('button', { name: `放进「${own('慢吞吞的后台')}」→` }).click();
  await expect(drawn(page, own('马上记下'))).toBeVisible(SOON);
  await expect(row).toHaveCount(0, SOON);
  await page.waitForTimeout(SLOW + 500);
  await expect(drawn(page, own('马上记下'))).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(refused).toEqual([]);
});

test('没存成就退回原样，说明原因，写过的字不丢', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, own('会退回去'));
  await send(page, '第一个问题');
  await page.getByRole('button', { name: '从这里分支' }).click();
  await page.getByRole('textbox', { name: '分支标题' }).fill('原来就有');
  await page.getByRole('button', { name: '创建分支', exact: true }).click();
  await expect(currentTitle(page)).toHaveText('原来就有');
  await selectTreeNode(page, own('会退回去'));
  await make(page, '**/children', 'broken');
  await make(page, '**/nodes/*', 'broken');
  await make(page, '**/capsules', 'broken');
  await make(page, '**/api/v1/regions', 'broken');
  const notice = page.getByRole('alert');

  await page.getByRole('button', { name: '追问建议' }).click();
  await page.getByRole('textbox', { name: '自己写一个追问' }).fill('会失败的追问');
  await page.getByRole('button', { name: '分支追问' }).click();
  await expect(drawn(page, '会失败的追问')).toBeVisible(SOON);
  await expect(notice).toContainText('后台出了问题');
  await expect(drawn(page, '会失败的追问')).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText(own('会退回去'));
  await expect(composer(page)).toHaveValue('会失败的追问');
  await page.getByRole('button', { name: '关闭提示' }).click();

  await selectTreeNode(page, '原来就有');
  await nodeActions(page, '原来就有');
  await page.getByRole('button', { name: '删除节点 原来就有' }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await expect(drawn(page, '原来就有')).toHaveCount(0, SOON);
  await expect(notice).toContainText('后台出了问题');
  await expect(drawn(page, '原来就有')).toBeVisible();
  await page.getByRole('button', { name: '关闭提示' }).click();

  const idea = page.getByRole('textbox', { name: '新的灵感' });
  await idea.fill('会失败的灵感');
  await idea.press('Enter');
  await expect(notice).toContainText('后台出了问题');
  await expect(idea).toHaveValue('会失败的灵感');
  await expect(page.locator('.capsule-row:not(.leaving)').filter({ hasText: '会失败的灵感' })).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText(own('会退回去'));
  await page.getByRole('button', { name: '关闭提示' }).click();

  await page.getByRole('button', { name: '＋ 新建' }).click();
  await page.getByRole('textbox', { name: '区域名称' }).fill('会失败的区域');
  await page.getByRole('button', { name: '创建区域', exact: true }).click();
  await expect(currentTitle(page)).toHaveText('会失败的区域', SOON);
  await expect(notice).toContainText('后台出了问题');
  await expect(page.locator('.region-row:not(.leaving)').filter({ hasText: '会失败的区域' })).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText(own('会退回去'));
  await expect(graph(page).locator('.react-flow__node:not(.leaving)')).toHaveCount(2);
});

async function reloadBranch(page: Page, region: string, lag: number, pause?: () => Promise<void>) {
  await createRegion(page, region);
  await send(page, '先从这里分出去');
  const url = `/api/v1/regions/${await regionId(page, region)}/nodes`;
  const before = lag && await page.request.get(url);
  const count = { posts: 0, delivered: 0, url };
  let signal!: (ok: boolean) => void;
  let finish!: () => void;
  const committed = new Promise<boolean>(resolve => { signal = resolve; });
  const release = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/children', async route => {
    count.posts++;
    const saved = await route.fetch();
    signal(saved.ok());
    await release;
    // 刷新会断开旧页面的连接。后端已经提交，不能让旧页面再把最后的选择改回去。
    await route.fulfill({ response: saved }).catch(() => undefined);
  });
  try {
    await branchLast(page, '刚写好的分支');
    expect(await committed).toBe(true);
    await composer(page).fill('留在这一步');
    const until = Date.now() + lag;
    if (before) await page.route('**' + url, async route => {
      if (count.delivered && Date.now() >= until) {
        await pause?.();
        return route.continue();
      }
      count.delivered++;
      await route.fulfill({ response: before });
    });
    await page.reload();
  } finally {
    finish();
  }
  return count;
}

for (const [label, lag] of [['', 0], ['列表滞后', 1], ['列表滞后两秒半', SLOW]] as const) {
  test('分支已写入但响应还在途中，立即刷新仍停在分支并保留草稿' + (label ? '（' + label + '）' : ''), async ({ page }) => {
    await page.goto('/');
    const count = await reloadBranch(page, own(label || '回答前刷新'), lag);
    await expect(currentTitle(page)).toHaveText('刚写好的分支');
    await expect(composer(page)).toHaveValue('留在这一步');
    expect(count.posts).toBe(1);
    if (lag === SLOW) expect(count.delivered).toBeGreaterThan(1);
    else expect(count.delivered).toBe(lag);
  });
}

test('刷新后的复查还没返回，仍然能直接切换区域并输入', async ({ page }) => {
  await page.goto('/');
  const alternate = own('现在改选这里');
  await createRegion(page, alternate);
  let ready!: () => void;
  let finish!: () => void;
  const reading = new Promise<void>(resolve => { ready = resolve; });
  const release = new Promise<void>(resolve => { finish = resolve; });
  const count = await reloadBranch(page, own('暂时拿不到新清单'), 1, async () => {
    ready();
    await release;
  });
  await reading;
  const late = page.waitForResponse(response => response.url().endsWith(count.url));
  try {
    await expandRegions(page);
    await page.locator('.region-select').filter({ hasText: alternate }).click();
    await expect(currentTitle(page)).toHaveText(alternate, { timeout: 1500 });
    await composer(page).fill('这份草稿在另一个区域');
  } finally {
    finish();
  }
  await late;
  await expect(currentTitle(page)).toHaveText(alternate);
  await expect(composer(page)).toHaveValue('这份草稿在另一个区域');
  expect(count.posts).toBe(1);
  expect(count.delivered).toBe(1);
});

test('刷新时清单迟到两秒半，最终核对还要等七百毫秒，不会误回父节点', async ({ page }) => {
  await page.goto('/');
  let rechecks = 0;
  const count = await reloadBranch(page, own('复查还要等一会'), SLOW, async () => {
    rechecks++;
    await new Promise(done => setTimeout(done, 700));
  });
  await expect(currentTitle(page)).toHaveText('刚写好的分支', { timeout: 6500 });
  await expect(composer(page)).toHaveValue('留在这一步');
  expect(count.posts).toBe(1);
  expect(rechecks).toBe(1);
  await page.reload();
  await expect(currentTitle(page)).toHaveText('刚写好的分支');
  await expect(composer(page)).toHaveValue('留在这一步');
});
