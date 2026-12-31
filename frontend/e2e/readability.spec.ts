import { expect, test } from '@playwright/test';
import { artifact, composer, createRegion, currentTitle, nodeId, openRegions, regionId, send, rootAction } from './helpers';

test('起点刚抽象完就能看见父节点和全部三个同级节点', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/');
  await createRegion(page, '梯度下降全图');
  await rootAction(page, '向上归纳');
  await page.getByRole('button', { name: '开始归纳' }).click();
  await page.getByRole('button', { name: '采用归纳' }).click();
  const cards = page.locator('.graph-canvas .react-flow__node');
  await expect(cards).toHaveCount(4);
  await expect.poll(async () => cards.evaluateAll(items => {
    const box = items[0].closest('.graph-canvas')!.getBoundingClientRect();
    return items.filter(item => {
      // 星图用透明卡片定位，实际命中区域、星点和标题都要落在画布里。
      const parts = item.querySelectorAll('.star-spot, .star-spot .graph-node, .star-caption');
      return parts.length === 3 && Array.from(parts).every(el => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.left >= box.left && rect.right <= box.right &&
          rect.top >= box.top && rect.bottom <= box.bottom;
      });
    }).length;
  }), { timeout: 3000 }).toBe(4);
  await expect(page.locator('.react-flow__node.virtual')).toHaveCount(2);
  await page.screenshot({ path: artifact('抽象后完整画布.png') });
});

test('跨明暗和连续点击切色都保持正文清晰，深层文字不滞后', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '逐帧检查');
  await page.getByRole('button', { name: /^设置/ }).click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'外观与提示'}).click();
  await expect(page.getByRole('dialog', { name: '设置', exact: true })).toHaveCSS('opacity', '1');
  const samples = await page.evaluate(async () => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    function luminance(value: string) {
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data).map(x => x / 255)
        .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
      return .2126 * r + .7152 * g + .0722 * b;
    }
    const dialog = document.querySelector('dialog')!;
    const rows = [];
    for (const [name, delay] of [['档案', 380], ['全息', 380], ['工坊', 380], ['明亮', 380],
      ['工坊', 35], ['档案', 35], ['全息', 35], ['明亮', 380]] as const) {
      const button = Array.from(dialog.querySelectorAll('label')).find(label => label.textContent?.trim() === name)!;
      button.click();
      let minimum = 21, count = 0;
      const begin = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        const a = luminance(getComputedStyle(dialog.querySelector('h2')!).color);
        const b = luminance(getComputedStyle(dialog).backgroundColor);
        minimum = Math.min(minimum, (Math.max(a, b) + .05) / (Math.min(a, b) + .05));
        count++;
      } while (performance.now() - begin < delay);
      rows.push({ name, minimum, count });
    }
    return rows;
  });
  console.log('逐帧外观核对', samples);
  expect(samples.every(row => row.minimum >= 4.5 && row.count > 0)).toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html[data-shifting]')).toHaveCount(0);
});

