import { expect, test, type Page } from '@playwright/test';
import { answers, artifact, composer, createRegion } from './helpers';

const model = '**/settings/model?includeVersion=true';
const idea = (page: Page) => page.getByRole('textbox', { name: '新的灵感' });
const button = (page: Page) => page.getByRole('button', { name: '发送', exact: true });
function outgoing(page: Page) {
  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && /\/(capsules|messages\?stream=v2)$/.test(req.url())) writes.push(req.url().split('/').at(-1)!);
  });
  return writes;
}

test('慢启动先显示模型，未读到前不创建空胶囊、不丢草稿、不自动发问', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(done => { release = done; });
  await page.route(model, async route => {
    await pending;
    await route.continue();
  });
  const writes = outgoing(page);
  await page.goto('/');
  await createRegion(page, '晚到的设置');
  try {
    await expect(idea(page)).toBeDisabled({ timeout: 2000 });
    await composer(page).fill('等我决定再发送');
    await composer(page).press('Enter');
    await expect(composer(page)).toHaveValue('等我决定再发送');
    await expect(button(page)).toBeDisabled();
    expect(writes).toEqual([]);
    await page.screenshot({ path: artifact('先读取模型再发送.png') });
  } finally {
    release();
  }
  await expect(idea(page)).toBeEnabled();
  await expect(button(page)).toBeEnabled();
  await expect(composer(page)).toHaveValue('等我决定再发送');
  expect(writes).toEqual([]);
  await button(page).click();
  await expect(answers(page)).toHaveCount(1);
  expect(writes).toEqual(['messages?stream=v2']);
});

test('模型设置读取失败后可以原地重试，仅在本人发送后记下灵感', async ({ page }) => {
  await page.route(model, route => route.fulfill({ status: 503, json: { detail: '引擎正在启动' } }));
  const writes = outgoing(page);
  await page.goto('/');
  await createRegion(page, '启动时断开');
  await composer(page).fill('我先记下这一句');
  await page.getByRole('button', { name: /^设置/ }).click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  const retry = settings.getByRole('button', { name: '重新读取模型设置' });
  await expect(retry).toBeVisible({ timeout: 2000 });
  await page.unroute(model);
  await retry.click();
  await expect(settings.getByRole('button', { name: '保存模型设置', exact: true })).toBeVisible();
  await settings.getByRole('button', { name: '关闭设置' }).click();
  await expect(composer(page)).toHaveValue('我先记下这一句');
  expect(writes).toEqual([]);
  await idea(page).fill('恢复后再问');
  await idea(page).press('Enter');
  await expect(answers(page)).toHaveCount(1);
  expect(writes).toEqual(['capsules', 'messages?stream=v2']);
});

test('读取设置超时也能补全和改写虚影，重读配置后不补发、不转实', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '梯度下降');
  const graph = page.locator('.graph-section');
  const candidate = graph.locator('.react-flow__node').filter({ hasText: '牛顿法' });
  await graph.getByRole('button', { name: '抽象', exact: true }).click();
  await page.getByRole('button', { name: '开始抽象' }).click();
  const applied = page.waitForResponse('**/abstract/apply');
  await page.getByRole('button', { name: '采用抽象' }).click();
  expect((await applied).ok()).toBe(true);
  await candidate.click();
  await expect(composer(page)).toHaveAttribute('placeholder', /牛顿法.*发散/);

  const writes = outgoing(page);
  // 让请求一直没有答复，等待界面自己终止。取消后不会再把这条请求送到引擎。
  const stalled: string[] = [];
  await page.route(model, route => { stalled.push(route.request().url()); });
  await page.reload();
  const input = composer(page);
  await expect(input).toHaveAttribute('placeholder', /牛顿法.*发散/);
  await input.press('Enter');
  await expect(input).toHaveValue(/牛顿法.*发散/);
  const draft = (await input.inputValue()) + ' 给个数值例子。';
  await input.fill(draft);
  await input.press('Enter');
  await expect(button(page)).toBeDisabled();
  const retry = page.locator('.composer').getByRole('button', { name: '重新读取模型设置' });
  await expect(retry).toBeVisible();
  expect(stalled.length).toBeGreaterThan(0);
  await expect(input).toHaveValue(draft);
  await page.screenshot({ path: artifact('虚影-模型设置超时保留改写.png') });
  await page.unroute(model);
  await retry.click();
  await expect(button(page)).toBeEnabled();
  await expect(input).toHaveValue(draft);
  expect(writes).toEqual([]);
  await expect(candidate).toHaveClass(/virtual/);
  await button(page).click();
  await expect(answers(page)).toHaveCount(1);
  await expect(candidate).toHaveClass(/virtual/);
  await expect(page.getByRole('button', { name: '确认关联' })).toBeVisible();
  expect(writes).toEqual(['messages?stream=v2']);
});
