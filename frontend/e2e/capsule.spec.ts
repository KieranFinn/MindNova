import { expect, test, type Page } from '@playwright/test';
import { answers, artifact, composer, createRegion, currentTitle, openRegions, regionId, selectTreeNode, send, rootAction, nodeMenu } from './helpers';
import { compare, openBigBang, test as reportTest } from './report-session';

// 灵感胶囊是全局的，同时跑会拿错别人的，所以这个文件里一条一条来
test.describe.configure({ mode: 'default' });

const box = (page: Page) => page.getByRole('region', { name: '灵感胶囊' });
const pill = (page: Page, title: string) => box(page).locator('.capsule-row:not(.leaving)').filter({ hasText: title });
const row = (page: Page, name: string) => page.locator('.region-row').filter({ hasText: name });

/** 所有测试共用一份数据，重复跑时名字也不能撞。 */
const own = (name: string) => `${name}${String.fromCharCode(65 + test.info().repeatEachIndex)}`;

/** 别的测试也在记灵感，标题要认得出是自己的。 */
async function note(page: Page, question: string) {
  await box(page).getByRole('textbox', { name: '新的灵感' }).fill(question);
  await box(page).getByRole('textbox', { name: '新的灵感' }).press('Enter');
  await expect(currentTitle(page)).toHaveText(question);
  await expect(answers(page)).toHaveCount(1);
}

/** 别的测试也在建区域，要去的那一行可能被挤到看不见的地方。拿起胶囊之后列表不再变，这时量的位置才准。 */
async function aim(page: Page, name: string) {
  await row(page, name).scrollIntoViewIfNeeded();
  return (await row(page, name).boundingBox())!;
}

async function pickUp(page: Page, title: string) {
  // 别的测试也在增减胶囊，列表会挪动；hover 会等它停稳，按下前位置才是准的
  await expect(async () => {
    await pill(page, title).locator('.capsule').hover();
    await page.mouse.down();
    const from = (await pill(page, title).boundingBox())!;
    await page.mouse.move(from.x + 70, from.y - 6, { steps: 4 });
    await expect(page.locator('.capsule-ghost')).toBeVisible({ timeout: 800 });
  }).toPass();
}

test('灵感胶囊：直接问，拖到图谱上变成独立的起点，对话跟过去', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, own('胶囊图谱'));
  await send(page, '区域里的问题');
  await page.route('**/messages?stream=v2', async (route) => {
    await new Promise((done) => { setTimeout(done, 700); });
    await route.continue();
  });
  await box(page).getByRole('textbox', { name: '新的灵感' }).fill(own('鸟为什么会迁徙'));
  await box(page).getByRole('textbox', { name: '新的灵感' }).press('Enter');
  // 还在等回答的时候，自己问的那句已经在了
  await expect(page.locator('.thinking')).toBeVisible();
  await expect(page.locator('.message.user')).toContainText(own('鸟为什么会迁徙'));
  await expect(answers(page)).toHaveCount(1);
  await expect(page.locator('.depth-label')).toContainText('灵感胶囊');
  await expect(page.getByRole('button', { name: '从这里分支' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '知识卡' })).toHaveCount(0);
  await expect(page.locator('.graph-section .react-flow__node')).toHaveCount(1);

  await pickUp(page, own('鸟为什么会迁徙'));
  const canvas = (await page.locator('.graph-section .graph-canvas').boundingBox())!;
  const drop = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height * 0.65 };
  await page.mouse.move(drop.x, drop.y, { steps: 12 });
  await expect(page.locator('.capsule-ghost.as-node')).toBeVisible();
  await expect(page.locator('.graph-help')).toContainText('拖进星图开启新思路，或放进自由区暂存');
  await page.screenshot({ path: artifact('capsule-drag.png') });
  await page.mouse.up();

  const node = page.locator('.graph-section .react-flow__node').filter({ hasText: own('鸟为什么会迁徙') });
  await expect(node).toContainText('1 轮');
  await expect(page.locator('.capsule-ghost')).toHaveCount(0);
  await expect(pill(page, own('鸟为什么会迁徙'))).toHaveCount(0);
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
  await expect(page.locator('.tree-row')).toHaveCount(2);
  // 正开着的对话原样留着，现在可以分支了
  await expect(currentTitle(page)).toHaveText(own('鸟为什么会迁徙'));
  await expect(page.locator('.depth-label')).toContainText('起点');
  await expect(page.getByRole('button', { name: '从这里分支' })).toBeVisible();
  await page.reload();
  await expect(node).toContainText('1 轮');
});