test('深路径保留当前标题，键盘能逐级查看与搜索，窄屏也能切回祖先', async ({ page }) => {
  const root = '学习率与目标函数的关系';
  await page.goto('/');
  await createRegion(page, root);
  await regionId(page, root);
  let id = await nodeId(page, root);
  const titles = [root];
  for (let index = 1; index <= 13; index++) {
    const title = `第${index}组训练损失与验证集误差的变化`;
    const made = await page.request.post(`/api/v1/nodes/${id}/children`, { data: { title } });
    expect(made.ok()).toBeTruthy();
    id = (await made.json()).id;
    titles.push(title);
  }
  await page.reload();
  const last = page.getByTestId('tree-node-' + id).locator('.tree-select');
  await last.press('Enter');
  await expect(currentTitle(page)).toHaveText(titles.at(-1)!);
  const trail = page.getByRole('navigation', { name: '当前路径' });
  const more = page.getByRole('button', { name: '查看完整路径' });
  for (const width of [1440, 1024, 1000, 999, 360]) {
    await page.setViewportSize({ width, height: 790 });
    await page.evaluate((windowShell) => {
      if (windowShell) document.documentElement.dataset.shell = 'window';
      else delete document.documentElement.dataset.shell;
    }, width === 1024);
    await expect(page.locator('.conversation-header .depth-label')).toContainText('第 13 层分支');
    await expect(page.locator('.conversation-header .diagram-trigger')).toHaveCount(0);
    await expect.poll(() => currentTitle(page).evaluate((button) => {
      const nav = button.closest('nav')!.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return box.left >= nav.left - 1 && box.right <= nav.right + 1 && box.width >= 70;
    }), { timeout: 2500 }).toBeTruthy();
    await expect(more).toBeVisible();
    const header = page.locator('.conversation-header');
    await expect(header).toHaveJSProperty('scrollWidth', await header.evaluate(el => el.clientWidth));
    await expect(header.locator('.companion-mark')).toBeVisible();
    if (width < 1000) await expect(page.locator('.right-sidebar')).toBeHidden();
    else await expect(page.locator('.right-sidebar')).toBeVisible();
    if (width === 360) await expect(page.locator('.left-sidebar')).toBeHidden();
    else {
      await expect(last).toBeInViewport({ ratio: .98 });
      expect(await last.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    }
    if (width === 1440) {
      const selected = page.locator('.graph-section .react-flow__node.selected');
      await expect(selected).toHaveAttribute('data-id', id);
      await expect(selected).toBeInViewport({ ratio: .98 });
    }
    await page.screenshot({ path: artifact('深路径-' + width + '.png') });
    await currentTitle(page).press('Home');
    await expect(trail.getByRole('button', { name: root })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(trail.getByRole('button', { name: titles[1], exact: true })).toBeFocused();
    await page.keyboard.press('End');
    await expect(currentTitle(page)).toBeFocused();
  }
  await openRegions(page);
  await expect(last).toBeInViewport({ ratio: .98 });
  await expect.poll(() => page.locator('.left-sidebar').evaluate(el => el.getBoundingClientRect().left)).toBe(0);
  expect(await last.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(90);
  await page.screenshot({ path: artifact('深路径-树.png') });
  await last.click();
  await more.click();
  const path = page.getByRole('dialog', { name: '完整路径' });
  await expect(path).toHaveCSS('opacity', '1');
  await expect(path.getByRole('button', { name: titles[13], exact: true })).toBeVisible();
  await page.screenshot({ path: artifact('深路径-查找.png') });
  const find = path.getByRole('searchbox');
  await find.fill('不存在的层级');
  await expect(path.getByRole('status')).toContainText('没有');
  await find.fill('第6组');
  await expect(path.locator('li')).toHaveCount(1);
  await find.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(path).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(path).toHaveCount(0);
  await expect(currentTitle(page)).toHaveText(titles[6]);
  await expect(page.locator('body')).toHaveJSProperty('scrollWidth', 360);
});

test.describe('触屏路径', () => {
  test.use({ viewport: { width: 360, height: 760 }, hasTouch: true });
  test('窄屏长标题可完整查看，退出路径不丢草稿，旋转后简短路径自动收回入口', async ({ page }) => {
    const title = '同一批训练数据模型迭代前后的误差分析';
    await page.goto('/');
    await createRegion(page, title);
    await composer(page).fill('这条还没发出');
    const more = page.getByRole('button', { name: '查看完整路径' });
    const path = page.getByRole('dialog', { name: '完整路径' });
    await more.tap();
    await expect(path.getByRole('button', { name: title, exact: true })).toBeVisible();
    await expect(path.getByRole('searchbox')).toHaveCount(0);
    await expect(path).toHaveCSS('opacity', '1');
    await page.screenshot({ path: artifact('深路径-触屏.png') });
    await path.getByRole('button', { name: '关闭完整路径' }).tap();
    await expect(composer(page)).toHaveValue('这条还没发出');
    await page.setViewportSize({ width: 900, height: 490 });
    await expect(more).toHaveCount(0);
    await expect(currentTitle(page)).toBeInViewport({ ratio: .99 });
    await expect(composer(page)).toHaveValue('这条还没发出');
  });
});

test.describe('触屏抽屉', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 780 } });

  test('首次建区域时软键盘挤小窗口，表单和下一栏不重叠，滚动能到设置', async ({ page }) => {
    await page.route('**/api/v1/regions', route => route.fulfill({ json: { regions: [] } }));
    await page.route('**/api/v1/capsules', route => route.fulfill({ json: [] }));
    await page.goto('/');
    await expect(page.getByRole('textbox', { name: '想弄明白什么？' })).toBeVisible();
    await openRegions(page);
    await page.getByRole('button', { name: '＋ 新建' }).click();
    const form = page.getByRole('textbox', { name: '区域名称' });
    await form.fill('梯度下降');
    const side = page.locator('.left-sidebar');
    await expect.poll(() => side.evaluate(el => el.getBoundingClientRect().left)).toBe(0);
    await expect(side.locator('.create-region-form')).toBeVisible();
    for (const [width, height] of [[360, 517], [320, 380], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await expect(form).toHaveValue('梯度下降');
      const gaps = await side.evaluate(el => {
        const box = (q: string) => el.querySelector(q)!.getBoundingClientRect();
        return [
          box('.capsule-section').top - box('.create-region-form').bottom,
          box('.settings-button').top - box('.capsule-section').bottom,
          el.clientWidth - el.scrollWidth,
        ];
      });
      await page.screenshot({ path: artifact('触屏-首次建区域-' + height + '.png') });
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(0);
      const settings = side.getByRole('button', { name: /^设置/ });
      await settings.scrollIntoViewIfNeeded();
      await expect(settings).toBeInViewport({ ratio: 0.99 });
      await form.scrollIntoViewIfNeeded();
      await expect(form).toBeInViewport({ ratio: 0.99 });
    }
    await expect(side.getByRole('button', { name: '创建区域' })).toHaveCSS('user-select', 'none');
    await expect(form).not.toHaveCSS('user-select', 'none');
  });
});

