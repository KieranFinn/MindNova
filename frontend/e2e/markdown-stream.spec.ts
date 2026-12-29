import { expect, test } from '@playwright/test';
import { answers, composer, createRegion, send } from './helpers';

test('后文继续输出并读回整条回答时，保留前面的代码滚动位置、公式和未发草稿', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '分段阅读');
  let release!: () => void;
  const ready = new Promise<void>(done => { release = done; });
  await page.route(/\/nodes\/[^/]+\/messages(?:\?regionId=[^&]+)?$/, async route => {
    if (route.request().method() === 'GET') await ready;
    await route.continue();
  });
  const fragment = '先读 $x^2$。\n\n```js\nconst row = "' + 'a'.repeat(280) + '";\n```\n\n';
  const text = fragment + '**追加说明**\n\n- 分析输入\n- 检查输出\n\n'.repeat(52) + '最后一段';
  const reply = page.locator('.streaming .markdown');
  try {
    await composer(page).fill(text);
    await composer(page).press('Enter');
    await expect(reply.locator('.hljs-keyword')).toHaveText('const');
    await expect(reply).toContainText('追加说明');
    const code = await reply.locator('pre').elementHandle();
    const formula = await reply.locator('.katex').elementHandle();
    const left = await code.evaluate(el => { el.scrollLeft = 137; return el.scrollLeft; });
    expect(left).toBeGreaterThan(0);
    await composer(page).fill('我正在写的追问');
    await expect(reply).toContainText('最后一段');
    expect(await code.evaluate(el => el.isConnected && el.scrollLeft)).toBe(left);
    expect(await formula.evaluate(el => el.isConnected)).toBe(true);
    release();
    await expect(answers(page)).toHaveCount(1);
    expect(await code.evaluate(el => el.isConnected && el.scrollLeft)).toBe(left);
    expect(await formula.evaluate(el => el.isConnected)).toBe(true);
    await expect(composer(page)).toHaveValue('我正在写的追问');
  } finally {
    release();
  }
});

test('后置链接与脚注更新前文，交互页面两侧的正文各自排版', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '混合正文');
  const text = '正文 [来源][a] 和注释[^1]。\n\n第二段\n\n[a]: https://example.invalid/notes\n\n[^1]: 补充说明。'
    + '\n\n```html\n<!doctype html><html><body><h1>页内标题</h1></body></html>\n```'
    + '\n\n## 观察记录\n\n**对比** $x^2$。';
  await send(page, text);
  const answer = answers(page).last();
  await expect(answer.getByRole('link', { name: '来源', exact: true })).toHaveAttribute('href', 'https://example.invalid/notes');
  await expect(answer.locator('.footnotes')).toContainText('补充说明');
  await expect(answer.locator('.html-answer')).toHaveCount(1);
  await expect(answer.locator('.markdown strong')).toHaveText('对比');
  await expect(answer.locator('.markdown .katex')).toHaveCount(1);
});
