import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { createRegion, openRegions } from './helpers';

const ollama = 'http://localhost:11434/v1';
const studio = 'http://localhost:1234/v1';
const profile = {
  id: 'a72c91b4-bf6d-417c-a669-816fbef213bc', name: '本机目录样例', baseUrl: ollama,
  model: 'existing', provider: 'openai', capabilities: ['chat'], verified: [], ready: true,
  inputBudget: null, outputLimit: null, hasKey: true,
};
const button = (within: Locator, name: string) => within.getByRole('button', { name, exact: true });
const item = (id: string) => ({ id, cloud: false, embeddingOnly: false });
const listing = (route: Route, models: object[], partial = false) =>
  route.fulfill({ json: { source: 'openai', models, partial } });
const reject = (route: Route, code: string, message: string) =>
  route.fulfill({ status: 502, json: { detail: { code, message } } });

// 不更改全局模型设置。目录、保存、测试与模板全部在浏览器截断，运行时无须本机模型服务。
async function open(page: Page, reply: (route: Route, n: number) => Promise<void>) {
  const calls: object[] = [];
  const unexpected: string[] = [];
  await page.route(/\/api\/v1\/settings\/model/, async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path.endsWith('/model')) return route.fulfill({ json: {
      version: 17, provider: 'openai', baseUrl: ollama, model: 'existing', locked: false,
      keyOrigins: ['http://localhost:11434'], profileName: profile.name,
    } });
    if (request.method() === 'GET' && path.endsWith('/model-profiles')) return route.fulfill({ json: {
      profiles: [profile], version: 17, locked: false, defaultId: profile.id, tasks: {}, problem: null,
    } });
    if (request.method() === 'POST' && path.endsWith('/model/catalog')) {
      calls.push(request.postDataJSON());
      return reply(route, calls.length);
    }
    unexpected.push(path);
    return route.abort();
  });
  await page.goto('/');
  await createRegion(page, '模型目录');
  await openRegions(page);
  await page.getByRole('button', { name: /^设置/ }).click();
  const form = page.locator('.model-form');
  await expect(form.getByLabel('模型名称')).toHaveValue('existing');
  return { form, calls, unexpected };
}

test('三种连接同排，旧连接切回自定义只恢复地址和型号，手动获取才用当前密钥，键盘选型号不提交', async ({ page }) => {
  const { form, calls, unexpected } = await open(page, (route, n) => n === 1
    ? listing(route, [item('solo')])
    : route.fulfill({ json: { source: 'ollama', partial: false, models: [
      { ...item('text-vector'), embeddingOnly: true },
      { ...item('chat:8b'), parameters: '8B', sizeBytes: 4800000000, quantization: 'Q4', contextWindow: 8192 },
      item('chat:14b'), { ...item('large:cloud'), cloud: true },
    ] } }));
  const key = form.getByLabel('API 密钥');
  const model = form.getByLabel('模型名称');
  const presets = form.getByRole('group', { name: '模型服务' });
  await expect(presets.getByRole('button')).toHaveText(['OpenAI', 'DeepSeek', '自定义']);
  await expect(button(presets, '自定义')).toHaveAttribute('aria-pressed', 'true');
  await key.fill('discard-on-change');
  await button(presets, 'OpenAI').click();
  await expect(key).toHaveValue('');
  await expect(form.getByLabel('接口地址')).toHaveValue('https://api.openai.com/v1');
  await button(presets, '自定义').click();
  await expect(form.getByLabel('接口地址')).toHaveValue(ollama);
  await expect(model).toHaveValue('existing');
  await expect(key).toHaveValue('');
  await model.fill('');
  expect(calls).toEqual([]);
  await button(form, '获取模型').click();
  await expect(model).toHaveValue('solo');
  expect(calls).toEqual([{ scope: 'chat', baseUrl: ollama, expectedVersion: 17 }]);
  await key.fill('synthetic-local');
  await button(form, '获取模型').click();
  await expect(form.getByRole('option', { name: /text-vector/ })).toBeDisabled();
  await expect(form.getByRole('option', { name: /chat:8b/ })).toContainText('4.8 GB');
  await expect(form.getByRole('option', { name: /large:cloud/ })).toContainText('云端');
  const search = form.getByRole('combobox', { name: '搜索模型' });
  const columns = await form.locator('.connection-presets').evaluate(el => getComputedStyle(el).gridTemplateColumns);
  expect(columns.split(' ')).toHaveLength(3);
  await search.fill('CHAT:');
  await expect(form.getByRole('option')).toHaveCount(2);
  await search.press('ArrowDown');
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(model).toHaveValue('chat:14b');
  await expect(model).toBeFocused();
  await button(form, '查看列表（4）').click();
  await search.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(model).toHaveValue('chat:14b');
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual({ scope: 'chat', baseUrl: ollama, expectedVersion: 17, apiKey: 'synthetic-local' });
  expect(unexpected).toEqual([]);
});

