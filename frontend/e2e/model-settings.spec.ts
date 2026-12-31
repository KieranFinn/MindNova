import { expect, test } from '@playwright/test';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { answers, artifact, composer, createRegion, openRegions, send, settingsPage } from './helpers';

// 本文件写入同一个隔离模型设置，不能让几个服务的参数互相覆盖。
test.describe.configure({ mode: 'default' });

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
    const rejection = request.headers.authorization !== `Bearer ${KEY}` ? 401
      : JSON.parse(text).model === 'forbidden' ? 403 : JSON.parse(text).model === 'missing' ? 404 : 0;
    if (rejection) {
      response.writeHead(rejection, { 'Content-Type': 'application/json', 'x-should-retry': 'false' });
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
  await expect(dialog.getByText(/旧型号/)).toHaveCount(0);
  await dialog.getByLabel('模型名称').fill('deepseek-chat');
  await expect(dialog.getByText(/旧型号/)).toBeVisible();
  await dialog.getByRole('button', { name: 'DeepSeek' }).click();
  await expect(dialog.getByText(/旧型号/)).toHaveCount(0);
  await dialog.getByRole('button', { name: '数据与版本' }).click();
  await expect(dialog.locator('.storage-path')).toContainText('e2e.db');
  await settingsPage(page, '模型管理');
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
  await expect(dialog.getByLabel('API 密钥')).toBeFocused();
  await expect(dialog.getByLabel('API 密钥')).toHaveAccessibleDescription(/密钥无效/);
  await expect(dialog.getByText(/测试连接不会保存/)).toBeVisible();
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
  const chats = requests.filter(r => !r.body.messages[0].content.startsWith('INTENT_'));
  const last = chats[chats.length - 1];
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

for (const [status, model, action, field] of [
  [401, 'stub-model', '检查密钥', 'API 密钥'],
  [403, 'forbidden', '检查权限', 'API 密钥'],
  [404, 'missing', '检查模型设置', '模型名称'],
] as const) {
  test('模型拒绝 ' + status + ' 只给一种修复动作，修正后本人重试不重复、不动草稿', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('mindnova.intent.mode', 'off'));
    await page.goto('/');
    await createRegion(page, '拒绝 ' + status);
    const dialog = page.getByRole('dialog', { name: '设置', exact: true });
    const open = async () => {
      await openRegions(page);
      await page.getByRole('button', { name: /^设置/ }).click();
    };
    const save = async () => {
      await dialog.getByRole('button', { name: '保存模型设置' }).click();
      await expect(dialog.getByRole('status')).toContainText(/已保存|离线演示/);
      await dialog.getByRole('button', { name: '关闭设置' }).click();
    };
    const ids: string[] = [];
    page.on('request', request => {
      if (request.url().includes('/messages?stream=v2')) ids.push(request.postDataJSON().request_id);
    });
    await open();
    await dialog.getByText('接入真正的模型', { exact: true }).click();
    await dialog.getByLabel('接口地址').fill(address);
    await dialog.getByLabel('模型名称').fill(model);
    await dialog.getByLabel('API 密钥').fill(status === 401 ? 'invalid-synthetic' : KEY);
    await save();
    const initial = requests.length;
    await composer(page).fill('这是原问题');
    await composer(page).press('Enter');
    const feedback = page.locator('.message.user + .message-feedback');
    await expect(feedback.getByRole('button', {name: action})).toBeVisible();
    await expect(page.locator('.conversation-panel [role=alert]')).toHaveCount(1);
    await expect(page.locator('.conversation-panel')).not.toContainText(/计费|重新生成|重试原请求|invalid-synthetic/);
    await composer(page).fill('还在写这句');
    await page.reload();
    await feedback.getByRole('button', {name: action}).click();
    await expect(dialog.getByLabel(field)).toBeFocused();
    await dialog.getByLabel('API 密钥').fill(KEY);
    await dialog.getByLabel('模型名称').fill('stub-model');
    await save();
    await expect(composer(page)).toHaveValue('还在写这句');
    expect(requests.length).toBe(initial + 1);
    expect(ids).toHaveLength(1);
    await feedback.getByRole('button', {name: '重试原请求'}).click();
    await expect(answers(page)).toHaveCount(1);
    await expect(page.locator('.message.user')).toHaveCount(1);
    await expect(composer(page)).toHaveValue('还在写这句');
    expect(ids).toEqual([ids[0], ids[0]]);
    expect(requests.length).toBe(initial + 2);
    await open();
    await dialog.getByText('离线演示', { exact: true }).click();
    await save();
  });
}

