import { expect, test, type Page, type Route } from '@playwright/test';
import { addRoot, composer, createRegion, currentTitle, regionId, selectTreeNode, send } from './helpers';

const graph = (page: Page) => page.locator('.graph-section');
const node = (page: Page, title: string) => graph(page).locator('.react-flow__node').filter({ hasText: title });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const open = (page: Page) => graph(page).getByRole('button', { name: '抽象', exact: true }).click();
const title = '梯度下降';

async function enter(page: Page) {
  await page.goto('/');
  await createRegion(page, title);
  return '/api/v1/regions/' + await regionId(page, title);
}

async function adopt(page: Page) {
  await open(page);
  await button(page, '开始抽象').click();
  await button(page, '采用抽象').click();
  await expect(node(page, '优化方法')).toBeVisible();
}

async function editedQuestion(page: Page) {
  await node(page, '牛顿法').click();
  await expect(composer(page)).toHaveValue('');
  await expect(composer(page)).toHaveAttribute('placeholder', /牛顿法.*发散/);
  await composer(page).press('Tab');
  await expect(composer(page)).toHaveValue(/牛顿法.*发散/);
  await composer(page).press('End');
  await composer(page).pressSequentially(' 请给我一个反例。');
  await expect(page.locator('.message.user')).toHaveCount(0);
}

async function loseReply(route: Route) {
  expect((await route.fetch()).ok()).toBeTruthy();
  await route.abort('connectionreset');
}

test('旧窗口不能把未展示的新起点发给模型，刷新清单再由我决定', async ({ page }) => {
  const url = await enter(page);
  await open(page);
  await expect(page.locator('[data-root]')).toHaveText([title]);
  const added = await page.request.post(url + '/roots', { data: { title: '牛顿法' } });
  expect(added.ok()).toBeTruthy();
  const refused = page.waitForResponse(r => r.url().endsWith('/abstract'));
  await button(page, '开始抽象').click();
  const first = await refused;
  expect(first.request().postDataJSON().expectedRoots).toEqual([{ id: expect.any(String), title, rounds: 0 }]);
  expect(first.status()).toBe(409);
  expect((await first.json()).detail.code).toBe('roots_changed');
  await expect(page.locator('[data-root]')).toHaveText([title, '牛顿法']);
  await expect(button(page, '采用抽象')).toHaveCount(0);
  const ready = page.waitForRequest(r => r.url().endsWith('/abstract'));
  await button(page, '开始抽象').click();
  expect((await ready).postDataJSON().expectedRoots).toHaveLength(2);
  await button(page, '采用抽象').click();
  await expect(node(page, '优化方法')).toBeVisible();
  await expect(graph(page).locator('.virtual')).toHaveCount(0);
});

for (const stop of ['停止抽象', 'Esc']) {
  test(`模型还在生成，用 ${stop} 停止，只撤销本次抽象且图谱不变`, async ({ page }) => {
    await enter(page);
    const release = Promise.withResolvers<void>();
    const starts: string[] = [];
    const cancelled: string[] = [];
    await page.route('**/abstract', async route => {
      starts.push(route.request().postDataJSON().requestId);
      await release.promise;
      await route.abort();
    });
    await page.route('**/operations/*/cancel', async route => {
      cancelled.push(route.request().url().split('/').at(-2)!);
      await route.fulfill({ json: { state: 'cancelled' } });
    });
    try {
      await open(page);
      await button(page, '开始抽象').click();
      await expect.poll(() => starts).toHaveLength(1);
      if (stop === 'Esc') await page.keyboard.press('Escape');
      else await button(page, stop).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect.poll(() => cancelled).toEqual(starts);
    } finally {
      release.resolve();
    }
    await open(page);
    await expect(button(page, '开始抽象')).toBeEnabled();
    await button(page, '取消').click();
    await expect(graph(page).locator('.react-flow__node')).toHaveCount(1);
    expect(starts).toHaveLength(1);
    expect(cancelled).toEqual(starts);
  });
}