test('自定义手填不访问服务，目录缺失、空列表和拒绝密钥都保留型号', async ({ page }) => {
  const { form, calls, unexpected } = await open(page, (route, n) => {
    if (n === 1) return reject(route, 'catalog_unsupported', '此地址未提供模型列表。请手动填写模型名称。');
    if (n === 2) return listing(route, []);
    if (n === 3) return reject(route, 'llm_auth_failed', '服务拒绝了密钥，请检查后重试。');
    return listing(route, [item('second-choice')], true);
  });
  const model = form.getByLabel('模型名称');
  const key = form.getByLabel('API 密钥');
  await key.fill('synthetic-old');
  await button(form, '自定义').click();
  await expect(key).toHaveValue('synthetic-old');
  await form.getByLabel('接口地址').fill('https://catalog.invalid/v1');
  await expect(key).toHaveValue('');
  await key.fill('synthetic-new');
  await model.fill('manual');
  expect(calls).toEqual([]);
  await button(form, '获取模型').click();
  await expect(form.getByText(/未提供模型列表/)).toBeVisible();
  await button(form, '重新获取').click();
  await expect(form.getByText(/没有返回模型/)).toBeVisible();
  await button(form, '重新获取').click();
  await expect(key).toBeFocused();
  await expect(key).toHaveAccessibleDescription(/拒绝了密钥/);
  await key.fill('synthetic-fixed');
  await button(form, '获取模型').click();
  await expect(form.getByText(/只返回了部分/)).toBeVisible();
  await expect(model).toHaveValue('manual');
  await form.getByLabel('接口地址').fill('https://other.invalid/v1');
  await expect(key).toHaveValue('');
  await expect(form.getByRole('listbox')).toHaveCount(0);
  expect(calls).toHaveLength(4);
  expect(calls[3]).toEqual({ scope: 'chat', expectedVersion: 17,
    baseUrl: 'https://catalog.invalid/v1', apiKey: 'synthetic-fixed' });
  expect(unexpected).toEqual([]);
});

test('手动获取期间的手填和换址优先，云端、向量和不完整目录不自动选', async ({ page }) => {
  let release!: () => void, abandon!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  const late = new Promise<void>(resolve => { abandon = resolve; });
  const { form, calls, unexpected } = await open(page, async (route, n) => {
    if (n === 1) { await slow; return listing(route, [item('late-choice')]); }
    if (n === 2) { await late; return listing(route, [item('abandoned')]).catch(() => undefined); }
    if (n === 3) return listing(route, [{ ...item('hosted'), cloud: true }]);
    if (n === 4) return listing(route, [{ ...item('vector'), embeddingOnly: true }]);
    if (n === 5) return listing(route, [item('partial')], true);
    return reject(route, 'catalog_unreachable', '连不上模型服务。');
  });
  const model = form.getByLabel('模型名称');
  async function fetchAt(address: string) {
    await form.getByLabel('接口地址').fill(address);
    await model.fill('');
    await form.getByRole('button', { name: /^(获取模型|重新获取)$/ }).click();
  }
  await fetchAt(studio);
  await expect(button(form, '获取中…')).toBeDisabled();
  await model.fill('typing');
  release();
  await expect(form.getByRole('option', { name: 'late-choice' })).toBeVisible();
  await expect(model).toHaveValue('typing');
  expect(calls[0]).toEqual({ scope: 'chat', expectedVersion: 17, baseUrl: studio });
  await fetchAt(ollama);
  await expect.poll(() => calls.length).toBe(2);
  await fetchAt(studio);
  await expect(form.getByText(/云端 · 内容可能离开本机/)).toBeVisible();
  abandon();
  await expect(model).toHaveValue('');
  await fetchAt(ollama);
  await expect(form.getByRole('option', { name: /vector/ })).toBeDisabled();
  await expect(model).toHaveValue('');
  await fetchAt(studio);
  await expect(form.getByRole('option', { name: 'partial' })).toBeVisible();
  await expect(model).toHaveValue('');
  await fetchAt(studio);
  await expect(form.getByText(/连不上 LM Studio/)).toBeVisible();
  await model.fill('handwritten');
  await expect(model).toHaveValue('handwritten');
  expect(calls).toHaveLength(6);
  expect(unexpected).toEqual([]);
});

