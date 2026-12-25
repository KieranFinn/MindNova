import { expect, test, type Page } from '@playwright/test';
import { answers, artifact, composer, createRegion, currentTitle, openRegions, regionId, selectTreeNode, send } from './helpers';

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
  await expect(page.locator('.graph-help')).toContainText('松手');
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
  await box(page).getByRole('button', { name: `删除灵感胶囊 ${own('不要了的念头')}` }).click();
  await page.getByRole('button', { name: '确认删除' }).click();
  await expect(pill(page, own('不要了的念头'))).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText(own('猫为什么呼噜'));
});

test('灵感胶囊：手机上按住再拖，直接划是滚动', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, baseURL: 'http://127.0.0.1:5173' });
  const page = await context.newPage();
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
  await context.close();
});

test('系统关掉动画的人：拖动、弹窗、抽象、报告照样都能用', async ({ page }) => {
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
  await page.locator('.graph-section').getByRole('button', { name: '抽象' }).click();
  await page.getByRole('button', { name: '开始抽象' }).click();
  await page.getByRole('button', { name: '采用抽象' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.graph-section .react-flow__node')).toHaveCount(3);
  await page.getByRole('button', { name: '报告', exact: true }).click();
  await page.getByRole('button', { name: '生成区域报告' }).click();
  await expect(page.getByTestId('bigbang-report')).toContainText('走过的路');
});
