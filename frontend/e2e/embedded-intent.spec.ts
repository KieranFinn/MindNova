import { expect, test, type Page } from '@playwright/test';
import { answers, artifact, composer, send } from './helpers';
import { legacyPractice, studySuggestions } from './intentStudy';
import { awake, revision, pet as companion, place, btn, settings, manage, open, options } from './embeddedIntent';

function barrier() {
  let resume!: () => void;
  const wait = new Promise<void>(done => { resume = done; });
  return { wait, resume };
}
const action = (page: Page) => page.locator('.composer-action');
test.beforeEach(({ page }) => awake(page));
const toggle = (page: Page, name: string) => page.getByRole('switch', { name, exact: true });

test('本机学习反馈补全、刷新和撤权均保留方向草稿，回读不再次预测', async ({ page }) => {
  await open(page,true);
  await studySuggestions(page);
});

test('设置可独立关灯，保留正在预测的建议、手写草稿和上次开关', async ({ page }) => {
  const gate = barrier();
  const { intents, commands } = await open(page, true, mode => mode === 'branch' ? gate.wait : undefined);
  await send(page, '光线方向可以怎样观察？');
  await expect(composer(page)).toHaveAttribute('placeholder', '如果改变观察角度呢？');
  await answers(page).last().getByRole('button', { name: '从这里分支' }).click();
  await expect(action(page)).toHaveAttribute('data-signal', 'working');
  await expect(companion(page)).toHaveAttribute('data-stage', 'working');
  await expect(page.locator('.send-button')).toHaveAccessibleName('停止预测');
  await settings(page);
  await options(page).click();
  await toggle(page, '发送键呼吸灯').click();
  await expect(toggle(page, '发送键呼吸灯')).not.toBeChecked();
  await page.locator('.intent-settings').screenshot({ path: artifact('intent-controls.png') });
  await page.keyboard.press('Escape');
  await expect(action(page)).toHaveAttribute('data-signal', 'off');
  await expect(companion(page)).toHaveAttribute('data-stage', 'off');
  await expect(page.locator('.intent-light')).toBeHidden();
  gate.resume();
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  await composer(page).fill('先保留我自己的问题');
  await expect(page.locator('.send-button')).toHaveAccessibleName('分支提问');
  await settings(page);
  await options(page).click();
  await page.getByLabel('子节点方向预测').selectOption('off');
  await toggle(page, '灵感胶囊虚影').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.intent-map')).toHaveCount(0);
  await expect(composer(page)).toHaveValue('先保留我自己的问题');
  expect(intents).toHaveLength(2);
  await page.reload();
  await settings(page);
  await options(page).click();
  for (const name of ['发送键呼吸灯', '灵感胶囊虚影']) await expect(toggle(page, name)).not.toBeChecked();
  await expect(page.getByLabel('分支首问补全')).toHaveValue('click');
  await expect(page.getByLabel('子节点方向预测')).toHaveValue('off');
  await page.keyboard.press('Escape');
  await expect(composer(page)).toHaveValue('先保留我自己的问题');
  await composer(page).fill('');
  await expect(composer(page)).toHaveAttribute('placeholder', '怎么验证？');
  expect(intents.map(row => [row.mode,row.window])).toEqual([['chat',4096],['branch',8192]]);
  expect(intents[1].withDirections).toBe(true);
  expect(commands).toEqual([]);
});