test('Mac 空库只连模型和提问，重新打开直接续写，旧记录未连接时只读', async ({ page }) => {
  // 模拟正式外壳在文档初始化时设置的标记。模型保存、首问建区和流式回答走隔离服务。
  await macWindow(page);
  const route = '**/settings/model?includeVersion=true';
  const settings = await (await page.request.get('/api/v1/settings/model?includeVersion=true')).json();
  const initial = requests.length;
  await page.route(route, r => r.fulfill({json:{...settings, provider:'fake', keyOrigins:[],
    baseUrl:'https://api.deepseek.com', model:'deepseek-flash'}}));
  await page.route('**/api/v1/regions', r => r.fulfill({ json: { regions: [] } }));
  await page.route('**/api/v1/capsules', r => r.fulfill({ json: [] }));
  await page.goto('/');
  const form = page.getByRole('region',{name:'连接模型'});
  const question = page.getByRole('textbox',{name:'想弄明白什么？'});
  const chats = () => requests.slice(initial).filter(r => !r.body.messages[0].content.startsWith('INTENT_'));
  await expect(form).toBeVisible();
  await expect(page.locator('.left-sidebar,.right-sidebar,#first-question')).toHaveCount(0);
  await expect(page.getByText(/离线试用|离线演示|占位回答/)).toHaveCount(0);
  const box = (await form.boundingBox())!;
  expect(Math.abs(box.x + box.width/2 - page.viewportSize()!.width/2)).toBeLessThan(3);
  await expect(form.getByLabel('接口地址')).toHaveCount(0);
  const key = form.getByLabel('API 密钥');
  await form.getByRole('button',{name:'保存并继续'}).click();
  await expect(key).toBeFocused();
  await key.fill('discard-on-change');
  await form.getByRole('button', { name: '自定义', exact: true }).click();
  await expect(key).toHaveValue('');
  await form.getByLabel('接口地址').fill(address);
  await form.getByLabel('模型名称').fill('stub-model');
  await key.fill(KEY);
  await page.unroute(route);
  try {
    await form.getByRole('button',{name:'保存并继续'}).click();
    await expect(question).toBeFocused();
    await expect(page.locator('.first-info')).toContainText('本机服务');
    await expect(page.locator('.first-info')).not.toContainText('可能收费');
    await question.fill('为什么秋天树叶会变黄？');
    const dot = page.getByRole('button', { name: '对话快捷设置', exact: true });
    await dot.press('Enter');
    const quick = page.getByRole('dialog', { name: '对话快捷设置' });
    await expect(quick).toBeInViewport({ ratio: 1 });
    await expect(quick.getByRole('button', { name: '对话模型 · stub-model' })).toBeVisible();
    await dot.click();
    await expect(quick).toBeHidden();
    await expect(question).toHaveValue('为什么秋天树叶会变黄？');
    await page.reload();
    await expect(question).toHaveValue('为什么秋天树叶会变黄？');
    await expect(form).toHaveCount(0);
    expect(requests).toHaveLength(initial);
    await page.unroute('**/api/v1/regions');
    await page.unroute('**/api/v1/capsules');
    await question.press('Enter');
    await expect(answers(page).last()).toContainText('能量守恒');
    await expect(page.locator('.left-sidebar')).toBeVisible();
    expect(chats()).toHaveLength(1);
    expect(requests.length - initial).toBeLessThanOrEqual(2);
    await page.getByRole('button',{name:/^设置/}).click();
    const dialog=page.getByRole('dialog',{name:'设置'});
    await expect(dialog.getByLabel('模型名称')).toHaveValue('stub-model');
    await expect(dialog.getByText('离线演示')).toHaveCount(0);
    await dialog.getByRole('button',{name:'关闭设置'}).click();
  } finally {
    const restored=await page.request.put('/api/v1/settings/model',{data:{provider:'fake',baseUrl:'',model:''}});
    expect(restored.ok()).toBeTruthy();
  }
  await page.reload();
  await expect(answers(page).last()).toContainText('能量守恒');
  await expect(page.getByRole('button',{name:'连接模型后继续提问'})).toBeVisible();
  await composer(page).fill('留在草稿');
  await composer(page).press('Enter');
  await expect(composer(page)).toHaveValue('留在草稿');
  expect(chats()).toHaveLength(1);
  expect(requests.length - initial).toBeLessThanOrEqual(2);
});

async function macWindow(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    const mark = () => { document.documentElement.dataset.realModelOnly = 'true'; };
    if (document.documentElement) mark();
    else document.addEventListener('readystatechange', mark, {once:true});
  });
}

test('Mac 已有在线配置跳过连接并披露预测，损坏的配置不覆盖、不代发', async ({page}) => {
  await macWindow(page);
  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() !== 'GET' && req.url().includes('/api/v1/')) writes.push(req.url());
  });
  await page.route('**/api/v1/regions', r => r.fulfill({json:{regions:[]}}));
  await page.route('**/api/v1/capsules', r => r.fulfill({json:[]}));
  const active = { version:2, provider:'openai', model:'test-only', baseUrl:'https://model.example.org',
    keyOrigins:['https://model.example.org'], locked:false };
  let damaged = false;
  await page.route('**/settings/model?includeVersion=true', r => r.fulfill({json:damaged
    ? { ...active, provider:'fake', locked:true, problem:'模型设置文件无法读取' } : active}));
  await page.setViewportSize({width:820, height:620});
  await page.goto('/');
  const question = page.locator('#first-question');
  await expect(question).toBeFocused();
  await expect(page.locator('.first-info')).toContainText('回答后最多预测一次');
  await expect(page.locator('.first-info')).toContainText('可能收费');
  await question.fill('先写不发送');
  damaged = true;
  await page.reload();
  await expect(page.getByRole('alert')).toHaveText('模型设置文件无法读取');
  await expect(page.locator('#first-question,.first-connection input')).toHaveCount(0);
  damaged = false;
  await page.reload();
  await expect(question).toHaveValue('先写不发送');
  expect(writes).toEqual([]);
});
