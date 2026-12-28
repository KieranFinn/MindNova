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

  // 明确换题应排除旧内容。恢复原话题才应显示可追溯的来源。
  await composer(page).fill('换个话题，为什么天空是蓝的？');
  await expect(line(page)).toContainText('这一问不带上文');
  await line(page).click();
  await expect(rows(page)).toHaveText([/^这个问题约 \d+$/]);
  await line(page).click();
  await expect(rows(page)).toHaveCount(0);
  await composer(page).clear();

  const asked = watch(page);
  const continuation = '接着刚才的步长，怎么衰减比较好';
  await composer(page).pressSequentially(continuation, { delay: 30 });
  await line(page).click();
  await expect(rows(page)).toHaveText([/^这个问题约 \d+$/, /^来源「监督条」的 2 条，到 #2 为止 ↗约 \d+$/]);
  await expect.poll(() => asked[asked.length - 1]).toBe(continuation);
  expect(asked.length).toBeLessThan(4); // 不是每个字都去算一次

  await rows(page).getByRole('button', { name: /来源「监督条」/ }).click();
  await expect(currentTitle(page)).toHaveText('监督条');
  await expect(page.locator('.message.highlighted')).toContainText('步长怎么选');

  await selectTreeNode(page, '学习率');
  await expect(composer(page)).toHaveValue(continuation);
  const promised = (await line(page).innerText()).match(/约 ([\d,]+)/)![1];
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(page.locator('.receipt').last()).toHaveText(`依据：来源路径 2 条消息。估算用了 ${promised} / 16,000`);
});

test('上下文收起即停止交互，途中反向展开保留位置，减少动态时立即收起', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await createRegion(page, '展开范围');
  await send(page, '一条可核对的材料');
  await page.setViewportSize({ width: 650, height: 480 });
  const trigger = line(page);
  await trigger.click();
  const details = page.locator('.context-parts .audit-panel details');
  await details.locator('summary').click();
  await expect.poll(() => page.locator('.context-parts').evaluate(el => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(32);
  const before = await trigger.evaluate(async element => {
    const button = element as HTMLButtonElement;
    const parts = button.closest('.context-bar')!.querySelector<HTMLElement>('.context-parts')!;
    const fold = parts.closest<HTMLElement>('.fold')!;
    parts.scrollTop = 32;
    const offset = parts.scrollTop;
    button.click();
    await Promise.resolve();
    const blocked = fold.inert && fold.getAttribute('aria-hidden') === 'true';
    button.click();
    await Promise.resolve();
    return { blocked, active: !fold.inert, same: parts.isConnected, retained: offset === 32 && parts.scrollTop === offset };
  });
  expect(before).toEqual({ blocked: true, active: true, same: true, retained: true });
  await expect(details).toHaveAttribute('open');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await trigger.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(await rows(page).count()).toBe(0);
  await trigger.press('Enter');
  await expect(rows(page)).not.toHaveCount(0);
  await expect(details).not.toHaveAttribute('open');
});

test('依据回执折返复用正文，收完释放，后续重开不遗留禁用状态', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await createRegion(page, '潮位记录');
  await send(page, '潮差是怎样量出来的？');
  const receipt = page.locator('.audit-receipt').last();
  const title = receipt.locator('summary');
  await title.press('Enter');
  await expect(receipt.locator('.audit-panel')).toBeVisible();
  const switched = await receipt.evaluate(async el => {
    const details = el as HTMLDetailsElement;
    const content = details.querySelector<HTMLElement>('.audit-panel')!;
    const toggle = (to: boolean) => new Promise<void>(resolve => {
      details.addEventListener('toggle', () => requestAnimationFrame(() => resolve()), { once: true });
      details.open = to;
    });
    await toggle(false);
    const inert = content.inert;
    await toggle(true);
    return [inert, content.isConnected, content.inert];
  });
  expect(switched).toEqual([true, true, false]);
  await title.press('Enter');
  await expect(receipt.locator('.audit-panel')).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await title.press('Enter');
  await expect(receipt.locator('.audit-panel')).toHaveJSProperty('inert', false);
  expect(await receipt.evaluate(el => el.getAnimations().length)).toBe(0);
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