test('灵感胶囊：拖到别的区域上就进那个区域，放错地方或按 Esc 会飞回来', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, own('胶囊目的地'));
  await createRegion(page, own('胶囊出发地'));
  await note(page, own('云为什么不掉下来'));
  await selectTreeNode(page, own('胶囊出发地'));

  await pickUp(page, own('云为什么不掉下来'));
  await page.mouse.move(700, 400, { steps: 6 });
  const at = await page.locator('.capsule-ghost.held').boundingBox();
  expect(at).not.toBeNull();
  expect(Math.abs(at!.x + at!.width / 2 - 700)).toBeLessThan(1);
  expect(Math.abs(at!.y + at!.height / 2 - 400)).toBeLessThan(1);
  await page.mouse.up();
  await expect(page.locator('.capsule-ghost')).toHaveCount(0);
  await expect(pill(page, own('云为什么不掉下来')).locator('.capsule-title')).toBeVisible();
  await expect(currentTitle(page)).toHaveText(own('胶囊出发地'));

  await pickUp(page, own('云为什么不掉下来'));
  const target = await aim(page, own('胶囊目的地'));
  await page.mouse.move(target.x + 90, target.y + 18, { steps: 8 });
  await expect(row(page, own('胶囊目的地'))).toContainText('放进这里');
  await page.keyboard.press('Escape');
  await expect(page.locator('.capsule-ghost')).toHaveCount(0);
  await page.mouse.up();
  await expect(pill(page, own('云为什么不掉下来')).locator('.capsule-title')).toBeVisible();

  await pickUp(page, own('云为什么不掉下来'));
  const again = await aim(page, own('胶囊目的地'));
  await page.mouse.move(again.x + 90, again.y + 18, { steps: 8 });
  await page.mouse.up();
  await expect(row(page, own('胶囊目的地'))).toContainText('收下了');
  await expect(pill(page, own('云为什么不掉下来'))).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText(own('胶囊出发地'));
  await expect(page.locator('.graph-section .react-flow__node')).toHaveCount(1);
  const nodes = await (await page.request.get(`/api/v1/regions/${await regionId(page, own('胶囊目的地'))}/nodes`)).json();
  expect(nodes.map((item: { title: string; rounds: number; parentId: string | null }) => [item.title, item.rounds, item.parentId]))
    .toEqual([[own('胶囊目的地'), 0, null], [own('云为什么不掉下来'), 1, null]]);
});

test('灵感胶囊：不想拖也能放进当前区域，能删，删掉后回到原来的节点', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, own('胶囊按钮'));
  await note(page, own('猫为什么呼噜'));
  await composer(page).fill('还没发出去的');
  await page.getByRole('button', { name: `放进「${own('胶囊按钮')}」→` }).click();
  await expect(page.locator('.depth-label')).toContainText('起点');
  await expect(composer(page)).toHaveValue('还没发出去的');
  await expect(page.locator('.graph-section .react-flow__node')).toHaveCount(2);

  await note(page, own('不要了的念头'));
  await box(page).getByRole('button', { name: `胶囊操作 ${own('不要了的念头')}` }).click();
  await page.getByRole('button', { name: `删除灵感胶囊 ${own('不要了的念头')}` }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await expect(pill(page, own('不要了的念头'))).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText(own('猫为什么呼噜'));
});