test('采用抽象和确认关联都已写入却丢回复，只读回事实，保留改写且只各存一次', async ({ page }) => {
  const url = await enter(page);
  let adopts = 0, confirms = 0;
  await page.route('**/abstract/apply', route => { adopts++; return loseReply(route); });
  await page.route('**/confirm', route => { confirms++; return loseReply(route); });
  await adopt(page);
  await editedQuestion(page);
  const edited = await composer(page).inputValue();
  await send(page, edited);
  await expect(node(page, '牛顿法')).toHaveClass(/virtual/);
  const checked = page.waitForResponse(r => r.url().endsWith(url + '/nodes') && confirms === 1);
  await button(page, '确认关联').click();
  await checked;
  await expect(node(page, '牛顿法')).not.toHaveClass(/virtual/);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.reload();
  await expect(currentTitle(page)).toHaveText('牛顿法');
  await expect(node(page, '牛顿法')).not.toHaveClass(/virtual/);
  expect(edited).toContain('请给我一个反例。');
  await expect(page.locator('.message.user').getByText(edited, { exact: true })).toBeVisible();
  const trail: {kind: string}[] = await (await page.request.get(url + '/timeline')).json();
  expect(trail.map(s => s.kind).filter(k => ['abstract', 'confirm'].includes(k))).toEqual(['abstract', 'confirm']);
  expect([adopts, confirms]).toEqual([1, 1]);
});

test('抽象写入失败时仍停在后来选的起点，改写中的草稿和原图都在', async ({ page }) => {
  await enter(page);
  await addRoot(page, '牛顿法');
  const release = Promise.withResolvers<void>();
  await page.route('**/abstract/apply', async route => {
    await release.promise;
    await route.fulfill({ status: 409, json: { detail: '预览已经过期' } });
  });
  try {
    await adopt(page);
    await selectTreeNode(page, title);
    await composer(page).fill('先保留这句话');
  } finally {
    release.resolve();
  }
  await expect(page.getByRole('alert')).toContainText('预览已经过期');
  await expect(graph(page).locator('.react-flow__node')).toHaveCount(2);
  await expect(page.locator('.breadcrumbs button')).toHaveText([title]);
  await expect(composer(page)).toHaveValue('先保留这句话');
  await page.reload();
  await expect(currentTitle(page)).toHaveText(title);
  await expect(node(page, '优化方法')).toHaveCount(0);
});

test('确认后立刻刷新，旧清单两次仍标着虚线，读取到正式状态后停止，不再提交', async ({ page }) => {
  const url = await enter(page);
  await adopt(page);
  await editedQuestion(page);
  await send(page, await composer(page).inputValue());
  await expect(button(page, '确认关联')).toBeVisible();
  const old = await page.request.get(url + '/nodes');
  expect(old.ok()).toBe(true);
  const committed = Promise.withResolvers<boolean>();
  const release = Promise.withResolvers<void>();
  let writes = 0, reads = 0;
  await page.route('**/confirm', async route => {
    writes++;
    const saved = await route.fetch();
    committed.resolve(saved.ok());
    await release.promise;
    await route.fulfill({ response: saved }).catch(() => undefined);
  });
  try {
    await button(page, '确认关联').click();
    await expect(node(page, '牛顿法')).not.toHaveClass(/virtual/);
    expect(await committed.promise).toBeTruthy();
    await page.route('**' + url + '/nodes', route => ++reads <= 2 ? route.fulfill({ response: old }) : route.continue());
    await page.reload();
  } finally {
    release.resolve();
  }
  await expect(currentTitle(page)).toHaveText('牛顿法');
  await expect(graph(page).locator('.react-flow__node.virtual')).toHaveCount(1);
  await expect(button(page, '确认关联')).toHaveCount(0);
  await expect(button(page, '从这里分支')).toBeVisible();
  expect({ writes, reads }).toEqual({ writes: 1, reads: 3 });
});

