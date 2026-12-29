import { expect } from '@playwright/test';

/** 独立合成题。应用照常接收模型回答、解析页面，并通过安卓外壳登记预览。 */
export const htmlQuestion = '请制作一份单文件 HTML 交互练习，计算三盒铅笔的总数，允许输入答案并反复核对。';
export const htmlAnswer = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>数一数铅笔</title>
<style>
 body{margin:16px;line-height:1.6;font:16px system-ui}
 h2{font-size:20px} input,button{box-sizing:border-box;min-height:46px;font:inherit}
 input{width:5em;margin:0 6px} output{display:block;margin-top:12px}
</style></head>
<body><h2>数一数铅笔</h2><p>一盒有 4 支，三盒共有多少支？</p>
<label>总数<input id="total" inputmode="numeric" autocomplete="off"></label>
<button type="button" id="check">核对答案</button><output id="result">等待作答</output>
<script>
 let count = 0;
 document.getElementById('check').addEventListener('click', function () {
   const value = document.getElementById('total').value;
   const hint = value === '12' ? '答对了，3 × 4 = 12' : '再算一次';
   count += 1;
   document.getElementById('result').textContent = hint + '，已核对 ' + count + ' 次';
 });
</script></body></html>`;

export async function androidHtml({ phone, device, drawer, press, picture, send, soon }) {
  const { page } = device;
  await drawer('打开区域栏');
  await press('＋ 新建');
  await page.getByRole('textbox', { name: '区域名称' }).fill('交互练习');
  await press('创建区域');
  await soon(page.locator('.breadcrumbs button.current')).toHaveText('交互练习');
  await send(htmlQuestion);
  const panel = page.locator('.message.assistant .html-page');
  const frame = panel.locator('iframe');
  const child = frame.contentFrame();
  const input = child.getByRole('textbox', { name: '总数' });
  const button = child.getByRole('button', { name: '核对答案' });
  const result = child.locator('output');
  const tool = name => panel.getByRole('button', { name, exact: true }).click();
  const draft = page.getByRole('textbox', { name: '输入消息' });
  const note = '如果增加一盒呢？';

  await soon(frame).toBeVisible();
  await soon(frame).toHaveAttribute('src', /^https:\/\/mindnova-preview\.invalid\/[a-f0-9-]{36}$/);
  await soon(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  await soon(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  await soon(input).toBeVisible();
  // 只检查边界，不把主应用的内容或编号写入练习。
  expect(await frame.evaluate(el => el.contentDocument === null &&
    typeof (window.dmqBridge ?? window.chrome?.webview)?.postMessage === 'function')).toBe(true);
  const boundary = await child.locator('body').evaluate(() => ({
    origin: window.origin, host: location.origin, bridge: typeof window.dmqBridge,
    policy: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '',
  }));
  expect(boundary).toMatchObject({ origin: 'null', host: 'https://mindnova-preview.invalid', bridge: 'undefined' });
  expect(boundary.policy).toContain("connect-src 'none'");
  expect(boundary.policy).toContain("form-action 'none'");
  expect(boundary.policy).toContain("frame-src 'none'");

  await draft.fill(note);
  await draft.blur();
  await input.fill('12');
  await button.click();
  await soon(result).toHaveText('答对了，3 × 4 = 12，已核对 1 次');
  const original = await frame.elementHandle();
  const verify = async () => {
    // 子页面内按钮的位置已经稳定时，父层仍可能在平移，点击坐标要等实际过渡结束。
    await soon.poll(() => panel.evaluate(el => el.parentElement?.getAnimations().some(
      animation => animation.id === 'travel' && animation.playState === 'running',
    ))).toBe(false);
    expect(await frame.evaluate((el, first) => el === first, original)).toBe(true);
    await soon(input).toHaveValue('12');
    await soon(result).toHaveText('答对了，3 × 4 = 12，已核对 1 次');
  };
  await tool(phone ? '边看边聊' : '移至右侧');
  const sheet = page.locator('.interaction-sheet.dock-html');
  await soon(sheet).toBeVisible();
  await verify();
  await tool('全屏');
  await soon(page.locator('dialog.html-page:modal')).toBeVisible();
  await verify();
  await picture('交互练习');
  await device.back();
  await soon(page.locator('dialog:modal')).toHaveCount(0);
  await soon(sheet).toBeVisible();
  await verify();
  await tool('移回对话');
  await soon(sheet).toHaveCount(0);
  await verify();
  await button.click();
  await soon(result).toHaveText('答对了，3 × 4 = 12，已核对 2 次');
  await soon(panel.locator('.html-notice')).toHaveCount(0);
  await soon(draft).toHaveValue(note);
  await soon(page.locator('.message.user')).toHaveCount(1);
  await draft.fill('');
  await draft.blur();
}
