import { expect, test, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { artifact, composer, createRegion, openRegions, send } from './helpers';

// 模型设置属于整台设备。同一时刻只让一个用例更改它。
test.describe.configure({ mode: 'default' });

async function openProfiles(page: Page) {
  await openRegions(page);
  await page.getByRole('button', { name: /^设置/ }).click();
  const panel = page.getByRole('dialog', { name: '设置', exact: true });
  if (page.viewportSize()!.width <= 680) await panel.getByRole('button', { name: '模型管理', exact:true }).click();
  await panel.getByRole('button', { name: '模型模板', exact:true }).click();
  await expect(panel.getByRole('button', { name: '新建模板' })).toBeVisible();
  return panel;
}

test('P03 连接隔离、逐项测试能力、按任务选用模型、切换和删除', async ({ page }) => {
  const calls: string[] = [];
  const key = 'profiles-synthetic-key';
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text);
    const json = (value: object) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    calls.push(body.model);
    if (request.headers.authorization !== 'Bearer ' + key) {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      return response.end(JSON.stringify({ error: { message: key } }));
    }
    if (request.url?.endsWith('/embeddings')) return json({ data: [{ index: 0, embedding: [1, 2] }] });
    const prompt = body.messages.at(-1).content;
    const content = body.messages[0].content.startsWith('INTENT_CHAT_JSON\n') ? '{"completion":"还能再详细解释一下吗？"}'
      : prompt.includes('JSON') ? (calls.length === 3 ? '格式不对' : '{"ok":true}') : '已用专用模型回答';
    if (!body.stream) return json({ choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const frame = { id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] };
    response.end('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const address = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';
  try {
    await page.goto('/');
    await createRegion(page, '模型分工');
    const old = await page.context().newPage();
    await old.goto('/');
    await expect(old.locator('.settings-model')).toHaveText('离线演示');
    await expect(composer(old)).toBeEnabled();
    const panel = await openProfiles(page);
    const action = (name: string) => panel.getByRole('button', { name, exact: true });
    await action('新建模板').click();
    await action('DeepSeek').click();
    await panel.locator('.profile-editor').getByLabel('API 密钥').fill('temporary-key');
    await action('自定义').click();
    await expect(panel.locator('.profile-editor').getByLabel('API 密钥')).toHaveValue('');
    await expect(panel.getByRole('checkbox', { name: '向量' })).toBeDisabled();
    await panel.getByLabel('模板名称').fill('实验服务');
    await panel.locator('.profile-editor').getByLabel('接口地址').fill(address);
    await panel.locator('.profile-editor').getByLabel('模型名称').fill('lab-v1');
    await panel.locator('.profile-editor').getByLabel('API 密钥').fill(key);
    await panel.getByLabel('输入预算').fill('1024');
    await panel.getByLabel('输出上限').fill('128');
    await panel.locator('.profile-editor').getByText('向量', { exact: true }).click();
    await action('保存模板').click();
    await expect(panel.getByRole('status')).toHaveText('模板已保存');
    expect(calls.length).toBe(0);
    const card = panel.getByRole('article', { name: '实验服务' });
    const click = (name: string) => card.getByRole('button', { name, exact: true }).click();
    await click('复制');
    await expect(panel.locator('.profile-editor').getByLabel('API 密钥')).toHaveValue('');
    await expect(panel.getByLabel('模板名称')).toHaveValue('实验服务 副本');
    await action('取消').click();
    await click('编辑');
    await expect(panel.locator('.profile-editor').getByLabel('API 密钥')).toHaveValue('');
    await expect(panel.locator('.profile-editor').getByLabel('API 密钥')).toHaveAttribute('placeholder', /已保存/);
    await panel.locator('.profile-editor').getByLabel('接口地址').fill('https://another.example/v1');
    await expect(panel.locator('.profile-editor').getByLabel('API 密钥')).not.toHaveAttribute('placeholder', /已保存/);
    await action('保存模板').click();
    await expect(panel.getByRole('alert')).toContainText('密钥');
    await action('取消').click();
    expect(calls.length).toBe(0);
    await click('测试能力');
    for (const [index, cap] of ['对话', '流式', '结构化', '结构化', '向量'].entries()) {
      await action('测试' + cap).click();
      const row = panel.locator('.profile-test').filter({ hasText: cap });
      await expect(row.getByRole('status')).toContainText(index === 2 ? 'JSON' : '测试通过');
      expect(calls.length).toBe(index + 1);
    }
    await page.screenshot({ path: artifact('profile-capabilities.png') });
    await action('‹ 返回模板').click();
    await action('任务分配').click();
    await panel.getByRole('combobox', { name: '对话', exact: true }).selectOption({ label: '原有设置' });
    await panel.getByRole('combobox', { name: '早期对话摘要' }).selectOption({ label: '实验服务' });
    await panel.getByRole('combobox', { name: '图示' }).selectOption({ label: '实验服务' });
    await panel.getByRole('combobox', { name: '向量' }).selectOption({ label: '实验服务' });
    for (const name of ['节点整理', '练习分析', '交互图解与讲解', '出题与补题']) {
      const list = panel.getByRole('combobox', { name, exact:true });
      await expect(list).toHaveValue('');
      await list.selectOption({label:'实验服务'});
    }
    await panel.getByRole('combobox', { name: '默认模型' }).selectOption({ label: '实验服务' });
    await page.screenshot({ path: artifact('profile-routing.png') });
    async function saveAndCheck() {
      await action('保存分配').click();
      await expect(panel.getByRole('status')).toHaveText('任务分配已保存');
      await action('模型管理').click();
      await action('模型模板').click();
    }
    await saveAndCheck();
    await expect(card.getByRole('button', { name: '删除' })).toBeDisabled();
    await expect(card.getByText('默认', { exact:true })).toBeVisible();
    await expect(card.getByRole('button', { name: '设为默认' })).toHaveCount(0);
    await expect(card.getByText('当前对话')).toHaveCount(0);
    await action('关闭设置').click();
    await expect(page.locator('.settings-model')).toHaveText('离线对话 · 任务另配');
    await expect(page.getByText(/发送给摘要模板「实验服务」/)).toBeVisible();
    await openProfiles(page);
    await action('任务分配').click();
    const coach = panel.getByRole('switch',{name:'允许 API 分析与调序'});
    await expect(coach).not.toBeChecked();
    await coach.click();
    await expect(coach).toBeChecked();
    await coach.click();
    await expect(coach).not.toBeChecked();
    await panel.getByRole('combobox', { name: '对话', exact: true }).selectOption('');
    await panel.getByRole('combobox', { name: '早期对话摘要' }).selectOption('');
    for (const name of ['节点整理', '练习分析', '交互图解与讲解', '出题与补题']) {
      const list = panel.getByRole('combobox', { name, exact:true });
      await expect(list.locator('option:checked')).toHaveText('实验服务');
      await list.selectOption('');
    }
    await expect(coach).toHaveCount(0);
    await saveAndCheck();
    await expect(card.getByText('当前对话')).toBeVisible();
    await action('关闭设置').click();
    await expect(page.locator('.settings-model')).toHaveText('lab-v1');
    await composer(old).fill('旧窗口未授权材料');
    const blocked = old.waitForResponse((reply) => reply.url().includes('/messages?stream=v2'));
    await old.getByRole('button', { name: '发送', exact: true }).click();
    expect((await blocked).status()).toBe(409);
    await expect(composer(old)).toHaveValue('旧窗口未授权材料');
    await expect(old.getByText(/模型设置已经变化，未发送/)).toBeVisible();
    await old.screenshot({ path: artifact('profile-stale-chat.png') });
    expect(calls).toHaveLength(5);
    await old.getByRole('button', { name: '打开设置', exact: true }).click();
    const stale = old.getByRole('dialog', { name: '设置', exact: true });
    await stale.getByRole('button', { name: '重新加载设置' }).click();
    await expect(stale.getByText('当前对话模板「实验服务」')).toBeVisible();
    await old.close();
    await send(page, '自定义模型', '已用专用模型回答');
    await expect(composer(page)).toHaveAttribute('placeholder', '还能再详细解释一下吗？');
    expect(calls).toEqual(Array(7).fill('lab-v1'));
    await page.reload();
    const saved = await page.request.get('/api/v1/settings/model-profiles');
    expect(await saved.text()).not.toContain(key);
    await openProfiles(page);
    await action('任务分配').click();
    await panel.getByRole('combobox', { name: '默认模型' }).selectOption({ label: '原有设置' });
    await panel.getByRole('combobox', { name: '图示' }).selectOption('');
    await panel.getByRole('combobox', { name: '向量' }).selectOption('');
    await saveAndCheck();
    await click('删除');
    await action('确认删除').click();
    await expect(card).toHaveCount(0);
    await action('关闭设置').click();
    await send(page, '回到离线');
    expect(calls.length).toBe(7);
  } finally {
    server.close();
  }
});

test('手机宽度导入模板，浏览器拒绝存储仍能更改主题和说明档位', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('禁止存储', 'SecurityError'); } });
  });
  await page.goto('/');
  await createRegion(page, '临时窗口');
  const panel = await openProfiles(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByRole('button', { name: '导入模板' }).click();
  await panel.getByLabel('模板 JSON').fill('{"apiKey":"never"}');
  await panel.getByRole('button', { name: '检查并编辑' }).click();
  await expect(panel.getByRole('alert')).toContainText('模板格式不正确');
  await panel.getByLabel('模板 JSON').fill(JSON.stringify({
    version: 1, name: '本机小模型', provider: 'openai', model: 'local', baseUrl: 'http://127.0.0.1:11434/v1',
    capabilities: ['chat'], inputBudget: 4096, outputLimit: 512,
  }));
  await panel.getByRole('button', { name: '检查并编辑' }).click();
  await expect(panel.getByLabel('模板名称')).toHaveValue('本机小模型');
  await expect(panel.locator('.profile-editor').getByLabel('API 密钥')).toHaveValue('');
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: artifact('profile-mobile.png') });
  await panel.getByRole('button', { name: '取消' }).click();
  await panel.getByRole('button', { name: '返回模型管理' }).click();
  await panel.getByRole('button', { name: '返回设置' }).click();
  await panel.getByRole('button', { name: '外观与提示' }).click();
  await page.getByText('工坊', { exact: true }).click();
  await page.getByText('永不', { exact: true }).click();
  await expect(page.getByRole('radio', { name: '永不' })).toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'workshop');
  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('旧窗口保存前核对设置版本，重新加载后不带入旧密钥', async ({ page }) => {
  await page.goto('/');
  await createRegion(page, '多窗口设置核对');
  await openRegions(page);
  await page.getByRole('button', { name: /^设置/ }).click();
  const form = page.getByRole('dialog', { name: '设置', exact: true });
  await form.getByText('接入真正的模型', { exact: true }).click();
  await form.getByLabel('接口地址').fill('http://127.0.0.1:9/v1');
  await form.getByLabel('API 密钥').fill('stale-fixture');
  const before = await (await page.request.get('/api/v1/settings/model-profiles')).json();
  const other = await page.request.put('/api/v1/settings/model-tasks', {
    data: { expectedVersion: before.version, defaultId: before.defaultId, tasks: before.tasks },
  });
  expect(other.ok()).toBe(true);
  await form.getByRole('button', { name: '保存模型设置' }).click();
  await expect(form.getByRole('status')).toContainText('另一窗口');
  await page.screenshot({ path: artifact('profile-conflict.png') });
  await form.getByRole('button', { name: '放弃本次输入，重新加载设置' }).click();
  await expect(form.getByRole('status')).toContainText('已加载最新设置');
  await form.getByText('接入真正的模型', { exact: true }).click();
  await expect(form.getByLabel('API 密钥')).toHaveValue('');
  expect(await (await page.request.get('/api/v1/settings/model-profiles')).json()).toEqual(await other.json());
});
