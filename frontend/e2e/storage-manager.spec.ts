import { expect } from '@playwright/test';
import { androidChannel } from './androidChannel';
import { test } from './graphics';
import { composer, createRegion, currentTitle, openRegions } from './helpers';

test('窄屏存储管理仅在原生保存成功且用户确认后清理指定区域', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await androidChannel(page, [204, 422, 200]);
  await page.goto('/');
  const target = '材料的形状在温差变化下有什么影响';
  await createRegion(page, target);
  await composer(page).fill('这份草稿属于待清理区域');
  await createRegion(page, '保留这份');
  await composer(page).fill('我还在写');
  const removed: string[] = [];
  page.on('request', request => {
    if (request.method() === 'DELETE' && request.url().includes('/regions/')) removed.push(request.url());
  });
  await openRegions(page);
  await page.locator('.settings-button').click();
  await page.locator('button[data-page="storage"]').click();
  const manager = page.getByRole('region', { name: '存储管理' });
  await expect(manager.locator('h4')).toContainText('2');
  const row = manager.locator('.storage-region').filter({ hasText: target });
  await row.locator('summary').click();
  const clean = row.getByRole('button', { name: /清理区域/ });
  const backup = manager.getByRole('button', { name: '导出完整备份' });
  await expect(clean).toBeDisabled();
  await row.getByText('导出 Markdown').click();
  await expect(clean).toBeDisabled();
  await backup.click();
  await expect(manager.getByRole('status')).toContainText('取消');
  await expect(clean).toBeDisabled();
  await backup.click();
  await expect(manager.getByRole('alert')).toContainText('没有确认');
  await expect(clean).toBeDisabled();
  await backup.click();
  await expect(clean).toBeEnabled();
  await manager.getByText('占用明细').click();
  await expect(manager.getByText('数据库文件', { exact: true })).toBeVisible();
  await expect(manager.locator('.storage-path')).toHaveCount(0);
  expect(await page.locator('.settings-panel').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await clean.click();
  const modal = page.getByRole('alertdialog');
  await expect(modal).toContainText(target);
  await modal.getByText('取消').click();
  await expect(clean).toBeEnabled();
  expect(removed).toHaveLength(0);
  await clean.click();
  await modal.getByRole('button', { name: '确认清理' }).click();
  await expect(row).toHaveCount(0);
  await expect(manager.getByRole('status')).toContainText('已清理');
  await expect(manager.locator('.storage-region')).toHaveCount(1);
  expect(removed).toHaveLength(1);
  expect(removed[0]).toMatch(/expectedRevision=[0-9a-f]{32}/);
  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(currentTitle(page)).toHaveText('保留这份');
  await expect(composer(page)).toHaveValue('我还在写');
  expect(await page.evaluate(() => localStorage.getItem('deep_mind_hybrid_drafts'))).not.toContain('待清理区域');
});

test('没有原生回执的浏览器能统计和导出单区，不能解锁清理', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '小组讨论');
  await page.locator('.settings-button').click();
  await page.locator('button[data-page="storage"]').click();
  const manager = page.getByRole('region', { name: '存储管理' });
  await expect(manager.locator('.storage-region')).toHaveCount(1);
  await manager.locator('.storage-region summary').click();
  await expect(manager.getByRole('button', { name: /清理区域|导出完整备份/ })).toHaveCount(0);
  await expect(manager.getByRole('button', { name: '导出 Markdown' })).toBeEnabled();
  await manager.getByText('占用明细').click();
  await expect(manager.locator('.storage-path')).toBeVisible();
});

test('清理前同一份资料发生变化会拦截，重新备份后才可清理最后一个区域', async ({ page }) => {
  await androidChannel(page, [200, 200]);
  await page.goto('/');
  await createRegion(page, '第一次命名');
  await composer(page).fill('保留到确认之后再清理');
  await openRegions(page);
  await page.locator('.settings-button').click();
  await page.locator('button[data-page="storage"]').click();
  const manager = page.getByRole('region', { name: '存储管理' });
  await expect(manager.locator('.storage-region')).toHaveCount(1);
  const backUp = manager.getByRole('button', { name: '导出完整备份' });
  await backUp.click();
  await manager.locator('.storage-region summary').click();
  const clear = manager.getByRole('button', { name: /清理区域/ });
  await expect(clear).toBeEnabled();
  await clear.click();
  const modal = page.getByRole('alertdialog');
  const changed = await page.evaluate(async () => {
    const { regions } = await (await fetch('/api/v1/regions')).json();
    const response = await fetch('/api/v1/regions/' + regions[0].id, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '第二次命名' }),
    });
    return response.status;
  });
  expect(changed).toBe(200);
  await modal.getByRole('button', { name: '确认清理' }).click();
  await expect(manager.getByRole('alert')).toContainText('变化');
  await expect(clear).toBeDisabled();
  await expect(manager.locator('.storage-region')).toContainText('第二次命名');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('deep_mind_hybrid_drafts'))).toContain('保留到确认之后再清理');
  await backUp.click();
  await clear.click();
  await modal.getByRole('button', { name: '确认清理' }).click();
  await expect(manager.getByText('本机还没有研究区域。')).toBeVisible();
  await expect(manager.locator('.storage-region')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('deep_mind_hybrid_drafts'))).not.toContain('保留到确认之后再清理');
});

test('安卓数据与版本在窄屏显示安装包提供的版本号和构建号', async ({page})=>{
  await page.setViewportSize({width:320,height:640});
  await androidChannel(page);
  await page.goto('/');
  await createRegion(page,'检查版本');
  await page.evaluate(()=>{document.documentElement.dataset.androidVersion='2.3.4 (12345678)'});
  await openRegions(page);
  await page.locator('.settings-button').click();
  await page.locator('button[data-page="storage"]').click();
  const row=page.locator('.android-version');
  await expect(row).toBeInViewport({ratio:1});
  await expect(row).toContainText('当前版本');
  await expect(row).toContainText('2.3.4 (12345678)');
});
