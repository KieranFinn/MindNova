// 所有浏览器驱动都按界面开关操作，不用抽屉退场时的临时坐标判定展开状态。
export async function openLeft(page) {
  const side = page.locator('.left-sidebar');
  const open = await side.evaluate(el => getComputedStyle(el).position === 'fixed'
    ? el.classList.contains('drawer-open') : getComputedStyle(el).visibility === 'visible');
  if (!open) await page.getByRole('button', { name: /打开区域栏|选择研究区域/ }).first().click();
}

export async function expandRegions(page) {
  await openLeft(page);
  const toggle = page.getByRole('button', { name: '切换研究区域', exact: true });
  await toggle.waitFor();
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
}

export async function createField(page) {
  await openLeft(page);
  const field = page.getByRole('textbox', { name: '区域名称', exact: true });
  if (!await field.isVisible()) await page.getByRole('button', { name: '＋ 新建', exact: true }).click();
  await field.waitFor();
  return field;
}
