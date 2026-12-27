import { expect, test, type Page } from '@playwright/test';
import { artifact, createRegion, currentTitle, regionId, send } from './helpers';

const dialog = (page: Page) => page.getByRole('dialog', { name: '抽象父主题' });

/** 连线只能画在专门留的空白里，滚动清单、折行和切换窗口大小都不能划过文字。 */
async function checkLines(page: Page, mark: string) {
  const panel = dialog(page);
  const lines = panel.locator('.converge-threads path');
  await expect(lines.first()).toBeAttached();
  await panel.screenshot({ path: artifact('抽象预览-' + mark + '.png'), animations: 'disabled' });
  const outliers = await panel.evaluate(box => {
    const topics = box.querySelector('.root-topics')!.getBoundingClientRect();
    const result = box.querySelector('.abstraction-result')!.getBoundingClientRect();
    return [...box.querySelectorAll('.converge-threads path')].map(element => {
      const line = element.getBoundingClientRect();
      return { top: line.top - result.bottom, bottom: topics.top - line.bottom };
    }).filter(({ top, bottom }) => top < -1 || bottom < -1);
  });
  expect.soft(outliers, mark).toEqual([]);
}

test('多个长标题起点分行、滚动和缩屏后，抽象连线不压住清单，所有起点都能核对', async ({ page }) => {
  await page.goto('/');
  const first = '梯度下降';
  await createRegion(page, first);
  const url = '/api/v1/regions/' + await regionId(page, first);
  const peers = Array.from({ length: 23 }, (_, i) => (i % 3 === 0 ? '步长' : '非凸条件下的学习率与收敛分析') + (i + 1));
  for (const title of peers) expect((await page.request.post(url + '/roots', { data: { title } })).ok()).toBeTruthy();
  await page.reload();
  const graph = page.locator('.graph-section');
  await graph.getByRole('button', { name: '抽象', exact: true }).click();
  const panel = dialog(page);
  const chips = panel.locator('[data-root]');
  await expect(chips).toHaveText([first, ...peers]);
  const group = panel.getByRole('group', { name: '当前全部起点 · 24' });
  await expect(group).toHaveAttribute('tabindex', '0');
  await group.focus();
  await group.press('End');
  await expect(chips.last()).toBeInViewport();
  await panel.getByRole('button', { name: '开始抽象' }).click();
  await expect(panel.getByRole('button', { name: '采用抽象' })).toBeVisible();
  await expect(panel.locator('.root-summary')).toContainText('当前全部起点 · 24');
  await checkLines(page, '末行');
  await chips.first().scrollIntoViewIfNeeded();
  await checkLines(page, '首行');
  await page.setViewportSize({ width: 350, height: 640 });
  await chips.last().scrollIntoViewIfNeeded();
  await checkLines(page, '窄屏');
  await expect(chips.last()).toBeInViewport();
  await expect(chips).toHaveText([first, ...peers]);
  await expect(panel.getByRole('button', { name: '采用抽象' })).toBeInViewport();
  await panel.getByRole('button', { name: '取消' }).click();
  await expect(panel).toBeHidden();
});

test('采用前由实线标出原起点，虚线指向两个待探索方向，缩屏后清单不漏项', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '梯度下降');
  await page.locator('.graph-section').getByRole('button', { name: '抽象', exact: true }).click();
  const panel = dialog(page);
  await panel.getByRole('button', { name: '开始抽象' }).click();
  await expect(panel.getByRole('button', { name: '采用抽象' })).toBeVisible();
  const curves = panel.locator('.converge-threads path');
  await checkLines(page, '单起点');
  await expect(panel.locator('.root-topics .suggestion')).toHaveCount(2);
  await expect(curves).toHaveCount(3, { timeout: 2000 });
  const aligned = () => panel.evaluate(box => {
    const chips = box.querySelectorAll('.root-topics span');
    return [...box.querySelectorAll('.converge-threads path')].every((path, index) => {
      const start = (path as SVGPathElement).getPointAtLength(0);
      const frame = (path as SVGPathElement).getScreenCTM()!;
      const screen = start.matrixTransform(frame);
      const item = chips[index].getBoundingClientRect();
      return Math.abs(screen.x - item.x - item.width / 2) < 1 && Math.abs(screen.y - item.y) < 1;
    });
  });
  expect(await aligned()).toBe(true);
  await expect(curves.nth(1)).toHaveCSS('stroke-dasharray', /[1-9]\d*px, [1-9]\d*px/);
  await expect(curves.nth(2)).toHaveCSS('stroke-dasharray', /[1-9]\d*px, [1-9]\d*px/);
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(panel.locator('.root-summary')).toContainText('2 个待探索');
  await expect(curves).toHaveCount(1);
  await checkLines(page, '单起点窄屏');
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(curves).toHaveCount(3);
  await expect.poll(aligned).toBe(true);
  await panel.getByRole('button', { name: '取消' }).click();
  await expect(page.locator('.node-tree .tree-row')).toHaveCount(1);
});

test('添加同级再向上抽象，窄栏仍能看全六个节点，刷新后也能直接选中最初的起点', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/');
  await createRegion(page, '梯度下降');
  const graph = page.locator('.graph-section');
  const canvas = graph.locator('.graph-canvas');
  const cards = canvas.locator('.react-flow__node');
  const lift = async () => {
    await graph.getByRole('button', { name: '抽象', exact: true }).click();
    await dialog(page).getByRole('button', { name: '开始抽象' }).click();
    await dialog(page).getByRole('button', { name: '采用抽象' }).click();
  };
  const check = async (title: string, count: number, stage: string) => {
    await expect(currentTitle(page)).toHaveText(title);
    await expect(cards).toHaveCount(count);
    await expect(canvas.locator('.react-flow__node.virtual')).toHaveCount(1);
    const outside = () => cards.evaluateAll(items => {
      const bounds = items[0].closest('.graph-canvas')!.getBoundingClientRect();
      return items.filter(item => {
        const rect = item.getBoundingClientRect();
        return rect.left < bounds.left || rect.right > bounds.right || rect.top < bounds.top || rect.bottom > bounds.bottom;
      }).map(item => (item as HTMLElement).innerText.split('\n')[0]);
    });
    await expect.poll(outside, { timeout: 2700, message: stage + '，画布外的节点' }).toEqual([]);
    await page.screenshot({ path: artifact('六节点-' + stage + '.png'), animations: 'disabled' });
  };

  await lift();
  await cards.filter({ hasText: '牛顿法' }).click();
  await send(page, '牛顿法离最低点很远时会怎样？');
  await page.getByRole('button', { name: '确认关联' }).click();
  await expect(canvas.locator('.react-flow__node.virtual')).toHaveCount(1);
  await graph.getByRole('button', { name: '添加同级起点' }).click();
  await page.getByRole('textbox', { name: '同级主题' }).fill('模型评估');
  await page.getByRole('button', { name: '创建起点' }).click();
  await check('模型评估', 5, '同级');
  await lift();
  await check('机器学习', 6, '再次抽象');
  await page.reload();
  await check('机器学习', 6, '重新打开');
  await cards.filter({ hasText: '梯度下降' }).click();
  await expect(page.locator('.breadcrumbs button')).toHaveText(['机器学习', '优化方法', '梯度下降']);
});