test('窄屏模板仅编辑原件时带编号，复制与导入不自动访问本机', async ({ page }) => {
  const long = 'model-' + 'x'.repeat(180);
  const { calls, unexpected } = await open(page, route => listing(route, [item(long)]));
  await page.setViewportSize({ width: 346, height: 740 });
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: '模型管理' }).click();
  await page.getByRole('button', { name: '模型模板' }).click();
  const panel = page.getByRole('dialog', { name: '设置', exact:true });
  const card = panel.getByRole('article', { name: profile.name });
  const manual = async () => {
    const presets = panel.getByRole('group', { name: '模型服务' }).getByRole('button');
    await expect(presets).toHaveText(['OpenAI', 'DeepSeek', '自定义']);
    const rows = await presets.evaluateAll(items => items.map(b => b.offsetTop));
    expect(new Set(rows).size).toBe(1);
    await button(panel, '获取模型').click();
    await expect(panel.getByRole('option', { name: long })).toBeVisible();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await button(panel, '取消').click();
  };
  await button(card, '编辑').click();
  await expect(panel.locator('.profile-editor').getByLabel('API 密钥')).toHaveAttribute('placeholder', /已保存/);
  expect(calls).toEqual([]);
  await manual();
  await button(card, '复制').click();
  await expect(panel.locator('.profile-editor').getByLabel('API 密钥')).not.toHaveAttribute('placeholder', /已保存/);
  await manual();
  await button(panel, '导入模板').click();
  await panel.getByLabel('模板 JSON').fill(JSON.stringify({
    version: 1, name: '导入服务', baseUrl: ollama, provider: 'openai', model: 'from-file',
    capabilities: ['chat'], inputBudget: null, outputLimit: null,
  }));
  await button(panel, '检查并编辑').click();
  await expect(panel.locator('.profile-editor').getByLabel('模型名称')).toHaveValue('from-file');
  expect(calls).toHaveLength(2);
  await manual();
  const common = { scope: 'template', expectedVersion: 17, baseUrl: ollama };
  expect(calls).toEqual([{ ...common, profileId: profile.id }, common, common]);
  expect(unexpected).toEqual([]);
});

test('粘贴完整的模型接口只建议修正，点击后保留当前输入且不发送请求', async ({ page }) => {
  const { form, calls, unexpected } = await open(page, route => route.abort());
  const input = form.getByLabel('接口地址');
  await input.fill('https://provider.example/v1/chat/completions');
  await form.getByLabel('模型名称').fill('manual-entry');
  await form.getByLabel('API 密钥').fill('draft-local');
  await expect(input).toHaveValue('https://provider.example/v1/chat/completions');
  await button(form, '去掉末尾接口路径').click();
  await expect(input).toHaveValue('https://provider.example/v1');
  await expect(form.getByLabel('模型名称')).toHaveValue('manual-entry');
  await expect(form.getByLabel('API 密钥')).toHaveValue('draft-local');
  expect(calls).toEqual([]);
  expect(unexpected).toEqual([]);
});