test.describe('触屏图谱', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 796 } });

  test('抽屉里新思路和向上归纳可操作，换页与全屏往返后控件仍在图上', async ({ page }) => {
    await page.goto('/');
    await createRegion(page, '图谱遮挡检查');
    const drawer = page.getByRole('complementary', { name: '探索工具' });
    const open = page.getByRole('button', { name: '打开探索工具' });
    await open.tap();
    const actions = drawer.locator('.graph-actions');
    const inspect = async () => {
      await expect(actions).toBeVisible();
      await expect(actions.getByRole('button', { name: '新思路', exact: true })).toBeVisible();
      await expect(actions.getByRole('button', { name: /向上归纳/ })).toBeVisible();
      await expect.poll(() => actions.locator('button').evaluateAll(buttons => buttons.every(button => {
        const box = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }))).toBe(true);
      await expect(drawer.locator('.tool-body')).toHaveCSS('will-change', 'opacity');
    };
    await inspect();
    await page.screenshot({ path: artifact('触屏-图谱抽屉.png') });
    await drawer.getByRole('button', { name: '全屏', exact: true }).tap();
    await expect.poll(() => drawer.locator('.graph-full').evaluate(el => el.getBoundingClientRect().left)).toBe(0);
    await inspect();
    await drawer.getByRole('button', { name: '退出全屏' }).tap();
    await drawer.getByRole('button', { name: '学习记录', exact: true }).tap();
    await drawer.getByRole('button', { name: '图谱', exact: true }).tap();
    await inspect();
    await drawer.getByRole('button', { name: '关闭探索工具' }).tap();
    await expect(drawer).toBeHidden();
    await open.tap();
    await inspect();
    await actions.getByRole('button', { name: /向上归纳/ }).tap();
    await expect(page.getByRole('button', { name: '开始归纳' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test('四套外观下，选中虚节点到答完都保持虚线，确认时才填上实色', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await createRegion(page, '梯度下降');
  const graph = page.locator('.graph-section');
  const candidate = graph.locator('.react-flow__node').filter({ hasText: '牛顿法' });
  const dot = candidate.locator('.star-spot .graph-node');
  const wire = graph.locator('.react-flow__edge.virtual.active-path .react-flow__edge-path');
  await rootAction(page, '向上归纳');
  await page.getByRole('button', { name: '开始归纳' }).click();
  await page.getByRole('button', { name: '采用归纳' }).click();
  await candidate.click();
  await expect(candidate).toHaveClass(/selected/);
  await expect(candidate).toContainText('待探索');

  const paint = () => dot.evaluate(card => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    function rgb(value: string) {
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    }
    function luminance(value: string) {
      const [r, g, b] = rgb(value).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
      return .2126 * r + .7152 * g + .0722 * b;
    }
    const style = getComputedStyle(card);
    const bg = style.backgroundColor;
    const contrast = (color: string, background = bg) => {
      const a = luminance(color), b = luminance(background);
      return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    };
    const solid = style.getPropertyValue('--pigment').trim();
    const caption = getComputedStyle(card.parentElement!.querySelector('.star-caption')!).color;
    return {
      filled: rgb(bg).join() === rgb(solid).join(), title: contrast(style.color),
      meta: contrast(getComputedStyle(card.querySelector('.graph-node-meta')!).color),
      outline: contrast(style.borderTopColor),
      caption: Math.min(...['--bg','--side'].map(key => contrast(caption, style.getPropertyValue(key).trim()))),
    };
  });
  for (const theme of ['工坊', '全息', '档案', '明亮']) {
    await page.getByRole('button', { name: /^设置/ }).click();
    await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'外观与提示'}).click();
    const dialog = page.getByRole('dialog', { name: '设置', exact: true });
    const radio = dialog.getByRole('radio', { name: theme, exact: true });
    await dialog.locator('label').filter({ has: page.getByRole('radio', { name: theme, exact: true }) }).click();
    await expect(radio).toBeChecked();
    await dialog.getByRole('button', { name: '关闭设置' }).click();
    await expect(page.locator('html[data-shifting]')).toHaveCount(0);
    await expect(dot).toHaveCSS('border-top-style', 'dashed');
    await expect(wire).not.toHaveCSS('stroke-dasharray', 'none');
    const colors = await paint();
    console.log('选中虚节点', theme, colors);
    await graph.screenshot({ path: artifact('待探索-' + theme + '.png') });
    expect(colors.filled).toBe(false);
    expect(colors.outline).toBeGreaterThanOrEqual(3);
    expect(colors.caption).toBeGreaterThanOrEqual(4.5);
    await dot.hover();
    await expect(dot.locator('.graph-node-meta')).toHaveCSS('opacity', '1');
    const expanded = await paint();
    expect(Math.min(expanded.title, expanded.meta)).toBeGreaterThanOrEqual(4.5);
    await page.mouse.move(0, 0);
  }
  await composer(page).press('Tab');
  await send(page, (await composer(page).inputValue()) + ' 请举例。');
  await expect(candidate).toContainText('待确认');
  expect((await paint()).filled).toBe(false);
  await expect(graph.locator('.react-flow__edge.virtual')).toHaveCount(2);
  await graph.screenshot({ path: artifact('回答后待确认.png') });
  await page.getByRole('button', { name: '确认关联' }).click();
  await expect(candidate).not.toHaveClass(/virtual/);
  await expect(dot).toHaveCSS('border-top-style', 'none');
  await expect(graph.locator('.react-flow__edge.virtual')).toHaveCount(1);
  await expect.poll(async () => (await paint()).filled).toBe(true);
  await graph.screenshot({ path: artifact('确认后已转实.png') });
});