test('只开虚节点时按方向补全，关闭意图后仍可编辑，窄窗不发生横向溢出', async ({ page }) => {
  const { intents } = await open(page, true);
  await settings(page);
  await options(page).click();
  await page.getByLabel('分支首问补全').selectOption('off');
  await page.getByText('仅分支', { exact: true }).click();
  await expect(toggle(page, '灵感胶囊虚影')).toBeDisabled();
  await page.setViewportSize({ width: 375, height: 780 });
  const within = (selector: string) => page.locator(selector).evaluate(e => e.scrollWidth <= e.clientWidth + 1);
  expect(await within('.intent-settings')).toBe(true);
  await page.keyboard.press('Escape');
  const submission = page.waitForRequest(r => r.method() === 'POST' && r.url().includes('/messages?stream='));
  await send(page, '分开理解两个方向');
  expect((await submission).postDataJSON().nodeReview).toBeUndefined();
  await answers(page).last().getByRole('button', { name: '从这里分支' }).click();
  await page.locator('.intent-choices').getByText('反射').click();
  await expect(composer(page)).toHaveAttribute('placeholder', '反射角如何测量？');
  expect(await within('.composer-row')).toBe(true);
  await page.locator('.send-button').click();
  await expect(composer(page)).toHaveValue('反射角如何测量？');
  await settings(page);
  await page.getByRole('group', { name: '意图建议' }).getByText('关闭', { exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(action(page)).toHaveAttribute('data-signal', 'off');
  await expect(composer(page)).toHaveValue('反射角如何测量？');
  expect(intents.map(row => row.mode)).toEqual(['branches']);
});

test('本机模型可暂停、继续，关设置后完成下载，原对话与分支都使用新版本', async ({ page }) => {
  const { commands, local, intents } = await open(page, false);
  await manage(page);
  await expect(place(page)).toContainText('1.22 GB');
  expect(commands).toEqual([]);
  const start = place(page).locator('.local-intent-line').filter({hasText:'Q4_K_M'}).getByRole('button',{name:'下载并启用'});
  await start.click();
  await expect(place(page).getByRole('progressbar')).toBeVisible();
  await btn(page, '暂停').click();
  await btn(page, '继续下载').click();
  await expect(btn(page, '暂停')).toBeVisible();
  await page.keyboard.press('Escape');
  local.choices[0].installed = true;
  local.choices[0].partial = 0;
  local.stage = 'idle';
  local.revision = revision(3);
  delete local.target;
  await page.waitForResponse(res => res.url().endsWith('/settings/local-intent') && res.request().method() === 'GET');
  expect(intents).toEqual([]);
  await send(page, '怎样测量反射角？');
  await expect(composer(page)).toHaveAttribute('placeholder', '如果改变观察角度呢？');
  await answers(page).last().getByRole('button', { name: '从这里分支' }).click();
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  expect(intents.map(i => i.mode).sort()).toEqual(['branch', 'chat']);
  expect(new Set(intents.map(i => i.localRevision))).toEqual(new Set([revision(3)]));
  expect(commands).toEqual(['install', 'pause', 'install']);
});

test('内存释放与删除分开，窄窗保留输入，删除后不自动恢复在线预测', async ({ page }) => {
  const { commands, intents } = await open(page, true);
  await composer(page).fill('不发送的草稿');
  await manage(page);
  const section = place(page);
  await expect(section).toContainText('已载入内存');
  await expect(section).toContainText('上次推理 0.54 秒 · 推理进程内存峰值 2.01 GB');
  await expect(section).toContainText('首个词元 0.22 秒 · 后续生成 0.32 秒');
  await expect(section).toContainText('最近一次启动 0.84 秒');
  await expect(section).toContainText('已预读 512 Token');
  await page.setViewportSize({ width: 400, height: 760 });
  expect(await section.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await btn(page, '释放内存').click();
  await expect(section).toContainText('按需加载');
  await expect(section).not.toContainText('推理进程内存峰值');
  await btn(page, '删除 Q4_K_M').click();
  await btn(page, '取消').click();
  expect(commands).toEqual(['unload']);
  await btn(page, '删除 Q4_K_M').click();
  await btn(page, '确认删除').click();
  await expect(section).toContainText('等待模型');
  await page.getByRole('button', {name:'返回设置'}).click();
  await page.getByRole('button', {name:'任务分配', exact:true}).click();
  await expect(page.getByRole('combobox',{name:'意图识别'}).locator('option:checked')).toContainText('未就绪');
  await expect(page.getByRole('button', {name:'保存分配'})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(composer(page)).toHaveValue('不发送的草稿');
  await send(page, '意图没有模型也能提问');
  expect(commands).toEqual(['unload', 'remove']);
  expect(intents).toEqual([]);
});

test('偏好损坏时即使权重还在也不预测，保留显式修复入口', async ({ page }) => {
  const { local, intents, commands } = await open(page, true);
  local.invalid = true;
  local.problem = '本地意图偏好无法读取，已暂停预测。请重新选择意图模型。';
  local.stage = 'idle';
  delete local.usage;
  await manage(page);
  await expect(place(page).getByRole('alert')).toContainText('已暂停预测');
  await expect(btn(page, '启用')).toBeVisible();
  await page.keyboard.press('Escape');
  await send(page, '正常提问仍然可用');
  await answers(page).last().getByRole('button', { name: '从这里分支' }).click();
  await expect(page.locator('blockquote.intent-source')).toContainText('正常提问仍然可用');
  expect(intents).toEqual([]);
  expect(commands).toEqual([]);
});

test('波形能中止聊天预测，留在原对话，继续输入不触发新调用', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  const gate = barrier();
  const { intents, commands } = await open(page, true, () => gate.wait);
  await send(page, '光经过棱镜时会怎样？');
  await expect.poll(() => intents.length).toBe(1);
  const stop = page.getByRole('button', { name: '停止预测', exact: true });
  await expect(stop).toBeVisible();
  await page.locator('.composer-row').screenshot({ path: artifact('intent-wave.png') });
  await stop.click();
  gate.resume();
  await expect(action(page)).toHaveAttribute('data-signal', 'idle');
  await expect(companion(page)).toHaveAttribute('data-stage', 'idle');
  await expect(page.locator('.send-button')).toBeDisabled();
  await expect(composer(page)).toHaveValue('');
  await composer(page).fill('想先看看光的路径');
  await expect(page.locator('.send-button')).toHaveAccessibleName('发送');
  await page.locator('.composer-row').screenshot({ path: artifact('intent-send.png') });
  await expect(composer(page)).toHaveValue('想先看看光的路径');
  await expect(answers(page)).toHaveCount(1);
  expect(intents.map(row => row.mode)).toEqual(['chat']);
  expect(commands).toEqual([]);
});

test('预测出错可忽略并继续，合并请求可停止且不会自动重试', async ({ page }) => {
  const gate = barrier();
  const { intents, commands } = await open(page, true, mode => mode === 'branch' ? gate.wait : undefined);
  await page.route('**/nodes/*/intent', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await send(page, '光的传播方向会变化吗？');
  await expect(action(page)).toHaveAttribute('data-signal', 'failed');
  await expect(companion(page)).toHaveAttribute('data-stage', 'failed');
  await expect(page.locator('.send-button')).toHaveAccessibleName('发送');
  await page.locator('.composer-row').screenshot({ path: artifact('intent-warn.png') });
  await page.locator('.intent-dismiss').click();
  await expect(action(page)).toHaveAttribute('data-signal', 'idle');
  await expect(companion(page)).toHaveAttribute('data-stage', 'idle');
  await answers(page).last().getByRole('button', { name: '从这里分支' }).click();
  await expect(action(page)).toHaveAttribute('data-signal', 'working');
  await page.getByRole('button', { name: '停止预测', exact: true }).click();
  gate.resume();
  await expect(action(page)).toHaveAttribute('data-signal', 'idle');
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(0);
  await expect(composer(page)).toHaveValue('');
  expect(intents.map(r => r.mode)).toEqual(['branch']);
  await page.getByRole('button', { name: '取消分支' }).click();
  await answers(page).last().getByRole('button', { name: '从这里分支' }).click();
  await expect(action(page)).toHaveAttribute('data-signal', 'ready');
  await expect(companion(page)).toHaveAttribute('data-stage', 'ready');
  await page.locator('.composer-row').screenshot({ path: artifact('intent-fill.png') });
  await page.locator('.send-button').click();
  await expect(composer(page)).toHaveValue('怎么验证？');
  await expect(page.locator('.send-button')).toHaveAccessibleName('分支提问');
  await page.locator('.composer-row').screenshot({ path: artifact('intent-branch.png') });
  await settings(page);
  await options(page).click();
  await page.locator('.intent-settings').screenshot({ path: artifact('intent-controls.png') });
  await page.keyboard.press('Escape');
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  await expect(composer(page)).toHaveValue('怎么验证？');
  expect(intents.map(r => r.mode).sort()).toEqual(['branch', 'branch']);
  expect(commands).toEqual([]);
});

test('资源设置真正影响请求，窄窗能返回目录，关闭当前补全仍预生成方向',async({page})=>{
  const {intents}=await open(page,true);
  await page.setViewportSize({width:415,height:804});
  await settings(page);
  await expect(page.getByRole('button',{name:/当前模型 本机/})).toBeVisible();
  await options(page).click();
  await page.getByLabel('当前对话补全').selectOption('off');
  await page.getByLabel('分支首问补全').selectOption('off');
  await page.getByLabel('子节点方向预测').selectOption('auto');
  await page.getByLabel('最大上下文').selectOption('131072');
  await page.getByLabel('内存预算').selectOption('3');
  await expect(page.getByLabel('最大上下文')).toHaveValue('auto');
  await page.getByLabel('最大上下文').selectOption('32768');
  await page.getByLabel('空闲卸载').selectOption('60');
  const limit = page.getByLabel('虚节点数量');
  await expect(limit.locator('option')).toHaveText(['不限', '生成至多 2 个节点', '生成至多 4 个节点', '生成至多 8 个节点']);
  await limit.selectOption('8');
  await page.screenshot({path:artifact('budget.png'),animations:'disabled'});
  await page.getByRole('button',{name:'返回设置'}).click();
  await expect(page.getByRole('navigation',{name:'设置分类'})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'关闭区域栏'}).click();
  const submission = page.waitForRequest(r => r.method() === 'POST' && r.url().includes('/messages?stream='));
  await send(page,'光是否能全部反射？');
  expect((await submission).postDataJSON().nodeReview?.readAhead).toMatchObject({
    chat:false,first:false,directions:true,limit:8,
  });
  await expect.poll(()=>intents.length).toBe(1);
  expect(intents[0]).toMatchObject({mode:'branches',automatic:true,window:32768,memoryGb:3,idleSeconds:60,limit:8});
  await answers(page).last().getByRole('button',{name:'从这里分支'}).click();
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  expect(intents).toHaveLength(1);
});

test('从意图页定位到唯一的任务分配，切换 API 保留本机模型、其他任务和草稿，不触发问答',async({page})=>{
  const {intents,commands}=await open(page,true);
  const snapshot=await (await page.request.get('/api/v1/settings/model?includeVersion=true')).json();
  const profile={name:'原有设置',id:'base',provider:'fake',model:'演示',baseUrl:'',ready:true,verified:[],capabilities:['chat','structured']};
  const data={version:snapshot.version,defaultId:'base',tasks:{chat:'base',summary:'base'},locked:false,
    intentSource:undefined as 'api'|'local'|undefined,
    profiles:[profile,{...profile,id:'second',name:'只供补全',model:'sample',provider:'openai',baseUrl:'http://127.0.0.1:1/v1'}]};
  await page.route('**/settings/model-profiles', route=>route.fulfill({json:data}));
  const writes:unknown[]=[];
  await page.route('**/settings/model-tasks',route=>{
    const req=route.request().postDataJSON();
    writes.push(req);
    data.tasks=req.tasks;
    data.intentSource=req.intentSource;
    data.version++;
    return route.fulfill({json:data});
  });
  await composer(page).fill('保留手写');
  await settings(page);
  const current=page.getByRole('button',{name:/当前模型 .*前往任务分配/});
  await expect(current).toContainText('Qwen3.5-2B');
  await expect(page.getByRole('combobox',{name:'推理来源'})).toHaveCount(0);
  await current.click();
  const intent=page.getByRole('combobox',{name:'意图识别'});
  const nav=page.getByRole('navigation',{name:'设置分类'});
  await expect(intent).toBeFocused();
  await expect(intent).toHaveValue('@local');
  await intent.selectOption('second');
  await expect(page.locator('.task-warning')).toContainText('127.0.0.1:1');
  await expect(intent.locator('option[value=""]')).toHaveText('跟随对话 · 离线演示');
  await intent.selectOption('@local');
  await expect(page.getByRole('button',{name:'保存分配'})).toHaveCount(0);
  await intent.selectOption('second');
  await nav.getByRole('button',{name:'意图识别'}).click();
  await expect(current).toContainText('Qwen3.5-2B');
  await current.click();
  await expect(intent).toHaveValue('second');
  expect(writes).toEqual([]);
  const save=page.getByRole('button',{name:'保存分配'});
  await save.click();
  await expect(page.getByText('任务分配已保存')).toBeVisible();
  expect(writes).toEqual([{expectedVersion:snapshot.version,defaultId:'base',intentSource:'api',
    tasks:{chat:'base',summary:'base',intent:'second'}}]);
  for (const name of ['节点整理','练习分析']) {
    await expect(page.getByRole('combobox',{name}).locator('option:checked')).toContainText('Qwen3.5-2B');
  }
  await nav.getByRole('button',{name:'意图识别'}).click();
  await expect(current).toContainText('API · sample');
  await current.click();
  await intent.selectOption('@local');
  await save.click();
  await expect(page.getByText('任务分配已保存')).toBeVisible();
  expect(writes[1]).toEqual({expectedVersion:snapshot.version+1,defaultId:'base',intentSource:'local',
    tasks:{chat:'base',summary:'base'}});
  await page.getByRole('button',{name:/管理本机模型/}).click();
  await expect(btn(page,'释放内存')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(composer(page)).toHaveValue('保留手写');
  expect(intents).toEqual([]);
  expect(commands).toEqual([]);
});

test('普通旧缓存首次遇到练习会静默更新，下一次交卷废止迟到预测', async ({page}) => {
  await open(page,true);
  await legacyPractice(page);
});

test('第一次偏移只变灯，第二次确认后才分出两轮，并能原位撤销', async ({ page }) => {
  test.skip(!process.env.MINDNOVA_RECORD_DIR || !process.env.E2E_ENGINE_PORT, '需要隔离浏览器测试库');
  const { execFileSync } = await import('node:child_process');
  const seen = new Set<string>();
  await page.route(/\/nodes\/[^/]+\/drift\?message=/, async route => {
    const url = new URL(route.request().url());
    const answer = url.searchParams.get('message')!;
    if (!seen.has(answer) && seen.size < 3) {
      seen.add(answer);
      execFileSync('.venv/bin/python',['-B','-m','tests.drift_browser',url.pathname.split('/').at(-2)!,answer,String(seen.size)],
        {cwd:'../backend'});
    }
    await route.continue();
  });
  await open(page,true);
  await send(page,'如何理解神经网络？');
  await expect.poll(() => seen.size).toBe(1);
  await send(page,'自行车换挡为什么更省力？');
  await expect(page.locator('.drift-light')).toHaveAttribute('data-stage','1');
  await expect(companion(page)).toHaveAttribute('data-stage','first');
  await expect(page.locator('.drift-offer')).toHaveCount(0);
  await send(page,'我想看齿轮之间的传动关系');
  await expect(page.locator('.drift-light')).toHaveAttribute('data-stage','2');
  await expect(companion(page)).toHaveAttribute('data-stage','second');
  await expect(page.locator('.drift-candidate')).toContainText('机械传动');
  await expect(page.locator('.drift-offer')).toContainText('第 2、3 轮');
  await expect(answers(page)).toHaveCount(3);
  await composer(page).fill('留在原节点的草稿');
  await page.locator('.drift-offer').getByText('移至自由区').click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('机械传动');
  // 桌宠陪着这两轮一起进自由区，过一会儿自己回来。
  await expect(page.locator('.shelf-item .companion-visual')).toBeVisible();
  await expect(answers(page)).toHaveCount(2);
  await expect(answers(page).first()).toContainText('自行车换挡');
  await expect(composer(page)).toHaveValue('');
  await page.getByRole('button', { name:'回放', exact:true }).click();
  const replay = page.getByRole('dialog', { name:'演化回放' });
  await replay.getByRole('button', { name:'暂停' }).click();
  await replay.getByRole('list', { name:'全部步骤' }).getByRole('button').filter({hasText:'里聊了第 2 轮'}).click();
  await expect(replay.locator('.replay-answer')).toContainText('自行车换挡');
  await page.keyboard.press('Escape');
  await expect(replay).toHaveCount(0);
  await composer(page).fill('自由区内没发出去的提问');
  await page.locator('.drift-offer').getByText('撤销').click();
  await expect(page.locator('.breadcrumbs button.current')).toHaveText('本机控制');
  await expect(answers(page)).toHaveCount(3);
  await expect(answers(page).first()).toContainText('神经网络');
  await expect(composer(page)).toHaveValue('留在原节点的草稿');
  await expect(page.locator('.drift-offer')).toContainText('第 2、3 轮');
  await expect(page.locator('.drift-candidate')).toContainText('机械传动');
  await page.locator('.drift-offer').getByText('忽略').click();
  await expect(page.locator('.drift-offer')).toHaveCount(0);
  await page.locator('button.unsent-link:not(.task-launcher)').click();
  await expect(page.locator('.unsent-item')).toContainText('自由区内没发出去的提问');
});
