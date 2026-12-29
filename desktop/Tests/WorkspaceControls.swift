/// 窗口测试只通过可见入口展开列表和操作菜单，按本次隔离库中的编号重新定位。
let workspaceControls = """
window.headerGap = selector => {
  const header = $(selector), rect = header.getBoundingClientRect(), y = rect.bottom - 14;
  for (let x = rect.right - 5; x > rect.left; x -= 8) {
    const target = document.elementFromPoint(x, y);
    if (header.contains(target) && !target.closest('button, a, input, textarea, select')) return [x, y];
  }
  throw Error('标题文字旁没有可拖动的空白区域');
};
window.regionInput = async () => {
  const field = () => $('.create-region-form [aria-label="区域名称"]');
  if (!field()) await press('＋ 新建', await until(() => $('.region-section')));
  return until(field);
};
window.regionByKey = async key => {
  const row = () => [...document.querySelectorAll('.region-row:not(.leaving)')].find(r => r.dataset.flip === key);
  await until(() => row() || $('.region-switch'));
  if (!row()) $('.region-switch[aria-expanded=false]')?.click();
  return until(row);
};
window.pickRegion = async key => {
  const target = await regionByKey(key);
  if (!target.classList.contains('active')) target.querySelector('.region-select').click();
  await until(() => $('.region-row.active')?.dataset.flip === key && $('.tree-section')?.dataset.regionId === key);
};
window.requestRegionDeletion = async (key, name) => {
  const row = await regionByKey(key);
  const menu = await until(() => byText('区域操作 ' + name, row));
  if (menu.getAttribute('aria-expanded') !== 'true') menu.click();
  await press('删除区域 ' + name, row);
};
window.figureExtras = async body => {
  if (body.dataset.extras !== 'true') await press('更多', body);
  await until(() => body.dataset.extras === 'true');
};
"""
