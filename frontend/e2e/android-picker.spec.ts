import { expect, test, type Page } from '@playwright/test';
import { androidChannel } from './androidChannel';

test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
const back = (page: Page) => page.evaluate(() => window.dispatchEvent(new CustomEvent('shell', { detail: 'back' })));

async function intentSettings(page: Page) {
  await androidChannel(page);
  await page.route('**/api/v1/regions', route => route.fulfill({ json: { regions: [] } }));
  await page.route('**/api/v1/capsules', route => route.fulfill({ json: [] }));
  await page.goto('/');
  await page.getByRole('button', { name: '打开区域栏' }).tap();
  await page.locator('.settings-button').tap();
  await page.locator('[data-page="automation"]').tap();
  await page.locator('[data-tab="intent"]').tap();
}

test('安卓光效分组、选择及逐层返回，四个主题都跟随应用', async ({ page }) => {
  await intentSettings(page);
  await page.getByText('自定义光效', { exact: true }).tap();
  const field = page.getByLabel('提示场景', { exact: true });
  const sheet = page.getByRole('dialog', { name: '提示场景', exact: true });
  for (const theme of ['light','archive','workshop','hologram']) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
    await field.tap();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading', { name:'侧栏收起时' })).toBeVisible();
    await expect(sheet.getByRole('heading', { name:'发送键' })).toBeVisible();
    await expect(sheet.getByRole('option', { selected:true })).toHaveText('左侧 · 灵感胶囊');
    await expect(sheet).toHaveCSS('background-color', await page.locator('.modal:has(.settings-menu)').evaluate(e => getComputedStyle(e).backgroundColor));
    await back(page);
    await expect(sheet).toHaveCount(0);
    await expect(field).toHaveValue('left');
  }
  await field.tap();
  await sheet.getByRole('option', { name:/识别中/ }).tap();
  await expect(field).toHaveValue('working');
  await expect(page.getByLabel('动效', { exact:true })).toHaveValue('breath');
  await field.tap();
  await expect(sheet.getByRole('option', { selected:true })).toHaveText('识别中');
  await page.keyboard.press('Escape');
  await expect(field).toBeFocused();
});

test('安卓横屏选择不串值，取消、重复选中不触发变更，键盘只提交一次', async ({ page }) => {
  await intentSettings(page);
  await page.getByText('高级设置', { exact:true }).tap();
  const field = page.getByLabel('虚节点数量', { exact:true });
  const before = await field.inputValue();
  await field.evaluate(el => el.addEventListener('change', () => { el.dataset.calls = String(Number(el.dataset.calls ?? 0) + 1); }));
  await field.tap();
  await page.setViewportSize({ width: 740, height: 320 });
  const list = page.getByRole('listbox', { name:'虚节点数量' });
  await expect(list).toBeInViewport();
  await list.getByRole('option', { selected:true }).tap();
  await expect(field).toHaveValue(before);
  await expect(field).not.toHaveAttribute('data-calls');
  await field.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue('8');
  await expect(field).toHaveAttribute('data-calls','1');
  await field.tap();
  await page.touchscreen.tap(10, 10);
  await expect(list).toHaveCount(0);
  await expect(field).toHaveValue('8');
  await expect(field).toHaveAttribute('data-calls','1');
});

test('安卓自选颜色可以预览后放弃，确定后才写入当前光效', async ({ page }) => {
  await intentSettings(page);
  await page.getByText('自定义光效', { exact: true }).tap();
  const color = page.locator('.lamp-swatch input');
  const before = await color.inputValue();
  await page.locator('.lamp-swatch').tap();
  const hex = page.getByLabel('十六进制颜色');
  await hex.fill('123456');
  await back(page);
  await expect(color).toHaveValue(before);
  await page.locator('.lamp-swatch').tap();
  const confirm = page.getByRole('button', {name:'完成',exact:true});
  await hex.fill('xyz');
  await expect(confirm).toBeDisabled();
  await hex.fill('#3399aa');
  await confirm.tap();
  await expect(color).toHaveValue('#3399aa');
  await expect(page.getByLabel('光效颜色')).toHaveValue('custom');
});
