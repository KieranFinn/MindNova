import { expect, test, type Page } from '@playwright/test';
import type { ConversationNode, Region } from '../src/shared/types';
import { createRegion, currentTitle, selectTreeNode } from './helpers';

/** 保留可打开的真实对话，只在树上补齐一段超出视窗的同级节点。 */
async function prepare(page: Page, parked = false) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const made = await page.request.post('/api/v1/regions', { data: { name: '路径跟随' } });
  await expect(made).toBeOK();
  const region: Region = await made.json();
  const add = async (parent: string, title: string): Promise<ConversationNode> => {
    const child = await page.request.post('/api/v1/nodes/' + parent + '/children', { data: { title } });
    await expect(child).toBeOK();
    return child.json();
  };
  const other = await add(region.rootNodeId, '旁枝');
  await add(other.id, '另一条路径');
  const branch = await add(region.rootNodeId, '主枝');
  const target = await add(branch.id, '验证点');
  const url = '/api/v1/regions/' + region.id + '/nodes';
  const nodes: ConversationNode[] = await (await page.request.get(url)).json();
  if (parked) nodes.find(n => n.id === branch.id)!.placement = 'independent';
  const siblings = Array.from({ length: parked ? 24 : 370 }, (_, i) => ({
    ...target, id: 'sibling-' + i, title: '样本 ' + i,
  }));
  nodes.splice(nodes.findIndex(n => n.id === target.id), 0, ...siblings);
  await page.route('**/api/v1/regions', route => route.fulfill({ json: { regions: [region] } }));
  await page.route('**' + url, route => route.fulfill({ json: nodes }));
  await page.goto('/');
  await expect(currentTitle(page)).toHaveText(region.name);
  return page.getByRole('list', { name: '思维脉络', exact: true });
}

async function locate(page: Page) {
  await page.locator('.graph-section').getByRole('button', { name: '定位', exact: true }).click();
  const input = page.getByRole('dialog', { name: '定位节点' }).getByRole('textbox', { name: '按标题查找' });
  await input.fill('验证点');
  await input.press('Enter');
  await expect(currentTitle(page)).toHaveText('验证点');
}

test('星图定位仅展开所需路径，主动重选会找回手动卷走或收起的节点', async ({ page }) => {
  const tree = await prepare(page);
  const target = tree.getByRole('button', { name: '验证点', exact: true });
  const top = () => tree.evaluate(el => { el.scrollTop = 0; });
  await tree.getByRole('button', { name: '折叠 旁枝' }).click();
  await tree.getByRole('button', { name: '折叠 主枝' }).click();
  await locate(page);
  await expect(target).toHaveAttribute('aria-current', 'page');
  await expect(target).toBeInViewport({ ratio: .98 });
  expect(await tree.getByRole('listitem').count()).toBeLessThan(120);

  await top();
  await expect(target).not.toBeInViewport();
  await currentTitle(page).click();
  await expect(target).toBeInViewport({ ratio: .98 });

  await top();
  await tree.getByRole('button', { name: '折叠 主枝' }).click();
  await page.getByRole('button', { name: '学习记录', exact: true }).click();
  await expect(tree.getByRole('button', { name: '展开 主枝' })).toBeVisible();
  await expect(target).toHaveCount(0);
  await currentTitle(page).click();
  await expect(target).toBeInViewport({ ratio: .98 });
  await top();
  await expect(tree.getByRole('button', { name: '展开 旁枝' })).toBeVisible();
});

test('星图定位自由区子节点，保留整个区域栏的开关与离开后的折叠偏好', async ({ page }) => {
  const tree = await prepare(page, true);
  const shelf = page.locator('.tree-shelf');
  const toggle = shelf.locator('.shelf-heading');
  await shelf.getByRole('button', { name: '折叠 主枝' }).click();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: '收起区域栏', exact: true }).click();
  await locate(page);
  await expect(page.locator('.left-sidebar')).toBeHidden();
  await page.getByRole('button', { name: '打开区域栏', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(shelf.getByRole('button', { name: '验证点', exact: true })).toBeInViewport({ ratio: .98 });
  await tree.getByRole('button', { name: '路径跟随', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});

test('左树重选只找回画布外的当前点，两种星图布局均保留手调倍率', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const title = '观察视角';
  await createRegion(page, title);
  const graph = page.locator('.graph-section');
  const selected = graph.getByRole('option', { name: title, selected: true });
  const pane = graph.locator('.react-flow__pane');
  const camera = () => graph.locator('.react-flow__viewport').evaluate(el => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    return { x: matrix.e, y: matrix.f, zoom: matrix.a };
  });
  for (const view of ['树状脉络', '环形星轨']) {
    await graph.getByRole('button', { name: view, exact: true }).click();
    await expect(selected).toBeInViewport({ ratio: .98 });
    const start = await camera();
    await graph.getByRole('button', { name: '缩小', exact: true }).click();
    await expect.poll(async () => (await camera()).zoom).toBeLessThan(start.zoom);
    await pane.dispatchEvent('wheel', { deltaY: 36 });
    const manual = await camera();
    await expect(selected).toBeInViewport({ ratio: .98 });
    await selectTreeNode(page, title);
    expect(await camera()).toEqual(manual);

    await pane.dispatchEvent('wheel', { deltaY: 4000 });
    await expect(selected).not.toBeInViewport();
    await selectTreeNode(page, title);
    await expect(selected).toBeInViewport({ ratio: .98 });
    expect((await camera()).zoom).toBeCloseTo(manual.zoom, 5);
  }
});
