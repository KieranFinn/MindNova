import { expect, test } from '@playwright/test';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { answers, artifact, createRegion, openRegions, send } from './helpers';

const KEY = 'e2e-not-a-real-key';
const requests: Array<{ headers: IncomingHttpHeaders; body: { model: string; messages: Array<{ role: string; content: string }> } }> = [];
let server: Server;
let address = '';

// 本机上的假供应商，说的是真实的 OpenAI 兼容流式协议；不联网，也不会用到任何真实密钥
test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    requests.push({ headers: request.headers, body: JSON.parse(text) });
    if (request.headers.authorization !== `Bearer ${KEY}`) {
      response.writeHead(401, { 'Content-Type': 'application/json', 'x-should-retry': 'false' });
      response.end(JSON.stringify({ error: { message: `Incorrect API key: ${request.headers.authorization}` } }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const frame = (delta: object, finish: string | null = null) => response.write(`data: ${JSON.stringify({
      id: 'x', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`);
    for (const piece of ['<think>先想想</think>', '\n\n真模型', '的回答：', '**能量守恒**']) frame({ content: piece });
    frame({}, 'stop');
    response.end('data: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

test.afterAll(() => { server.close(); });

test('在设置里接入模型：测试连接、保存、对话、切回离线', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '真模型');
  await page.getByRole('button', { name: '接入真正的模型' }).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  await dialog.getByText('接入真正的模型', { exact: true }).click();
  await expect(dialog.getByLabel('接口地址')).toHaveValue('https://api.deepseek.com');
  await expect(dialog.getByLabel('模型名称')).toHaveValue('deepseek-flash');
  await expect(dialog.locator('.storage-path')).toContainText('e2e.db');
  await page.screenshot({ path: artifact('settings.png') });

  // 在输入框里拖选文字、松手时滑到对话框外面，不能把填到一半的设置关掉
  const box = (await dialog.getByLabel('接口地址').boundingBox())!;
  await page.mouse.move(box.x + box.width - 20, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(5, box.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect(dialog).toBeVisible();

  await dialog.getByLabel('接口地址').fill(address);
  await dialog.getByLabel('模型名称').fill('stub-model');
  await dialog.getByLabel('API 密钥').fill('wrong-key');
  await dialog.getByRole('button', { name: '测试连接' }).click();
  await expect(dialog.getByRole('status')).toContainText('密钥无效');
  await expect(dialog).not.toContainText('wrong-key');

  await dialog.getByLabel('API 密钥').fill(KEY);
  await dialog.getByRole('button', { name: '测试连接' }).click();
  await expect(dialog.getByRole('status')).toContainText('连接正常');
  await dialog.getByRole('button', { name: '保存模型设置' }).click();
  await expect(dialog.getByRole('status')).toContainText('已保存');
  await expect(dialog.getByLabel('API 密钥')).toHaveValue('');
  await expect(dialog.getByLabel('API 密钥')).toHaveAttribute('placeholder', /已经有密钥/);
  await dialog.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.locator('.settings-model')).toHaveText('stub-model');

  await send(page, '能量去哪了', '真模型的回答');
  await expect(answers(page).last().locator('strong')).toHaveText('能量守恒');
  await expect(answers(page).last()).not.toContainText('先想想');
  const last = requests[requests.length - 1];
  expect(last.body.model).toBe('stub-model');
  expect(last.body.messages[last.body.messages.length - 1]).toEqual({ role: 'user', content: '能量去哪了' });

  // 密钥在刷新后仍然有效，但任何接口都不会把它吐出来
  await page.reload();
  expect(await (await page.request.get('/api/v1/settings/model')).text()).not.toContain(KEY);
  await send(page, '再问一次', '真模型的回答');

  await openRegions(page);
  await page.getByRole('button', { name: /^设置/ }).click();
  await dialog.getByText('离线演示', { exact: true }).click();
  await dialog.getByRole('button', { name: '保存模型设置' }).click();
  await expect(dialog.getByRole('status')).toContainText('离线演示');
  await dialog.getByRole('button', { name: '关闭设置' }).click();
  await send(page, '离线了吗');
});
