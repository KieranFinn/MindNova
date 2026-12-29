import { chromium, expect, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composer, createRegion, openRegions, regionActions, rootAction } from './helpers';
import { compare, openBigBang, test } from './report-session';

/** 别的测试同时也在记灵感胶囊。这里只看自己的，所以当作一条都没有。 */
test.beforeEach(({ context }) => context.route('**/api/v1/capsules', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue())));

/** 真的露在屏幕上的说明。 */
const shownHints = (page: Page) => page.locator('[data-hint]').evaluateAll((items) => items
  .filter((item) => {
    const box = item.getBoundingClientRect();
    return box.width > 0 && box.right > 0 && box.left < window.innerWidth;
  })
  .map((item) => (item as HTMLElement).dataset.hint!).sort());
const seen = (page: Page) => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('mindnova_hints') ?? '{"seen":{}}').seen).sort());
const chooseMode = async (page: Page, mode: string) => {
  const radio = page.getByRole('radio', { name: mode, exact: true });
  await page.locator('label').filter({ has: radio }).click();
  await expect(radio).toBeChecked();
};
const pick = async (page: Page, mode: '永不' | '仅初次显示' | '一直') => {
  await openRegions(page);
  await page.getByRole('button', { name: /^设置/ }).first().click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'外观与提示'}).click();
  await chooseMode(page, mode);
  await page.getByRole('button', { name: '关闭设置' }).click();
};

test('说明文字只按实际可见的时间记已读，回到窗口后继续判断', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await createRegion(page, '窗口可见性');
  await expect(page.locator('[data-hint="talk.first"]')).toBeVisible();
  await page.waitForTimeout(900);
  expect(await seen(page)).not.toContain('talk.first');
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => seen(page)).toContain('talk.first');
  await expect(page.locator('[data-hint="talk.first"]')).toBeVisible();
});

test('说明文字：默认只在第一次出现，正看着时一直都在，下次进来就安静了', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '说明文字');
  await page.getByRole('button', { name: '展开灵感胶囊' }).click();
  await expect(page.locator('[data-hint="talk.first"]')).toBeVisible();
  await expect(composer(page)).toHaveAttribute('placeholder', /Shift \+ Enter/);
  await expect.poll(() => seen(page)).toEqual(expect.arrayContaining(['talk.first', 'graph.moves', 'capsule.what', 'composer.keys']));
  await page.waitForTimeout(300);
  await expect(page.locator('[data-hint="graph.moves"]')).toBeVisible(); // 记过了也不当场消失

  await page.reload();
  await expect(composer(page)).toBeVisible();
  expect(await shownHints(page)).toEqual([]);
  // 名字、状态、报错和费用一直都在
  await expect(composer(page)).toHaveAttribute('placeholder', '输入一个问题');
  await expect(page.getByText('现在是离线演示，回答只是占位内容。')).toBeVisible();
  await expect(page.getByRole('heading', { name: '从一个新问题开始' })).toBeVisible();
  await expect(page.getByRole('button', { name: '向上归纳', exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: /^设置/ }).first().click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'外观与提示'}).click();
  await page.getByRole('button', { name: '重新显示初次说明' }).click();
  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.locator('[data-hint="talk.first"]')).toBeVisible();
  await expect(page.locator('[data-hint="graph.moves"]')).toBeVisible();
});

test('说明文字：永不就一句都没有，一直就每次都有；要花钱、会删掉的照样说清楚', async ({ page, reports }) => {
  await page.goto('/');
  await createRegion(page, '三档');
  await pick(page, '永不');
  await expect.poll(() => shownHints(page)).toEqual([]);
  await compare(page, reports.examples[0]);
  for (const name of ['学习记录', 'Big Bang', '图谱']) {
    if (name === 'Big Bang') await openBigBang(page, reports);
    else await page.getByRole('button', { name, exact: true }).click();
    expect(await shownHints(page), name).toEqual([]);
  }
  await expect(page.locator('.graph-actions button').first()).not.toHaveAttribute('title', /从头/);
  await rootAction(page, '向上归纳');
  await expect(page.getByRole('dialog', { name: '向上归纳' })).toContainText('采用前图谱保持原样'); // 发什么、会不会动，不归说明管
  expect(await shownHints(page)).toEqual([]);
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await regionActions(page);
  await page.getByRole('button', { name: /^删除区域/ }).click();
  await expect(page.getByRole('alertdialog')).toContainText('都会删除');
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect((await seen(page)).includes('abstract.what')).toBe(false); // 这一档不记已读

  await pick(page, '一直');
  for (let round = 0; round < 2; round += 1) {
    await page.getByRole('button', { name: '学习记录', exact: true }).click();
    await page.getByRole('button', { name: '图谱', exact: true }).click();
    await expect(page.locator('[data-hint="graph.moves"]')).toBeVisible();
    await page.waitForTimeout(900);
    await page.reload();
    await expect(composer(page)).toBeVisible();
    await expect(page.locator('[data-hint="graph.moves"]')).toBeVisible();
  }
  await expect.poll(() => seen(page)).toContain('graph.moves');
  await pick(page, '仅初次显示'); // 一直显示的时候已经看过了，换回来不再打扰
  await expect(page.locator('[data-hint="graph.moves"]')).toHaveCount(0);
});

