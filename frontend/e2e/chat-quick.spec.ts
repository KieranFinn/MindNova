import { expect, test, type Locator } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { artifact, composer, createRegion, openRegions, send } from './helpers';

const kimi = 'kimi-k3.2-flash';
const flash = 'deepseek-v4.1-flash';
const direct = 'deepseek-flash';
const work = [
  { id: kimi, owned_by: 'workbuddy', context_length: 1_000_000, max_output_tokens: 128000,
    only_reasoning: true, reasoning_supported_efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    reasoning_default_effort: 'high' },
  { id: flash, owned_by: 'workbuddy', context_length: 1_000_000, max_output_tokens: 128000,
    only_reasoning: true, reasoning_supported_efforts: ['low', 'high', 'max'], reasoning_default_effort: 'high' },
  { id: 'vector-only', capabilities: ['embedding'] },
];
// 缩小直连样例的窗口，以便核对模型切换后的预算上限。
const deepseek = [{ id: direct, context_window: 24576, max_output_tokens: 4096,
  effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' } }];

type Call = { model: string; reasoning_effort?: string; thinking?: { type: string }; max_tokens?: number };
async function provider(id: string, name: string, model: string, data: object[]) {
  const apiKey = 'synthetic-' + id;
  const calls: Call[] = [];
  let catalogs = 0;
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + apiKey) return res.writeHead(401).end();
    if (req.method === 'GET' && req.url === '/v1/models') {
      catalogs++;
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }));
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end();
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    calls.push(body);
    const delta = { content: '来自 ' + body.model };
    const chunk = { choices: [{ index: 0, delta, finish_reason: 'stop' }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';
  return {
    id, server, calls, catalogs: () => catalogs,
    template: { name, model, baseUrl, provider: 'openai', apiKey, inputBudget: 12000, outputLimit: 1024,
      capabilities: ['chat', 'stream', 'structured'] },
  };
}

const button = (within: Locator, name: string) => within.getByRole('button', { name, exact: true });

// 独占模型设置，前后端走同一套真实保存、预算预览、发送与回执逻辑，只有两个服务商在回环地址模拟。
test('左栏切模板，圆点菜单悬停展开型号、思考和预算，窄屏与刷新后仍按所选参数发送', async ({ page }) => {
  const profiles = '/api/v1/settings/model-profiles';
  const read = async () => (await page.request.get(profiles)).json();
  const before = await read();
  const assign = async (tasks: Record<string, string>) => {
    const result = await page.request.put('/api/v1/settings/model-tasks', { data: {
      tasks, defaultId: before.defaultId, expectedVersion: (await read()).version,
    } });
    expect(result.ok(), await result.text()).toBeTruthy();
  };
  const wb = await provider('quick-wb', 'WorkBuddy', kimi, work);
  const ds = await provider('quick-ds', 'DeepSeek', direct, deepseek);
  const quick = page.getByRole('group', { name: '对话快捷设置', exact: true });
  const dot = button(quick, '对话快捷设置');
  const home = page.getByRole('dialog', { name: '对话快捷设置', exact: true });
  const trigger = (name: string) => home.getByRole('button', { name: new RegExp('^' + name) });
  const checkCollapsed = async () => {
    await expect(dot).toHaveAttribute('aria-expanded', 'false');
    await expect(quick.getByRole('button')).toHaveCount(1);
    const field = (await composer(page).boundingBox())!;
    const point = (await dot.boundingBox())!;
    const left = point.x + point.width / 2 - field.x;
    const bottom = field.y + field.height - (point.y + point.height / 2);
    expect(Math.min(left, bottom)).toBeGreaterThan(0);
    expect(Math.max(left, bottom)).toBeLessThanOrEqual(32);
  };
  const expand = async () => {
    await dot.click();
    await expect(home).toBeVisible();
    await expect(home).toBeInViewport({ ratio: 1 });
  };
  const open = async (name: string, via: 'click' | 'hover' | 'keyboard' = 'click') => {
    if (!(await home.isVisible())) await expand();
    const item = trigger(name);
    if (via === 'hover') await item.hover();
    else if (via === 'keyboard') await item.press('Enter');
    else await item.click();
    const dialog = page.getByRole('dialog', { name, exact: true });
    await expect(dialog).toBeInViewport({ ratio: 1 });
    if (via === 'hover') {
      await expect(item).toHaveAttribute('aria-expanded', 'true');
      const row = (await item.boundingBox())!;
      expect((await dialog.boundingBox())!.x).toBeGreaterThanOrEqual(row.x + row.width);
    }
    return dialog;
  };
  const select = async (dialog: Locator, name: string) => {
    await button(dialog, name).click();
    await expect(dialog).toBeHidden();
    await expect(dot).toHaveAttribute('aria-expanded', 'false');
  };
  const switchConnection = async (profile: RegExp, model: string) => {
    await openRegions(page);
    const label = page.locator('.settings-model');
    await label.click();
    const connections = page.getByRole('group', { name: '对话模型', exact: true });
    await connections.getByRole('button', { name: profile }).click();
    await expect(connections).toBeHidden();
    await expect(label).toHaveText(model);
  };
  const meter = page.getByRole('progressbar', { name: '上下文预览，预计输入用量' });
  try {
    for (const { id, template } of [wb, ds]) {
      const result = await page.request.put(profiles + '/' + id, { data: {
        ...template, expectedVersion: (await read()).version,
      } });
      expect(result.ok(), await result.text()).toBeTruthy();
    }
    await assign({ chat: wb.id, practice: wb.id, intent: before.defaultId });
    await page.addInitScript(() => localStorage.setItem('mindnova.automation.mode', 'focus'));
    await page.goto('/');
    await createRegion(page, '输入框快捷设置');
    const draft = '保留这条未发出的草稿';
    await composer(page).fill(draft);
    await dot.hover();
    await page.waitForTimeout(300); // 超过悬停延迟，入口仍须主动点开。
    await checkCollapsed();
    await expect(meter).toHaveAttribute('aria-valuemax', '12000');
    await page.screenshot({ path: artifact('chat-quick-collapsed.png') });
    await expand();
    await expect(trigger('对话模型')).toHaveAccessibleName('对话模型 · ' + kimi);
    await expect(trigger('思考程度')).toHaveAccessibleName(/默认/);
    await expect(trigger('上下文预算')).toHaveAccessibleName(/自动/);
    await page.screenshot({ path: artifact('chat-quick-home.png') });
    const field = (await composer(page).boundingBox())!;
    await composer(page).click({ position: { x: field.width - 50, y: field.height - 12 } });
    await expect(home).toBeHidden();
    await expect(composer(page)).toHaveValue(draft);
    expect([wb.catalogs(), ds.catalogs()]).toEqual([0, 0]);

    const initialVersion = (await read()).version;
    const catalog = await open('对话模型', 'hover');
    await expect(button(catalog, '型号 ' + flash)).toBeVisible();
    const presets = await open('上下文预算', 'hover');
    await expect(catalog).toBeHidden();
    await expect(button(presets, '8K')).toBeVisible();
    const levels = await open('思考程度', 'hover');
    await expect(presets).toBeHidden();
    await expect(button(levels, '中')).toBeVisible();
    await expect(button(levels, '关闭')).toHaveCount(0);
    // 向右上方移动，短暂掠过「对话模型」再进入已展开的思考子菜单。
    const above = (await trigger('对话模型').boundingBox())!;
    const option = (await button(levels, '跟随默认').boundingBox())!;
    await page.mouse.move(above.x + above.width - 16, above.y + above.height / 2);
    await page.mouse.move(option.x + 18, option.y + option.height / 2);
    await page.waitForTimeout(350); // 跨过延迟切换期，排除仍在等待的误切换。
    await expect(button(levels, '跟随默认')).toBeVisible();
    expect(await button(levels, '跟随默认').evaluate(el => el.matches(':hover'))).toBe(true);
    await expect(trigger('思考程度')).toHaveAttribute('aria-expanded', 'true');
    expect((await read()).version).toBe(initialVersion);
    expect([wb.catalogs(), ds.catalogs()]).toEqual([1, 0]);
    expect([wb.calls.length, ds.calls.length]).toEqual([0, 0]);
    await page.screenshot({ path: artifact('chat-quick-effort.png') });
    await select(levels, '极高');
    await select(await open('上下文预算'), '8K');
    await expect(composer(page)).toHaveValue(draft);
    await expect(meter).toHaveAttribute('aria-valuemax', '8192');
    await composer(page).fill('词'.repeat(8300));
    await expect(page.locator('.context-line')).toContainText('无法发送');
    await composer(page).fill(draft);
    await expect(page.locator('.context-line')).not.toContainText('无法发送');
    expect(ds.catalogs()).toBe(0);
    await expect(composer(page)).toHaveValue(draft);
    expect(wb.calls).toHaveLength(0);
    await send(page, draft, '来自 ' + kimi);
    expect(wb.calls[0]).toMatchObject({ model: kimi, reasoning_effort: 'xhigh', max_tokens: 1024 });
    const receipt = page.locator('.audit-receipt').last();
    await receipt.locator(':scope > summary').click();
    await receipt.getByText('诊断', { exact: true }).click();
    await expect(receipt.locator('.audit-diagnostics')).toContainText('/ 8,192 token');

    const models = await open('对话模型');
    await expect(button(models, '型号 ' + flash)).toBeVisible();
    await expect(button(models, '型号 vector-only')).toHaveCount(0);
    await expect(models.getByRole('button', { name: /^(模板 |管理模型)/ })).toHaveCount(0);
    await expect(models.getByText('连接模板', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: artifact('chat-quick-models.png') });
    await button(models, '返回快捷设置').click();
    await expect(home).toBeVisible();
    await expect(models).toBeHidden();
    await open('思考程度', 'hover');
    await composer(page).click();
    await checkCollapsed();
    await select(await open('对话模型', 'keyboard'), '型号 ' + flash);
    await expect(meter).toHaveAttribute('aria-valuemax', '12000');
    const deep = await open('思考程度');
    await expect(button(deep, '关闭')).toBeVisible();
    await expect(button(deep, '极高')).toHaveCount(0);
    await select(deep, '关闭');
    await send(page, '本轮关闭思考', '来自 ' + flash);
    expect(wb.calls[1]).toMatchObject({ model: flash, thinking: { type: 'disabled' } });
    expect(wb.calls[1]).not.toHaveProperty('reasoning_effort');

    await switchConnection(/DeepSeek/, direct);
    expect((await read()).tasks).toEqual({ chat: ds.id, practice: wb.id, intent: before.defaultId });
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 346, height: 700 });
    await checkCollapsed();
    await expand();
    await expect(trigger('对话模型')).toHaveAccessibleName('对话模型 · ' + direct);
    const budget = await open('上下文预算');
    const custom = budget.getByLabel('自定义输入预算');
    await expect(custom).toHaveAttribute('max', '23552');
    await expect(button(budget, '32K')).toHaveCount(0);
    await expect(budget).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: artifact('chat-quick-narrow.png') });
    await custom.fill('23553');
    await expect(button(budget, '应用')).toBeDisabled();
    await custom.fill('11000');
    await select(budget, '应用');
    await expect(meter).toHaveAttribute('aria-valuemax', '11000');
    expect(await quick.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    await select(await open('思考程度'), '最大');
    expect(ds.calls).toHaveLength(0);
    await page.reload();
    await expect(meter).toHaveAttribute('aria-valuemax', '11000');
    await send(page, '直连提问', '来自 ' + direct);
    expect(ds.calls[0]).toMatchObject({ model: direct, reasoning_effort: 'max', max_tokens: 1024 });
    await page.setViewportSize(desktop);
    await switchConnection(/WorkBuddy/, flash);
    await expand();
    await expect(trigger('对话模型')).toHaveAccessibleName('对话模型 · ' + flash);
    await expect(trigger('思考程度')).toHaveAccessibleName(/关闭/);
    await select(await open('对话模型'), '型号 ' + kimi);
    await expand();
    await expect(trigger('思考程度')).toHaveAccessibleName(/极高/);
    await expect(meter).toHaveAttribute('aria-valuemax', '8192');
    await select(await open('上下文预算'), '自动');
    await expect(meter).toHaveAttribute('aria-valuemax', '12000');
    const refresh = await open('对话模型', 'hover');
    await expect(button(refresh, '型号 ' + flash)).toBeVisible();
    const previous = wb.catalogs();
    await button(refresh, '刷新').click();
    await expect.poll(wb.catalogs).toBeGreaterThan(previous);
    await expect(button(refresh, '型号 ' + flash)).toBeVisible();
    await button(refresh, '型号 ' + flash).press('Escape');
    await expect(refresh).toBeHidden();
    await expect(dot).toBeFocused();
    await checkCollapsed();
    expect([wb.calls.length, ds.calls.length]).toEqual([2, 1]);
  } finally {
    wb.server.close();
    ds.server.close();
    await assign(before.tasks);
    for (const { id } of [wb, ds]) {
      const state = await read();
      if (state.profiles.some((p: { id: string }) => p.id === id)) {
        const deleted = await page.request.delete(profiles + '/' + id + '?expectedVersion=' + state.version);
        expect(deleted.ok(), await deleted.text()).toBeTruthy();
      }
    }
  }
});