test('确认写入被拒绝，恢复虚线且没有分支入口，原提问保留，可手动再确认', async ({ page }) => {
  await enter(page);
  await adopt(page);
  await editedQuestion(page);
  await send(page, await composer(page).inputValue());
  await page.route('**/confirm', route => route.fulfill({ status: 409, json: { detail: '暂不能确认' } }), { times: 1 });
  await button(page, '确认关联').click();
  await expect(page.getByRole('alert')).toContainText('暂不能确认');
  await expect(node(page, '牛顿法')).toHaveClass(/virtual/);
  await expect(button(page, '从这里分支')).toHaveCount(0);
  await expect(page.locator('.message.user')).toContainText('请给我一个反例。');
  await button(page, '关闭提示').click();
  await button(page, '确认关联').click();
  await expect(node(page, '牛顿法')).not.toHaveClass(/virtual/);
  await expect(button(page, '从这里分支')).toBeVisible();
});

test('从灵感胶囊抽象没存成，回到原胶囊和未发草稿，重启后研究区域不指向临时父主题', async ({ page }) => {
  await enter(page);
  const note = '先记在这里' + test.info().repeatEachIndex;
  const input = page.getByRole('textbox', { name: '新的灵感' });
  await input.fill(note);
  await input.press('Enter');
  await expect(currentTitle(page)).toHaveText(note);
  await expect(page.locator('.message.assistant[data-status="completed"]')).toBeVisible();
  await composer(page).fill('记住我');
  await page.route('**/abstract/apply', route => route.fulfill({ status: 500, json: { detail: '抽象没有写进去' } }));
  await open(page);
  await button(page, '开始抽象').click();
  await button(page, '采用抽象').click();
  await expect(page.getByRole('alert')).toContainText('抽象没有写进去');
  await expect(currentTitle(page)).toHaveText(note);
  await expect(composer(page)).toHaveValue('记住我');
  await page.reload();
  await expect(currentTitle(page)).toHaveText(title);
  await expect(graph(page).locator('.react-flow__node')).toHaveCount(1);
});

test('对话离线、抽象走远程时，先展示真正的接收方、范围、次数上限和停止方式', async ({ page }) => {
  const requests: string[] = [];
  await page.route('**/settings/model?includeVersion=true', async route => {
    const current = await (await route.fetch()).json();
    await route.fulfill({ json: { ...current, provider: 'fake', taskModels: { ...current.taskModels,
      abstract: { provider: 'openai', model: 'topic-demo', baseUrl: 'https://example.invalid/v1' },
    } } });
  });
  await page.route('**/abstract', route => { requests.push('abstract'); return route.abort(); });
  await enter(page);
  await open(page);
  const dialog = page.getByRole('dialog', { name: '抽象父主题' });
  await expect(dialog).toContainText('远程模型 topic-demo（https://example.invalid）');
  await expect(dialog).toContainText('1 个起点的标题和首尾问答摘录');
  await expect(dialog).toContainText('最多调用 1 次，可能收费');
  await expect(dialog).toContainText('停止抽象');
  await button(page, '取消').click();
  expect(requests).toEqual([]);
});

for (const key of ['Tab', 'Enter']) {
  test('虚节点消息还在读取时按 ' + key + ' 就能补全，核对完成前不发问', async ({ page }) => {
    await enter(page);
    const stored = page.waitForResponse('**/abstract/apply');
    await adopt(page);
    expect((await stored).ok()).toBe(true);
    await page.reload();
    const candidate = node(page, '牛顿法');
    await expect(candidate).toBeVisible();
    let release!: () => void;
    const gate = new Promise<void>(done => { release = done; });
    const sent: string[] = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/messages?stream=v2')) sent.push(request.postDataJSON().content);
    });
    let reject = key === 'Enter';
    await page.route('**/nodes/*/messages', async route => {
      await gate;
      if (reject) {
        reject = false;
        return route.fulfill({ status: 503, json: { detail: '读取暂时中断' } });
      }
      return route.continue();
    });
    const input = composer(page);
    const sendNow = button(page, '发送');
    const question = '从更远处开始还收敛吗？';
    try {
      await candidate.click();
      await expect(input).toBeFocused();
      await input.press(key);
      await expect(input).toHaveValue(/牛顿法.*发散/, { timeout: 1500 });
      await input.fill(question);
      await input.press('Enter');
      await expect(sendNow).toBeDisabled();
      expect(sent).toEqual([]);
    } finally {
      release();
    }
    if (key === 'Enter') {
      const messages = page.getByTestId('message-list');
      await expect(messages.getByRole('alert')).toContainText('读取暂时中断');
      await expect(input).toHaveValue(question);
      await expect(sendNow).toBeDisabled();
      await messages.getByRole('button', { name: '重试', exact: true }).click();
    }
    await expect(input).toHaveValue(question);
    await expect(sendNow).toBeEnabled();
    expect(sent).toEqual([]);
    await sendNow.click();
    await expect(button(page, '确认关联')).toBeVisible();
    expect(sent).toEqual([question]);
    await expect(candidate).toHaveClass(/virtual/);
  });
}