test.describe('触屏', () => {
  const viewport = { width: 390, height: 780 };
  test.use({ viewport, hasTouch: true, isMobile: true });

  test('说明文字：手机上抽屉没拉开，里面的说明不算看过', async ({ page }) => {
    await page.goto('/');
    await createRegion(page, '抽屉里的');
    await page.reload();
    await expect(composer(page)).toBeVisible();
    await page.evaluate(() => localStorage.setItem('mindnova_hints', JSON.stringify({ mode: 'first', seen: {} })));
    await page.reload();
    await expect(composer(page)).toBeVisible();
    await page.waitForTimeout(1500);
    const quiet = await seen(page);
    expect(quiet).toContain('talk.first');
    expect(quiet).not.toContain('capsule.what');
    expect(quiet).not.toContain('graph.moves');

    await openRegions(page);
    await page.getByRole('button', { name: '展开灵感胶囊' }).click();
    await expect.poll(() => seen(page)).toContain('capsule.what');
    await expect(page.locator('[data-hint="capsule.what"]')).toBeVisible();
    await page.reload();
    await openRegions(page);
    await page.getByRole('button', { name: '展开灵感胶囊' }).click();
    await page.waitForTimeout(400);
    await expect(page.locator('[data-hint="capsule.what"]')).toHaveCount(0);
    await page.getByRole('button', { name: '关闭区域栏' }).click();
    await page.getByRole('button', { name: '打开探索工具' }).click();
    await expect(page.locator('[data-hint="graph.moves"]')).toBeVisible(); // 右边的抽屉这时才第一次真的打开
  });
});

test('P02 完全退出浏览器再启动，保留已读状态和显示档位，重置后立即可见', async ({ baseURL }, info) => {
  const profile = await mkdtemp(join(tmpdir(), 'mindnova-hints-'));
  const viewport = { width: 1440, height: 960 };
  const visit = async (name: string, inspect: (page: Page) => Promise<void>) => {
    const context = await chromium.launchPersistentContext(profile, {
      baseURL, viewport, headless: true, executablePath: process.env.MINDNOVA_CHROMIUM || undefined,
      recordVideo: info.project.use.video && info.project.use.video !== 'off'
        ? { dir: info.outputPath(name), size: viewport } : undefined,
    });
    const page = context.pages()[0] ?? await context.newPage();
    try {
      await context.route('**/api/v1/capsules', route => route.fulfill({ json: [] }));
      await page.goto('/');
      await inspect(page);
    } finally {
      await context.close();
      const movie = page.video();
      if (movie) info.attachments.push({ name, contentType: 'video/webm', path: await movie.path() });
    }
  };
  try {
    await visit('一 · 首次阅读', async page => {
      await createRegion(page, '重启后继续');
      await expect(page.locator('[data-hint="talk.first"]')).toBeVisible();
      await expect.poll(() => seen(page)).toContain('talk.first');
    });
    await visit('二 · 恢复已读再设为永不', async page => {
      await expect(composer(page)).toHaveAttribute('placeholder', '输入一个问题');
      expect(await seen(page)).toContain('talk.first');
      expect(await shownHints(page)).toEqual([]);
      await pick(page, '永不');
    });
    await visit('三 · 恢复设置后重置', async page => {
      await expect(composer(page)).toBeVisible();
      await page.getByRole('button', { name: /^设置/ }).first().click();
      await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'外观与提示'}).click();
      await expect(page.getByRole('radio', { name: '永不' })).toBeChecked();
      await chooseMode(page, '仅初次显示');
      await page.getByRole('button', { name: '重新显示初次说明' }).click();
      await page.getByRole('button', { name: '关闭设置' }).click();
      await expect(page.locator('[data-hint="talk.first"]')).toBeVisible();
    });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
