import { expect, test, type Page } from '@playwright/test';
import { composer, createRegion, currentTitle, selectTreeNode, send } from './helpers';

const line = (page: Page) => page.locator('.context-line');
const rows = (page: Page) => page.locator('.context-parts li');

/** 记下发过的估算请求，和有没有调过模型。 */
function watch(page: Page) {
  const asked: string[] = [];
  page.on('request', (request) => { if (request.url().endsWith('/context/estimate')) asked.push((request.postDataJSON() as { question: string }).question); });
  return asked;
}

test('监督条：发之前就看得到会带什么，打字停下来才算，点来源能跳过去', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '监督条');
  await expect(line(page)).toHaveText('这一问只带问题本身，没有上文');
  await expect(line(page)).toBeDisabled();
  await send(page, '步长怎么选');
  await expect(line(page)).toHaveText(/^会带上约 \d+ \/ 16,000$/);
  await page.getByRole('button', { name: '从这里分支' }).last().click();
  await page.getByRole('textbox', { name: '分支标题' }).fill('学习率');
  await page.getByRole('button', { name: '创建分支' }).click();
  await expect(currentTitle(page)).toHaveText('学习率');

  const asked = watch(page);
  await composer(page).pressSequentially('怎么衰减比较好', { delay: 30 });
  await line(page).click();
  await expect(rows(page)).toHaveText([/^这个问题约 \d+$/, /^来源「监督条」的 2 条，到 #2 为止 ↗约 \d+$/]);
  await expect.poll(() => asked[asked.length - 1]).toBe('怎么衰减比较好');
  expect(asked.length).toBeLessThan(4); // 不是每个字都去算一次

  await rows(page).getByRole('button', { name: /来源「监督条」/ }).click();
  await expect(currentTitle(page)).toHaveText('监督条');
  await expect(page.locator('.message.highlighted')).toContainText('步长怎么选');

  await selectTreeNode(page, '学习率');
  await expect(composer(page)).toHaveValue('怎么衰减比较好');
  const promised = (await line(page).innerText()).match(/约 ([\d,]+)/)![1];
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.locator('.receipt').last()).toHaveText(`依据：来源路径 2 条消息。估算用了 ${promised} / 16,000`);
});

test('监督条：放不下就说差多少；换节点马上换成那个节点的；算不出来不碍事', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '放不下');
  await composer(page).fill('长'.repeat(17_000));
  await expect(line(page)).toHaveText(/^放不下，超出约 1,\d{3}。/);
  await expect(page.locator('.context-bar')).toHaveClass(/over/);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('太长');
  await expect(composer(page)).toHaveValue('长'.repeat(17_000)); // 字还在

  await composer(page).fill('');
  await expect(line(page)).toHaveText('这一问只带问题本身，没有上文');
  await page.route('**/context/estimate', (route) => route.fulfill({ status: 500, json: { detail: '算不出来' } }));
  await composer(page).fill('照样能问');
  await expect(line(page)).toHaveCount(0);
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.locator('.message.assistant')).toContainText('照样能问');
});
