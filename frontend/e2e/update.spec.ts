import { expect, test, type Page } from '@playwright/test';
import { artifact } from './helpers';

/** 从源码运行时引擎不检查更新，所以这里替它回答；引擎自己的那一半在 backend/tests/test_update.py。 */
async function engineSays(page: Page, start: object = {}) {
  const state = {
    supported: true, current: '1.1', stage: 'none', latest: null as string | null, notes: '', progress: 0,
    message: null as string | null, ...start,
  };
  const asked: string[] = [];
  let offline = false;
  // HTTP 测试页没有原生窗口。仅记录发往外壳的动作，保留原模块的其他能力。
  await page.addInitScript(() => Object.assign(window, { told: [] }));
  await page.route(/\/src\/shared\/shell\.ts(?:\?.*)?$/, route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('original')) return route.continue();
    url.searchParams.set('original', '1');
    return route.fulfill({ contentType: 'text/javascript', body:
      `export * from ${JSON.stringify(url.href)}; export function tellShell(message) { window.told.push(message) }` });
  });
  await page.route('**/api/v1/update**', async (route) => {
    const step = new URL(route.request().url()).pathname.replace('/api/v1/update', '');
    asked.push(step);
    if (step && offline) return route.fulfill({ status: 422, json: { detail: '连不上下载新版的地方，请检查网络后再试' } });
    if (step === '/download' && state.stage === 'available') Object.assign(state, { stage: 'downloading', message: null });
    return route.fulfill({ json: state });
  });
  const installs = () => page.evaluate(() =>
    (window as unknown as { told: Array<{ kind: string }> }).told.filter((item) => item.kind === 'update').length);
  return { state, asked, installs, disconnect: () => { offline = true; } };
}

const NEW = { stage: 'available', latest: '1.2', notes: '- 图谱更快了' };

test('有新版会提醒，点一下就下载，好了交给外壳换上', async ({ page }) => {
  const { state, installs } = await engineSays(page, NEW);
  await page.goto('/');
  const notice = page.getByRole('region', { name: '新版本' });
  await expect(notice).toContainText('有新版 1.2');
  await page.screenshot({ path: artifact('update-available.png') });
  await notice.getByRole('button', { name: '更新并重新打开' }).click();
  const bar = notice.getByRole('progressbar');
  await expect(bar).toBeVisible();
  state.progress = 60;
  await expect(bar).toHaveAttribute('value', '60');
  expect(await installs()).toBe(0);
  state.stage = 'ready';
  await expect.poll(installs).toBe(1);
  // 外壳没换成（比如还在生成回答，选了继续等），可以再来一次
  await notice.getByRole('button', { name: '重新打开并更新' }).click();
  await expect.poll(installs).toBe(2);
});

test('下载没成功会说明原因，可以重试', async ({ page }) => {
  const { state, installs } = await engineSays(page, NEW);
  await page.goto('/');
  const notice = page.getByRole('region', { name: '新版本' });
  await notice.getByRole('button', { name: '更新并重新打开' }).click();
  await expect(notice.getByRole('progressbar')).toBeVisible();
  Object.assign(state, { stage: 'available', message: '下载中途断开了，请重试' });
  await expect(notice.getByRole('status')).toHaveText('下载中途断开了，请重试');
  await notice.getByRole('button', { name: '重试' }).click();
  await expect(notice.getByRole('progressbar')).toBeVisible();
  expect(await installs()).toBe(0);
});

test('以前下载好的新版不会自己换上，要点了才换', async ({ page }) => {
  const { installs } = await engineSays(page, { ...NEW, stage: 'ready', progress: 100 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: '重新打开并更新' })).toBeVisible();
  expect(await installs()).toBe(0);
});

test('设置里能手动检查，能关掉自动检查', async ({ page }) => {
  const { state, asked, disconnect } = await engineSays(page);
  await page.goto('/');
  await expect.poll(() => asked).toContain('/check');
  await expect(page.getByRole('region', { name: '新版本' })).toHaveCount(0);
  await page.getByRole('button', { name: /^设置/ }).click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'数据与版本'}).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  await expect(dialog).toContainText('现在是 1.1');
  await dialog.getByRole('button', { name: '检查更新' }).click();
  await expect(dialog).toContainText('已经是最新版');
  await dialog.getByRole('checkbox', { name: /打开应用时看看有没有新版/ }).uncheck();
  await page.screenshot({ path: artifact('update-settings.png') });

  asked.length = 0;
  await page.reload();
  await expect.poll(() => asked).toContain('');
  await page.getByRole('button', { name: /^设置/ }).click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'数据与版本'}).click();
  await expect(dialog.getByRole('checkbox', { name: /打开应用时看看有没有新版/ })).not.toBeChecked();
  expect(asked).not.toContain('/check');

  // 菜单里的“检查更新”
  Object.assign(state, NEW);
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('shell', { detail: 'check-update' })));
  await expect(dialog).toContainText('图谱更快了');
  disconnect();
  await dialog.getByRole('button', { name: '更新并重新打开' }).click();
  await expect(dialog).toContainText('请检查网络');
});

test('从源码运行时不提更新的事', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /^设置/ }).click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'数据与版本'}).click();
  await expect(page.getByRole('dialog', { name: '设置' })).toContainText('数据');
  await expect(page.getByRole('dialog', { name: '设置' })).not.toContainText('检查更新');
});
