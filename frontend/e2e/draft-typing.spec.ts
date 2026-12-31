import { expect, test, type Page } from '@playwright/test';
import { answers, composer } from './helpers';
import { open } from './embeddedIntent';

/** 记下输入框被替换、失焦和内容变化的先后，失败时直接看得出是谁动了草稿。 */
const watch = (page: Page) => page.addInitScript(() => {
  const log: string[] = [];
  Object.assign(window, { draftLog: log });
  const name = (target: EventTarget | null) => target instanceof HTMLElement
    ? target.tagName + (target.getAttribute('aria-label') ? '[' + target.getAttribute('aria-label') + ']' : '') : 'none';
  const note = (text: string) => log.push(Math.round(performance.now()) + ' ' + text);
  for (const kind of ['focusin', 'focusout', 'beforeinput', 'input']) {
    document.addEventListener(kind, e => note(kind + ' ' + name(e.target) + ' ' + ((e.target as HTMLTextAreaElement).value ?? '')), true);
  }
  document.addEventListener('DOMContentLoaded', () => {
    let seen: Element | null = null;
    let last = '';
    new MutationObserver(() => {
      const now = document.querySelector('textarea[aria-label="输入消息"]') as HTMLTextAreaElement | null;
      if (now !== seen) { note(now ? 'textarea 换新' : 'textarea 移除'); seen = now; }
      const state = now ? now.placeholder + ' | ' + now.value : '';
      if (state !== last) { last = state; note('状态 ' + state); }
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  });
});
const history = (page: Page) => page.evaluate(() => (window as unknown as { draftLog: string[] }).draftLog.slice(-40).join('\n'));

test('回答结束、建议到达的同时一直打字，草稿一个字都不少', async ({ page }) => {
  await watch(page);
  await open(page, true);
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  const box = composer(page);
  for (let round = 1; round <= 3; round++) {
    await box.fill('第 ' + round + ' 问');
    await box.press('Enter');
    const text = 'abcdefghijklmnopqrstuvwxyz0123456789'.repeat(2);
    await page.keyboard.type(text, { delay: 25 });
    await expect(answers(page)).toHaveCount(round, { timeout: 20000 });
    expect(await box.inputValue(), await history(page)).toBe(text);
    await box.fill('');
  }
});

test('灰字建议恰好在粘贴一整句时出现，粘进去的话不会被建议顶掉', async ({ page }) => {
  let release: () => void = () => undefined;
  let gate = Promise.resolve();
  await watch(page);
  await open(page, true, () => gate);
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  const box = composer(page);
  for (let round = 1; round <= 8; round++) {
    gate = new Promise<void>(done => { release = done; });
    await box.fill('第 ' + round + ' 问');
    await box.press('Enter');
    await expect(answers(page)).toHaveCount(round, { timeout: 20000 });
    await page.waitForTimeout(250);
    const text = '紧接着的第 ' + (round + 1) + ' 问';
    release();
    await page.waitForTimeout((round - 1) * 8);
    await box.fill(text);
    await page.waitForTimeout(500);
    expect(await box.inputValue(), await history(page)).toBe(text);
  }
});
