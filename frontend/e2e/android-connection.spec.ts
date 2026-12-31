import { expect, test, type Page } from '@playwright/test';
import { androidChannel } from './androidChannel';
import { artifact, composer, createRegion } from './helpers';

test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });

async function phone(page: Page) {
  await androidChannel(page);
  // HTTP 测试页面没有 apk 专用的 appassets 域；模拟正式窗口的同一策略。
  await page.addInitScript(() => {
    const mark = () => { document.documentElement.dataset.realModelOnly = 'true'; };
    if (document.documentElement) mark();
    else document.addEventListener('readystatechange', mark, {once:true});
  });
}

test('安卓空库检查对话模板，缺密钥直接连接，可从备份恢复，检查不会发送模型请求', async ({ page }) => {
  await phone(page);
  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() !== 'GET' && req.url().includes('/api/v1/')) writes.push(req.url());
  });
  await page.route('**/api/v1/regions', r => r.fulfill({json:{regions:[]}}));
  await page.route('**/api/v1/capsules', r => r.fulfill({json:[]}));
  let chatReady = false;
  await page.route('**/settings/model?includeVersion=true', r => r.fulfill({ json: {
    version:2, provider:'openai', model:'test-only', baseUrl:'https://model.example.org/v1',
    keyOrigins:['https://model.example.org'], locked:false, chatReady,
  }}));
  await page.goto('/');
  const form = page.getByRole('region',{ name:'连接模型' });
  await expect(form).toBeVisible();
  await expect(form.getByLabel('API 密钥')).toHaveAttribute('required', '');
  await expect(page.getByText('离线演示', {exact:true})).toHaveCount(0);
  await expect(page.locator('#first-question')).toHaveCount(0);
  await form.getByRole('button',{name:'从备份恢复'}).click();
  await expect(page.getByRole('button',{name:'从备份恢复…'})).toBeVisible();
  await page.getByRole('button',{name:'关闭设置'}).click();
  chatReady = true;
  await page.reload();
  await expect(page.locator('#first-question')).toBeVisible();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('button',{name:'打开区域栏'})).toBeVisible();
  expect(writes).toEqual([]);
});

test('安卓升级保留原节点和草稿，模型未连接时可去设置，不能发送占位回答', async ({ page }) => {
  await androidChannel(page);
  await page.goto('/');
  await createRegion(page, '配置迁移检查');
  await phone(page);
  await page.route('**/settings/model?includeVersion=true', r => r.fulfill({json:{
    version:3, provider:'fake', model:'placeholder', baseUrl:'https://model.example.org',
    keyOrigins:[], locked:false, chatReady:false,
  }}));
  await page.reload();
  await expect(page.locator('.breadcrumbs .current')).toHaveText('配置迁移检查');
  const input = composer(page);
  await input.fill('先保留这句');
  await expect(page.getByRole('button',{name:'发送',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'连接模型后继续提问'}).click();
  const dialog = page.getByRole('dialog', {name:'设置'});
  await expect(dialog.getByLabel('API 密钥')).toBeVisible();
  await expect(dialog.getByText('离线演示', {exact:true})).toHaveCount(0);
  await dialog.getByRole('button',{name:'关闭设置'}).click();
  await expect(input).toHaveValue('先保留这句');
});

test('安卓旧模板自动支持结构化任务，保存不探测，手动测试入口保留', async ({ page }) => {
  await phone(page);
  const tests: string[] = [];
  page.on('request', req => { if (req.url().endsWith('/test')) tests.push(req.url()); });
  await page.route('**/settings/model?includeVersion=true', r => r.fulfill({ json: {
    version: 0, provider: 'openai', model: 'isolated', baseUrl: 'http://127.0.0.1:7864/v1',
    keyOrigins: [], locked: false, chatReady: true,
  }}));
  // 只检查提交给引擎的模板，不改变同时运行的其他页面的连接版本。
  await page.route('**/settings/model-profiles/*', async route => {
    const req = route.request();
    expect(req.method()).toBe('PUT');
    const { apiKey, expectedVersion, ...saved } = req.postDataJSON();
    expect(apiKey).toBeNull();
    expect(saved.capabilities).toEqual(['chat', 'structured']);
    const id = new URL(req.url()).pathname.split('/').at(-1);
    await route.fulfill({ json: {
      version: expectedVersion + 1, defaultId: id, tasks: {}, locked: false,
      profiles: [{ ...saved, id, ready: true, verified: [] }],
    }});
  });
  await page.goto('/');
  await page.getByRole('button', { name: '打开区域栏' }).tap();
  await page.locator('.settings-button').tap();
  const panel = page.getByRole('dialog');
  const tap = (name: string) => panel.getByRole('button', { name, exact: true }).tap();
  await tap('模型');
  await tap('模型模板');
  await tap('导入模板');
  await panel.getByLabel('模板 JSON').fill(JSON.stringify({
    version: 1, name: '旧对话模板', provider: 'openai', baseUrl: 'http://127.0.0.1:7864/v1',
    model: 'offline-test', inputBudget: null, outputLimit: null, capabilities: ['chat'],
  }));
  await tap('检查并编辑');
  await expect(panel.getByRole('checkbox', { name: '对话' })).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: /结构化/ })).toHaveCount(0);
  await panel.locator('.choice-group').scrollIntoViewIfNeeded();
  await page.screenshot({ path: artifact('android-structured.png') });
  await tap('保存模板');
  const card = panel.getByRole('article', { name: '旧对话模板' });
  await expect(card.getByText('结构化', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: '测试能力' }).tap();
  await expect(panel.getByRole('button', { name: '测试结构化' })).toBeEnabled();
  expect(tests).toEqual([]);
});

