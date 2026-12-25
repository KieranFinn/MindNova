import { expect, test, type Page } from '@playwright/test';
import { addRoot, artifact, changesThings, composer, createRegion, currentTitle, regionId, selectTreeNode, send } from './helpers';

const node = (page: Page, title: string) => page.locator('.graph-canvas .react-flow__node').filter({ has: page.getByText(title, { exact: true }) });
const zones = (page: Page) => page.locator('[data-zone]');
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });
const spot = (page: Page, title: string) => node(page, title).evaluate((element) => (element as HTMLElement).style.transform);

async function center(page: Page, title: string) {
  const box = (await node(page, title).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** 拿起一个，拖到另一个上面，先不松手。 */
async function carry(page: Page, from: string, to: string) {
  const [start, end] = [await center(page, from), await center(page, to)];
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y + 4, { steps: 3 });
  await page.mouse.move(end.x, end.y, { steps: 10 });
}

async function dropOn(page: Page, action: 'merge' | 'extend') {
  await expect(zones(page)).toHaveCount(2);
  const box = (await page.locator(`[data-zone="${action}"]`).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
  await expect(page.locator(`[data-zone="${action}"]`)).toHaveClass('over');
  await page.mouse.up();
}

async function twoTopics(page: Page, name: string) {
  await page.goto('/');
  await createRegion(page, name);
  await send(page, '步长太大会来回震荡吗');
  await addRoot(page, '小批量');
  await send(page, '样本太少梯度噪声会变大吗');
  await page.waitForTimeout(500); // 图谱滑到位
}

/** 记下除了读取之外发过的请求。 */
function watchWrites(page: Page) {
  const sent: string[] = [];
  page.on('request', (request) => {
    if (changesThings(request)) sent.push(new URL(request.url()).pathname.replace(/[0-9a-f-]{36}/g, '*').replace('/api/v1/', ''));
  });
  return sent;
}

async function pickBoth(page: Page) {
  const generate = dialog(page, '融合').getByRole('button', { name: '生成融合节点' });
  await expect(generate).toBeDisabled();
  await dialog(page, '融合').getByRole('checkbox', { name: /步长/ }).check();
  await expect(generate).toBeDisabled();
  await dialog(page, '融合').getByRole('checkbox', { name: /梯度噪声/ }).check();
  return generate;
}

test('融合：拖上去停一秒，挑几条，下面长出新节点；原来两个只能看，消解后照常', async ({ page }) => {
  await twoTopics(page, '震荡');
  const sent = watchWrites(page);
  const seats = [await spot(page, '震荡'), await spot(page, '小批量')];
  await carry(page, '震荡', '小批量');
  await expect(node(page, '小批量')).toHaveClass(/meeting/);
  await expect(zones(page)).toHaveCount(0); // 刚碰到还不算
  await dropOn(page, 'merge');
  const generate = await pickBoth(page);
  await expect.poll(async () => [await spot(page, '震荡'), await spot(page, '小批量')]).toEqual(seats);

  await dialog(page, '融合').getByRole('button', { name: '看第 1 条' }).first().click();
  await expect(dialog(page, '融合').getByRole('tab', { name: /震荡/ })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog(page, '融合').locator('.source-talk')).toContainText('步长太大会来回震荡吗');
  await dialog(page, '融合').getByRole('tab', { name: '融合草稿' }).click();
  await dialog(page, '融合').getByRole('textbox', { name: '想用它们弄清什么' }).fill('怎么区分两种震荡');
  expect(sent).toEqual(['regions/*/merges/preview']); // 拖动、勾选、看原文都不发请求
  await generate.click();

  await expect(currentTitle(page)).toHaveText('震荡与小批量');
  await expect(page.getByRole('region', { name: '融合摘要' })).toContainText('步长太大会来回震荡吗；样本太少梯度噪声会变大吗');
  await expect(composer(page)).toHaveValue('怎么区分两种震荡');
  expect(sent).toEqual(['regions/*/merges/preview', 'regions/*/merges/apply']);
  await page.waitForTimeout(500);
  const born = await center(page, '震荡与小批量');
  expect(born.y).toBeGreaterThan((await center(page, '小批量')).y);
  await expect(page.locator('.react-flow__edge.active-path')).toHaveCount(2);
  await page.screenshot({ path: artifact('融合.png') });
  await send(page, '接着往下想');
  await expect(page.locator('.receipt').last()).toHaveText(/^依据：融合摘要。估算用了 \d+ \/ 16,000$/);

  await page.getByRole('region', { name: '融合摘要' }).getByRole('button', { name: /小批量 #1/ }).click();
  await expect(currentTitle(page)).toHaveText('小批量');
  await expect(page.getByText('现在只能看')).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '从这里分支' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /(重命名|删除)节点 小批量$/ })).toHaveCount(0);
  await expect(node(page, '小批量')).toContainText('只能看');

  await page.getByRole('button', { name: '消解融合' }).click();
  await expect(composer(page)).toBeVisible();
  await send(page, '又能聊了');
  await selectTreeNode(page, '震荡与小批量');
  await expect(page.getByRole('region', { name: '融合摘要' })).toBeVisible();
  await expect(page.getByRole('button', { name: '消解融合' })).toHaveCount(0);
  await expect(page.locator('.message.user')).toContainText('接着往下想');
  await page.reload();
  await expect(currentTitle(page)).toHaveText('震荡与小批量');
  await expect(page.getByRole('region', { name: '融合摘要' })).toBeVisible();
});

test('融合：没停够、按 Esc、没放进落区，都不改图', async ({ page }) => {
  await twoTopics(page, '反悔');
  const sent = watchWrites(page);
  const seat = await spot(page, '反悔');
  // 停满之前离开，再放到空处，就是普通的拖动
  await carry(page, '反悔', '小批量');
  await page.waitForTimeout(600);
  const away = await center(page, '小批量');
  await page.mouse.move(away.x, away.y + 170, { steps: 8 });
  await page.waitForTimeout(700);
  await expect(zones(page)).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => sent).toEqual(['regions/*/layout']);
  await page.getByRole('button', { name: '重新整理' }).click();
  await expect.poll(() => spot(page, '反悔')).toBe(seat);
  await page.waitForTimeout(500); // 视角也跟着摆好
  sent.length = 0;

  await carry(page, '反悔', '小批量');
  await expect(zones(page)).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(zones(page)).toHaveCount(0);
  await expect.poll(() => spot(page, '反悔')).toBe(seat); // 手还没松，它已经回去了
  await page.mouse.move(away.x + 30, away.y + 90, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => spot(page, '反悔')).toBe(seat);

  await carry(page, '反悔', '小批量');
  await expect(zones(page)).toHaveCount(2);
  await page.mouse.up(); // 松在节点上，没进落区
  await expect(zones(page)).toHaveCount(0);
  await expect.poll(() => spot(page, '反悔')).toBe(seat);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(sent).toEqual([]);

  await addRoot(page, '还没聊');
  await page.waitForTimeout(500);
  await carry(page, '还没聊', '小批量');
  await expect(page.getByText('「还没聊」还没聊过，没有内容')).toBeVisible();
  await page.mouse.up();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('融合：点下去新节点马上长出来；停止或没写成就收回，挑好的都还在', async ({ page }) => {
  await twoTopics(page, '没写成');
  let answer: 'slow' | 'broken' | 'fine' = 'slow';
  await page.route('**/merges/apply', async (route) => {
    if (answer === 'broken') return route.fulfill({ status: 502, json: { detail: { code: 'llm_failed', message: '模型没有返回内容，请重试' } } });
    if (answer === 'slow') await new Promise((done) => { setTimeout(done, 2500); });
    return route.continue().catch(() => undefined); // 已经停掉的不用再管
  });
  await carry(page, '没写成', '小批量');
  await dropOn(page, 'merge');
  await (await pickBoth(page)).click();
  await expect(currentTitle(page)).toHaveText('没写成 ＋ 小批量', { timeout: 400 });
  await expect(node(page, '没写成 ＋ 小批量')).toContainText('正在融合');
  await expect(page.getByText('正在把挑好的 2 条写成一段开头')).toBeVisible();
  await selectTreeNode(page, '没写成'); // 写的这几秒，来源也先别动，免得白写
  await expect(composer(page)).toHaveCount(0);
  await expect(page.getByText('正在融合进')).toBeVisible();
  await page.getByRole('button', { name: '停止', exact: true }).click();

  await expect(dialog(page, '融合').getByRole('checkbox', { name: /步长/ })).toBeChecked();
  await expect(currentTitle(page)).toHaveText('没写成');
  await expect(node(page, '没写成 ＋ 小批量')).toHaveCount(0);
  answer = 'broken';
  await dialog(page, '融合').getByRole('button', { name: '生成融合节点' }).click();
  await expect(dialog(page, '融合').getByRole('alert')).toContainText('模型没有返回内容，请重试');
  await expect(dialog(page, '融合').getByRole('checkbox', { name: /梯度噪声/ })).toBeChecked();
  answer = 'fine';
  await dialog(page, '融合').getByRole('button', { name: '生成融合节点' }).click();
  await expect(currentTitle(page)).toHaveText('没写成与小批量');
  const id = await regionId(page, '没写成');
  const nodes = await (await page.request.get(`/api/v1/regions/${id}/nodes`)).json() as Array<{ mergeId: string | null }>;
  expect(nodes).toHaveLength(3);
  expect(nodes.filter((item) => item.mergeId)).toHaveLength(1);
});

test('延伸：从对方的回答分出去，带上一句话，由人来发', async ({ page }) => {
  await twoTopics(page, '延伸');
  const sent = watchWrites(page);
  await carry(page, '延伸', '小批量');
  await dropOn(page, 'extend');
  await expect(dialog(page, '延伸')).toContainText('从「小批量」的一条回答继续，参考「延伸」的一个想法');
  await dialog(page, '延伸').getByRole('button', { name: '交换方向' }).click();
  await expect(dialog(page, '延伸')).toContainText('从「延伸」的一条回答继续，参考「小批量」的一个想法');
  await dialog(page, '延伸').getByRole('radio', { name: /梯度噪声/ }).check();
  await dialog(page, '延伸').getByRole('button', { name: '建立分支' }).click();
  await expect(currentTitle(page)).toHaveText('样本太少梯度噪声会变大吗');
  await expect(composer(page)).toHaveValue(/^> 样本太少梯度噪声会变大吗/);
  await expect(page.getByRole('button', { name: '参考了「小批量」↗' })).toBeVisible();
  await expect(page.locator('.react-flow__edge.related')).toHaveCount(1);
  await expect.poll(() => sent.filter((path) => !path.endsWith('preview'))).toEqual(['regions/*/extensions']);
  await selectTreeNode(page, '小批量');
  await expect(composer(page)).toBeVisible(); // 延伸不冻结谁
});

test('融合：手机和键盘不用拖，寻找联系里也能直接融合', async ({ page }) => {
  await twoTopics(page, '不用拖');
  await send(page, '步长太大会来回震荡吗，这里也说一次');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '打开探索工具' }).click();
  await page.locator('.graph-actions').getByRole('button', { name: '融合' }).click();
  const partner = dialog(page, '把「小批量」和另一个节点放在一起');
  await expect(partner.getByRole('button', { name: '融合', exact: true })).toBeDisabled();
  await partner.getByRole('radio', { name: '不用拖' }).check();
  await partner.getByRole('button', { name: '融合', exact: true }).click();
  await expect(dialog(page, '融合').getByRole('checkbox').first()).toBeVisible();
  const box = (await dialog(page, '融合').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  await page.screenshot({ path: artifact('手机-融合.png') });
  await dialog(page, '融合').getByRole('button', { name: '取消' }).click();
  await page.locator('.graph-actions').getByRole('button', { name: '寻找联系' }).click();
  await page.getByRole('region', { name: '寻找联系' }).getByRole('button', { name: '融合这两个' }).click();
  await expect(dialog(page, '融合').getByRole('checkbox').first()).toBeVisible();
});

test('融合：写好的那一刻断了线，或者刚好按了停止，都照做成的算，不再花一次钱', async ({ page }) => {
  await twoTopics(page, '断线');
  let paid = 0;
  page.on('request', (request) => { paid += Number(request.url().endsWith('/merges/apply')); });
  await page.route('**/merges/apply', async (route) => {
    await route.fetch(); // 引擎做完、存好了，回应丢在路上
    await route.abort('connectionreset');
  }, { times: 1 });
  await carry(page, '断线', '小批量');
  await dropOn(page, 'merge');
  await (await pickBoth(page)).click();
  await expect(currentTitle(page)).toHaveText('断线与小批量');
  await expect(page.getByRole('region', { name: '融合摘要' })).toBeVisible();
  expect(paid).toBe(1);

  await page.getByRole('button', { name: '消解融合' }).click();
  await expect(node(page, '断线与小批量')).toHaveCount(1);
  await page.waitForTimeout(400);
  let saved = false;
  await page.route('**/merges/apply', async (route) => {
    await route.fetch();
    saved = true; // 回应一直不给，等人按停止
  }, { times: 1 });
  await carry(page, '断线', '小批量');
  await dropOn(page, 'merge');
  await (await pickBoth(page)).click();
  await expect.poll(() => saved).toBe(true);
  await page.getByRole('button', { name: '停止', exact: true }).click();
  await expect(node(page, '断线与小批量')).toHaveCount(2);
  await expect(dialog(page, '融合')).toHaveCount(0);
  expect(paid).toBe(2);
});
