import { expect, type Locator, type Page, type Request } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const artifacts = path.resolve(process.env.MINDNOVA_RECORD_DIR ?? process.cwd(), 'artifacts');
mkdirSync(artifacts, { recursive: true });
export const artifact = (name: string) => path.join(artifacts, name);

export const composer = (page: Page) => page.getByRole('textbox', { name: '输入消息' });
export const answers = (page: Page): Locator => page.locator('.message.assistant[data-status="completed"]');
export const currentTitle = (page: Page): Locator => page.locator('.breadcrumbs button.current');

export async function openRegions(page: Page) {
  // 退场首帧还在原位置，但已经不能接收输入。按应用里的开关判断，不等动画或测坐标。
  const sidebar = page.locator('.left-sidebar');
  const open = await sidebar.evaluate(element =>
    getComputedStyle(element).position !== 'fixed' ? getComputedStyle(element).visibility === 'visible' : element.classList.contains('drawer-open'));
  if (!open) {
    await page.getByRole('button', { name: /打开区域栏|创建第一个研究区域|选择研究区域/ }).first().click();
    await expect(sidebar).toBeVisible();
  }
}

export async function createRegion(page: Page, name: string) {
  await openRegions(page);
  const input = page.getByRole('textbox', { name: '区域名称' });
  if (!(await input.isVisible())) await page.getByRole('button', { name: '＋ 新建' }).click();
  await input.fill(name);
  await page.getByRole('button', { name: '创建区域', exact: true }).click();
  await expect(currentTitle(page)).toHaveText(name);
}

/** 会改动数据或者花钱的请求。估算只是看一眼，用 POST 是因为问题可能很长。 */
export const changesThings = (request: Request) => request.method() !== 'GET' && !request.url().endsWith('/context/estimate');

export async function send(page: Page, content: string, expected = '离线回答') {
  await composer(page).fill(content);
  const response = page.waitForResponse((item) => item.url().includes('/messages?stream=v2') && item.request().method() === 'POST');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  expect((await response).status()).toBe(200);
  await expect(page.locator('.streaming')).toHaveCount(0);
  await expect(answers(page).last()).toContainText(expected);
}

export async function branchLast(page: Page, title: string) {
  await answers(page).last().getByRole('button', { name: '从这里分支' }).click();
  await page.getByRole('textbox', { name: '分支标题' }).fill(title);
  await page.getByRole('button', { name: '创建分支', exact: true }).click();
  await expect(currentTitle(page)).toHaveText(title);
}

export async function selectTreeNode(page: Page, title: string) {
  await openRegions(page);
  await page.locator('.node-tree').getByRole('button', { name: title, exact: true }).click();
  await expect(currentTitle(page)).toHaveText(title);
}

export async function nodeActions(page: Page, title: string) {
  await openRegions(page);
  await page.getByRole('button', { name: '节点操作 ' + title, exact:true }).click();
  await expect(page.getByRole('group', { name: '整理思路' })).toBeVisible();
}

export async function nodeId(page: Page, title: string) {
  const row = page.locator('.node-tree').getByRole('button', { name: title, exact: true }).locator('..');
  return (await row.getAttribute('data-testid'))!.replace('tree-node-', '');
}

export async function regionId(page: Page, name: string) {
  const active = page.locator('.region-row.active').filter({ has: page.getByText(name, { exact: true }) });
  const id = await active.count() === 1 && await active.getAttribute('data-testid');
  if (id) {
    // 列表会提前显示刚创建的区域，直接调引擎之前还得等它真正写入。
    const key = id.replace('region-', '');
    await expect.poll(async () => {
      const result = await page.request.get('/api/v1/regions');
      return result.ok() && (await result.json()).regions.some((item: { id: string }) => item.id === key);
    }, { message: '当前区域应已写入引擎' }).toBe(true);
    return key;
  }
  const body = await (await page.request.get('/api/v1/regions')).json();
  const matching = body.regions.filter((region: { name: string }) => region.name === name);
  expect(matching, '按标题查找非当前区域时，应只有一项符合').toHaveLength(1);
  return matching[0].id as string;
}

export async function selectRegion(page: Page, name: string) {
  await openRegions(page);
  await expandRegions(page);
  // 列表按最近活动排序，别的区域刚好回答完时会换位置，点空了就再点一次
  await expect(async () => {
    await page.locator('.region-select').filter({ hasText: name }).click();
    await expect(page.locator('.region-row.active')).toContainText(name, { timeout: 1500 });
  }).toPass();
}

export async function expandRegions(page: Page) {
  const button = page.getByRole('button', { name: '切换研究区域' });
  if (await button.getAttribute('aria-expanded') === 'false') await button.click();
}

export async function regionActions(page: Page) {
  await openRegions(page);
  const button = page.locator('.region-row.active .region-more');
  if (await button.getAttribute('aria-expanded') === 'false') await button.click();
}

/** 用鼠标拖选一段正文，和人手操作一样。 */
export async function selectText(page: Page, paragraph: Locator, width: number) {
  await paragraph.scrollIntoViewIfNeeded();
  const box = (await paragraph.boundingBox())!;
  await page.mouse.move(box.x + 1, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + width, box.y + 12, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByRole('toolbar', { name: '选中文字的操作' })).toBeVisible();
}

/** 宽屏只在左栏展示。优先使用全屏或抽屉中露出的星图入口。 */
export async function rootAction(page: Page, name: '新思路' | '向上归纳') {
  const button = (selector: string) => page.locator(selector).getByRole('button', { name, exact: true });
  const graph = button('.graph-section');
  await (await graph.isVisible() ? graph : button('.tree-section')).click();
}

export async function addRoot(page: Page, title: string) {
  await rootAction(page, '新思路');
  await page.getByRole('textbox', { name: '思路名称' }).fill(title);
  await page.getByRole('button', { name: '开始对话', exact: true }).click();
  await expect(currentTitle(page)).toHaveText(title);
}

export async function nodeMenu(page: Page, title: string) {
  await page.locator('.node-tree').getByRole('button', { name: title, exact: true }).click({ button: 'right' });
  const menu = page.getByRole('group', { name: '整理思路' });
  await expect(menu).toBeVisible();
  return menu;
}

const SETTINGS = { 模型管理: '模型', 任务分配: '模型', 自动化: '智能辅助', 意图识别: '智能辅助' } as const;
/** 设置里先选大类，再切到其中一页。窄窗口从目录进入时同样适用。 */
export async function settingsPage(page: Page, name: keyof typeof SETTINGS) {
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  const back = dialog.getByRole('button', { name: '返回设置' });
  const tab = dialog.locator('.settings-tabs').getByRole('button', { name, exact: true });
  const nav = dialog.getByRole('navigation', { name: '设置分类' });
  await expect(nav.or(back).first()).toBeVisible();
  if (!await tab.isVisible()) {
    if (!await nav.isVisible()) await back.click();
    await nav.getByRole('button', { name: SETTINGS[name], exact: true }).click();
  }
  await tab.click();
}

/** 不常用的图谱选项收在「⋯」里。整理之后菜单自己收起，其他选项点完再收。 */
export async function mapOption(page: Page, name: '重新整理' | '聚焦轴' | '小球' | '自适应' | '大球') {
  const more = page.getByRole('button', { name: '图谱选项', exact: true });
  await more.click();
  await page.locator('.map-menu').getByRole('button', { name, exact: true }).click();
  if (name !== '重新整理') await more.click();
  await expect(page.locator('.map-menu')).toHaveCount(0);
}
