import { expect, type Page } from '@playwright/test';
import { draw, test } from './graphics';
import { composer, createRegion, send } from './helpers';

// 仅模拟 WebView 的消息通道。每条测试的 HTTP 请求仍由 graphics 路由交给独立的离线引擎。
async function android(page: Page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const bridge = {
      onmessage: null as ((event: { data: string }) => void) | null,
      postMessage(raw: string) {
        const { id, path, method, headers, body, shell, cancel } = JSON.parse(raw);
        if (shell || cancel) return;
        if (!path.startsWith('/api/v1/')) throw new Error('预期本地应用请求');
        void fetch(path, { method, headers, body }).then(async response => {
          const data = JSON.stringify({ id, status: response.status, headers: Object.fromEntries(response.headers),
            text: await response.text(), end: true });
          bridge.onmessage?.({ data });
        });
      },
    };
    Object.assign(window, { dmqBridge: bridge });
  });
  await page.goto('/');
  await createRegion(page, '海岸观测与实验条件的记录');
}

const back = (page: Page) => page.evaluate(() => window.dispatchEvent(new CustomEvent('shell', { detail: 'back' })));
test.use({ viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

test('移动端返回逐层关闭路径、图谱全屏和工具抽屉，草稿原样保留', async ({ page }) => {
  await android(page);
  const input = composer(page);
  await input.fill('第一行');
  await input.press('Enter');
  await page.getByRole('button', { name: '查看完整路径' }).tap();
  await expect(page.getByRole('dialog', { name: '完整路径' })).toBeVisible();
  await back(page);
  await expect(page.locator('dialog:modal')).toHaveCount(0);
  await page.getByRole('button', { name: '打开探索工具' }).tap();
  const graph = page.locator('.graph-section');
  await graph.getByRole('button', { name: '全屏', exact: true }).tap();
  await expect(graph).toHaveClass(/graph-full/);
  await back(page);
  await expect(graph).not.toHaveClass(/graph-full/);
  await expect(page.locator('.right-sidebar')).toBeVisible();
  await back(page);
  await expect(page.locator('.right-sidebar')).toBeHidden();
  await expect(input).toHaveValue('第一行\n');
  await expect(page.locator('.message.user')).toHaveCount(0);
});

test('回放里打开跟学选择窗，按一次返回只关选择窗', async ({ page }) => {
  await android(page);
  await send(page, '怎样记录潮汐变化？');
  await page.getByRole('button', { name: '打开探索工具' }).tap();
  await page.locator('.graph-section').getByRole('button', { name: '回放' }).tap();
  const replay = page.locator('dialog.replay');
  await replay.getByRole('button', { name: '导出跟学' }).tap();
  await expect(page.locator('dialog:modal')).toHaveCount(2);
  await back(page);
  await expect(page.locator('dialog:modal')).toHaveCount(1);
  await expect(replay).toBeVisible();
  await page.setViewportSize({ width: 320, height: 285 });
  await expect(replay.getByRole('searchbox')).toBeInViewport({ ratio: 1 });
  await expect.poll(() => replay.locator('.graph-canvas').evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(144);
  await back(page);
  await expect(replay).toBeHidden();
  await expect(page.locator('.right-sidebar')).toBeVisible();
});

test.describe('外接键盘和鼠标', () => {
  test.use({ hasTouch: false });
  test('安卓即使能悬停，回车也只换行，选字不提交', async ({ page }) => {
    await android(page);
    expect(await page.evaluate(() => matchMedia('(hover:hover)').matches)).toBe(true);
    const input = composer(page);
    await input.fill('待核对');
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await expect(input).toHaveValue('待核对');
    await input.press('Enter');
    await expect(input).toHaveValue('待核对\n');
    await expect(page.locator('.message.user')).toHaveCount(0);
  });
});

test('停靠图解可单步、展开、旋转和追问，保留同一画布与未发送的文字', async ({ page }) => {
  await android(page);
  await draw(page, '观察两次标记的移动距离');
  const figure = page.locator('figure[data-figure-id]').first();
  const canvas = figure.locator('canvas[role=img]');
  const first = await canvas.elementHandle();
  const progress = figure.getByLabel('演示进度');
  const button = (name: string) => figure.getByRole('button', { name, exact: true });
  await composer(page).fill('这一步为什么变化？');
  await button('移至右侧').tap();
  const sheet = page.locator('.interaction-sheet');
  await expect(sheet).toBeVisible();
  const controls = sheet.locator('.figure-timeline :is(button,select,input)');
  expect(await controls.count()).toBeGreaterThan(8);
  expect(await controls.evaluateAll(items => items.every(item => item.clientWidth >= 44 && item.clientHeight >= 44))).toBe(true);
  await button('下一步').tap();
  await expect(progress).toHaveValue('1000');
  await button('全屏查看').tap();
  await expect(page.locator('dialog:modal')).toHaveCount(1);
  await back(page);
  await expect(page.locator('dialog:modal')).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.setViewportSize({ width: 800, height: 360 });
  const grip = page.locator('.interaction-divider');
  await expect(grip).toHaveAttribute('aria-valuenow', '400');
  // 手指落点偏离中心线 18px，旋转时仍以手指落点为准。取消手势后宽度不落盘。
  const finger = await page.context().newCDPSession(page);
  await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 418, y: 180 }] });
  await finger.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 448, y: 180 }] });
  await expect(grip).toHaveAttribute('aria-valuenow', '370');
  await finger.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(grip).toHaveAttribute('aria-valuenow', '400');
  await finger.detach();
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(sheet).toBeVisible();
  await expect(progress).toHaveValue('1000');
  expect(await canvas.evaluate((current, original) => current === original, first)).toBe(true);
  await button('问这张图').tap();
  await expect(sheet).toBeHidden();
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue('这一步为什么变化？');
  await expect(page.locator('.message.user')).toHaveCount(1);
  // 原生 WebView 按键盘之上的可用区域重新测量。附图与输入行必须同时可操作。
  await page.setViewportSize({ width: 320, height: 285 });
  await expect(page.locator('.send-button')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '取消附带图示' })).toBeInViewport({ ratio: 1 });
  await expect(composer(page)).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '取消附带图示' }).tap();
  await expect(composer(page)).toHaveValue('这一步为什么变化？');
});