test('安卓快捷菜单可触摸、逐层返回，首问草稿保留，向量与离线模板不会混入对话', async ({ page }) => {
  await phone(page);
  const baseUrl = 'http://127.0.0.1:7864/v1';
  const model = 'mobile-chat';
  const profile = { id:'main', name:'本机对话', model, provider:'openai', baseUrl, ready:true, verified:[], capabilities:['chat'] };
  const data = {
    version:3, model, provider:'openai', baseUrl, keyOrigins:[], locked:false, chatReady:true,
    chatQuick:{profileId:profile.id, defaultBudget:4096},
  };
  await page.route('**/api/v1/regions', r => r.fulfill({json:{regions:[]}}));
  await page.route('**/api/v1/capsules', r => r.fulfill({json:[]}));
  await page.route('**/settings/model?includeVersion=true', r => r.fulfill({json:data}));
  await page.route('**/settings/model-profiles', r => r.fulfill({json:{
    version:3, defaultId:profile.id, tasks:{}, locked:false, profiles:[
      profile, {...profile, id:'vector', model:'embedding-only', capabilities:['embedding']},
      {...profile, id:'fake', provider:'fake', model:'离线演示'},
    ],
  }}));
  await page.route('**/settings/model/catalog', r => r.fulfill({json:{
    source:'openai', partial:false, models:[
      {id:model, contextWindow:8192, reasoningEfforts:['low','high']},
      {id:'embedding-only', embeddingOnly:true},
    ],
  }}));
  const changes: unknown[] = [];
  await page.route('**/settings/model/quick', async r => {
    changes.push(r.request().postDataJSON());
    await r.fulfill({json:{...data, version:4, chatQuick:{...data.chatQuick, effort:'high'}}});
  });
  const back = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('shell', {detail:'back'})));
  await page.goto('/');
  const draft = page.locator('#first-question');
  await draft.fill('暂时不要发送');
  await page.getByRole('button', {name:'打开区域栏'}).tap();
  await page.locator('.chat-picker-toggle').tap();
  const choices = page.locator('.chat-choices');
  await expect(choices.getByRole('button', {name:/mobile-chat/})).toBeVisible();
  await expect(choices).not.toContainText(/离线演示|embedding-only/);
  await back();
  await expect(choices).toBeHidden();
  await expect(page.locator('.settings-button')).toBeVisible();
  await back();
  const dot = page.getByRole('button',{name:'对话快捷设置',exact:true});
  await dot.tap();
  const home = page.getByRole('dialog', {name:'对话快捷设置',exact:true});
  await home.getByRole('button', {name:/^对话模型/}).tap();
  const menu = page.getByRole('dialog', {name:'对话模型',exact:true});
  await expect(menu.getByRole('button', {name:'型号 ' + model})).toBeInViewport({ratio:.99});
  await expect(menu).not.toContainText('embedding-only');
  await back();
  await expect(menu).toBeHidden();
  await expect(home).toBeVisible();
  await back();
  await expect(home).toBeHidden();
  expect(changes).toEqual([]);
  await dot.tap();
  await home.getByRole('button', {name:/^思考程度/}).tap();
  const effort = page.getByRole('dialog', {name:'思考程度',exact:true});
  await effort.getByRole('button', {name:'高',exact:true}).tap();
  await expect(home).toBeHidden();
  expect(changes).toEqual([{expectedVersion:3, profileId:'main', effort:'high', contextWindow:8192}]);
  await expect(draft).toHaveValue('暂时不要发送');
});