test.describe('触屏', () => {
  const viewport = { width: 390, height: 780 };
  test.use({ viewport, hasTouch: true, isMobile: true });

  test('灵感胶囊：手机上按住再拖，直接划是滚动', async ({ context, page }) => {
    await page.goto('/');
    await createRegion(page, own('手机胶囊'));
    await openRegions(page);
    await note(page, own('先记的'));
    await openRegions(page);
    await note(page, own('手机上的念头'));
    // 让先记的那条再答一次，答完它会排到最前面
    let release = () => {};
    const held = new Promise<void>((done) => { release = done; });
    await page.route('**/messages?stream=v2', async (route) => {
      await held;
      await route.continue();
    });
    await openRegions(page);
    await pill(page, own('先记的')).locator('.capsule').tap();
    await composer(page).fill('再问一句');
    await page.getByRole('button', { name: '发送', exact: true }).tap();
    const refreshed = page.waitForResponse((item) => item.url().endsWith('/capsules') && item.request().method() === 'GET', { timeout: 40_000 });
    await openRegions(page);
    const finger = await context.newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
      finger.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    await expect(page.locator('.left-sidebar')).toBeInViewport();
    await page.waitForTimeout(450); // 抽屉停稳
    const from = (await pill(page, own('手机上的念头')).boundingBox())!;
    await touch('touchStart', from.x + 60, from.y + 16);
    await touch('touchMove', from.x + 60, from.y - 30);
    await touch('touchEnd');
    await expect(page.locator('.capsule-ghost')).toHaveCount(0);

    await page.waitForTimeout(500); // 划完列表还在惯性滚动，停稳了再按
    await pill(page, own('手机上的念头')).scrollIntoViewIfNeeded();
    const again = (await pill(page, own('手机上的念头')).boundingBox())!;
    await touch('touchStart', again.x + 60, again.y + 16);
    await expect(page.locator('.capsule-ghost')).toBeVisible();
    // 拖到一半，后台那条刚好答完，列表本来要重排：手里的不能掉
    release();
    await refreshed;
    // 停在边上列表会自己滚，那一行就会挪开；和人一样，看着它再对准一次
    await expect(async () => {
      const target = await aim(page, own('手机胶囊'));
      await touch('touchMove', target.x + 90, target.y + 40);
      await touch('touchMove', target.x + 90, target.y + 16);
      await expect(row(page, own('手机胶囊'))).toContainText('放进这里', { timeout: 400 });
    }).toPass();
    await touch('touchEnd');
    await expect(row(page, own('手机胶囊'))).toContainText('收下了');
    await expect(pill(page, own('手机上的念头'))).toHaveCount(0);
  });
});