test('添加同级已保存却丢回执，保留新起点和改写，不得重发创建或把消息发回原节点', async ({ page }) => {
  const url = await enter(page);
  const response = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let attempts = 0, newId = '';
  const targets: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/messages?')) targets.push(new URL(req.url()).pathname);
  });
  await page.route('**/regions/*/roots', async route => {
    attempts++;
    const actual = await route.fetch();
    expect(actual.ok()).toBeTruthy();
    newId = (await actual.json()).id;
    response.resolve();
    await release.promise;
    await route.fulfill({ status: 503, json: { detail: '本机应答中断' } });
  });
  try {
    await addRoot(page, '小批量训练');
    await response.promise;
    await composer(page).fill('样本太少会增加噪声吗？');
    const reread = page.waitForResponse(res => res.url().endsWith(url + '/nodes') && res.ok(), { timeout: 4000 });
    release.resolve();
    await reread;
    await expect(composer(page)).toHaveValue('样本太少会增加噪声吗？');
    await expect(currentTitle(page)).toHaveText('小批量训练');
    await expect(page.locator('.global-error')).toHaveCount(0);
    expect(targets).toEqual([]);
    await button(page, '发送').click();
    await expect(page.locator('.message.assistant')).toContainText('样本太少');
    await page.reload();
    await expect(currentTitle(page)).toHaveText('小批量训练');
    await expect(page.locator('.message.user')).toHaveCount(1);
    expect(targets).toEqual(['/api/v1/nodes/' + newId + '/messages']);
    expect(attempts).toBe(1);
    const nodes = await (await page.request.get(url + '/nodes')).json();
    expect(nodes).toHaveLength(2);
    expect(nodes.find((n: { id: string }) => n.id !== newId).rounds).toBe(0);
  } finally { release.resolve(); }
});

test('同级写入确实失败，返回原位置，不把同名的其他节点当成这次创建的结果', async ({ page }) => {
  const url = await enter(page);
  const other = await page.request.post(url + '/roots', { data: { title: '同名的其他起点' } });
  await expect(other).toBeOK();
  let attempts = 0, refusedId = '';
  const dependents: string[] = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (refusedId && path.includes('/nodes/' + refusedId + '/')) dependents.push(path);
  });
  await page.route('**/regions/*/nodes', async route => {
    if (refusedId) await new Promise(resolve => setTimeout(resolve, 450)); // 读回尚在路上，估算不得越过核对
    await route.continue();
  });
  await page.route('**/regions/*/roots', async route => {
    attempts++;
    refusedId = route.request().postDataJSON().id;
    await route.fulfill({ status: 503, json: { detail: '同级没有写入' } });
  });
  await graph(page).getByRole('button', { name: '添加同级起点' }).click();
  await page.getByRole('textbox', { name: '同级主题' }).fill('同名的其他起点');
  await button(page, '创建起点').click();
  await expect(page.locator('.global-error')).toContainText('同级没有写入');
  await expect(currentTitle(page)).toHaveText(title);
  await expect(node(page, '同名的其他起点')).toHaveCount(0);
  expect(refusedId).toBeTruthy();
  expect(dependents).toEqual([]);
  expect(attempts).toBe(1);
  await page.reload();
  await expect(node(page, '同名的其他起点')).toHaveCount(1);
  await expect(currentTitle(page)).toHaveText(title);
});