test('回答在拖动中完成，清单未返回也能按最新轮次立即抽象', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, own('梯度下降'));
  await send(page, '第一轮');
  // 卡住清单刷新，直到核对完抽象的第一次请求。消息和写入仍走真实引擎。
  let resume!: () => void;
  let answer!: () => void;
  const lists = new Promise<void>(done => { resume = done; });
  const pending = new Promise<void>(done => { answer = done; });
  await page.route(/\/(?:capsules|regions\/[^/]+\/nodes)$/, async route => {
    if (route.request().method() === 'GET') await lists;
    await route.continue();
  });
  await page.route('**/messages?stream=v2', async route => {
    await pending;
    await route.continue();
  });
  try {
    const title = own('步长与收敛');
    const idea = box(page).getByRole('textbox', { name: '新的灵感' });
    await idea.fill(title);
    await idea.press('Enter');
    await expect(currentTitle(page)).toHaveText(title);
    await pickUp(page, title);
    const canvas = (await page.locator('.graph-section .graph-canvas').boundingBox())!;
    await page.mouse.move(canvas.x + 200, canvas.y + 420, { steps: 5 });
    answer();
    await expect(answers(page)).toHaveCount(1);
    await page.mouse.up();
    const graph = page.locator('.graph-section');
    await expect(graph.locator('.react-flow__node')).toHaveCount(2);
    await rootAction(page, '向上归纳');
    const response = page.waitForResponse('**/abstract');
    await page.getByRole('button', { name: '开始归纳' }).click();
    const sent = await response;
    expect(sent.request().postDataJSON().expectedRoots).toEqual([
      expect.objectContaining({ title: own('梯度下降'), rounds: 1 }),
      expect.objectContaining({ title, rounds: 1 }),
    ]);
    expect(sent.status()).toBe(200);
    await expect(page.getByRole('button', { name: '采用归纳' })).toBeVisible();
    await expect(graph.locator('.react-flow__node').filter({ hasText: title })).toContainText('1 轮');
    // 收纳回执已有真实的版本号。预览未采用，仍能直接撤回，对话原样保留。
    await page.getByRole('button', { name: '取消', exact: true }).click();
    const menu = await nodeMenu(page, title);
    const returned = page.waitForResponse('**/return-to-capsules');
    await menu.getByRole('button', { name: '退回灵感胶囊' }).click();
    expect((await (await returned).json()).rounds).toBe(1);
    await expect(pill(page, title)).toBeVisible();
    await expect(graph.locator('.react-flow__node')).toHaveCount(1);
    await expect(answers(page)).toHaveCount(1);
    await page.screenshot({ path: artifact('胶囊-不等清单完成收纳与撤回.png') });
  } finally {
    answer();
    resume();
  }
});

reportTest('系统关掉动画的人：拖动、弹窗、抽象、报告照样都能用', async ({ page, reports }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, own('梯度下降'));
  for (const question of ['一', '二', '三']) await send(page, question);
  await note(page, own('安静的念头'));
  await pickUp(page, own('安静的念头'));
  const canvas = (await page.locator('.graph-section .graph-canvas').boundingBox())!;
  await page.mouse.move(canvas.x + 200, canvas.y + 500, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.graph-section .react-flow__node')).toHaveCount(2);
  await rootAction(page, '向上归纳');
  await page.getByRole('button', { name: '开始归纳' }).click();
  await page.getByRole('button', { name: '采用归纳' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.graph-section .react-flow__node')).toHaveCount(3);
  await compare(page, reports.examples[0]);
  await openBigBang(page, reports);
  await expect(page.getByTestId('bigbang-report')).toContainText('下一次验证');
  await expect(page.getByTestId('bigbang-report')).not.toHaveClass(/arriving/);
});

test('拖进区域的动画不等后台，存好才说收下了，丢回信仅核对一次', async ({ page }) => {
  await page.goto('/');
  const target = own('等待落盘的区域');
  const question = own('水珠怎么挂在叶片上');
  await createRegion(page, target);
  await note(page, question);
  await selectTreeNode(page, target);
  const id = await regionId(page, target);
  let writes = 0;
  let allow!: () => void;
  const gate = new Promise<void>(done => { allow = done; });
  await page.route('**/capsules/*/adopt', async route => {
    writes++;
    await gate;
    await route.fetch();
    await route.abort('failed');
  });
  await pickUp(page, question);
  const slot = await aim(page, target);
  await page.mouse.move(slot.x + 90, slot.y + 18, { steps: 8 });
  await expect(row(page, target)).toContainText('放进这里');
  await page.mouse.up();
  try {
    await expect(pill(page, question)).toHaveCount(0);
    await expect(row(page, target)).toContainText('收纳中', { timeout: 2000 });
    await expect(row(page, target)).not.toContainText('收下了');
  } finally {
    allow();
  }
  await expect(row(page, target)).toContainText('收下了');
  expect(writes).toBe(1);
  await expect(page.locator('.global-error')).toHaveCount(0);
  expect((await (await page.request.get('/api/v1/regions/' + id + '/nodes')).json())
    .filter((node: { title: string }) => node.title === question)).toHaveLength(1);
  await page.reload();
  await expect(pill(page, question)).toHaveCount(0);
  await expect(page.locator('.node-tree')).toContainText(question);
});
