import { expect, test, type Page } from '@playwright/test';
import { answers, artifact, composer, send } from './helpers';
import { awake, open, options, pet as companion, revision, settings } from './embeddedIntent';

test.use({ viewport:{width:1280,height:820}, reducedMotion:'no-preference' });
test.beforeEach(({ page }) => awake(page));

// 在窗口光带点亮时记录同帧的桌宠状态，不依赖测试进程能在短暂的动画结束前读到它。
async function observe(page:Page) {
  await page.addInitScript(() => {
    document.addEventListener('animationstart', event => {
      const target = event.target as HTMLElement;
      if (target.matches('.app-shell > .suggestion-light > em')) {
        const side = target.parentElement!.dataset.edge!;
        document.body.dataset.flashes = (document.body.dataset.flashes || '') + side;
        const pet = document.querySelector<HTMLElement>('.companion-visual');
        if (pet?.dataset.stage === side && pet.dataset.lights?.split(' ').includes(side)) {
          document.body.dataset.petFlashes = (document.body.dataset.petFlashes || '') + side;
        }
      }
    });
  });
}

test('呼吸灯只反映当前请求，按下时预测迟到和双击补全都不能误发', async ({ page }) => {
  await page.setViewportSize({width:1440,height:960});
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  const gate = Promise.withResolvers<void>();
  const { intents } = await open(page, true, mode => mode === 'chat' ? gate.promise : undefined);
  const action = page.locator('.composer-action');
  const key = page.locator('.send-button');
  const input = composer(page);
  await expect(key).toHaveAccessibleName('发送');
  await expect(key).toHaveText('');
  await expect(key).toBeDisabled();
  await expect(action).toHaveAttribute('data-signal', 'idle');
  await expect(companion(page)).toHaveAttribute('data-stage', 'idle');
  const submission = page.waitForRequest(r => r.method() === 'POST' && r.url().includes('/messages?stream='));
  await send(page, '用什么判断方向？');
  expect((await submission).postDataJSON().nodeReview).toMatchObject({
    source:'local', localRevision:revision(1), memoryGb:4, joinPrediction:true,
    readAhead:{chat:true,first:false,directions:false,limit:4},
  });
  await expect(action).toHaveAttribute('data-signal', 'working');
  await expect(companion(page)).toHaveAttribute('data-stage', 'working');
  await expect(key).toHaveAccessibleName('停止预测');
  const animation = () => page.locator('.intent-light').evaluate(el => getComputedStyle(el, '::after').animationName);
  expect(await animation()).toBe('intent-breath');
  await page.locator('.composer-row').screenshot({ path: artifact('intent-wave.png') });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(animation).toBe('none');
  const box = (await key.boundingBox())!;
  expect(box.width).toBe(box.height);
  expect(box.width).toBeGreaterThanOrEqual(44);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  gate.resolve();
  await expect(key).toHaveAccessibleName('补全');
  await page.mouse.up();
  await expect(input).toHaveValue('');
  await expect(action).toHaveAttribute('data-signal', 'ready');
  await expect(companion(page)).toHaveAttribute('data-stage', 'ready');
  await page.locator('.composer-row').screenshot({ path: artifact('intent-fill.png') });
  await key.dblclick();
  await expect(input).toHaveValue('如果改变观察角度呢？');
  await expect(action).toHaveAttribute('data-signal', 'idle');
  await expect(companion(page)).toHaveAttribute('data-stage', 'idle');
  await expect(key).toHaveAccessibleName('发送');
  await page.locator('.composer-row').screenshot({ path: artifact('intent-send.png') });
  await expect(answers(page)).toHaveCount(1);
  expect(intents.map(row => row.mode)).toEqual(['chat']);
});

test('光效逐项预览、独立保存与恢复，预览不预测',async ({page})=>{
  const {intents} = await open(page,true);
  const before = intents.length;
  const edit = async () => {
    await settings(page);
    await page.getByText('自定义光效',{exact:true}).click();
  };
  await edit();
  const stage = page.getByLabel('提示场景');
  const color = page.getByLabel('光效颜色');
  const duration = page.getByRole('slider',{name:'持续时间'});
  await expect(color).toHaveValue('gold');
  await expect(duration).toHaveValue('1000');
  await expect(page.getByRole('slider',{name:'光带长度'})).toHaveValue('60');
  await stage.selectOption('right');
  await color.selectOption('violet');
  await duration.press('ArrowRight');
  await page.getByRole('button',{name:'预览光效'}).click();
  await expect(page.locator('.lamp-preview [data-edge=right] em')).toHaveCSS('animation-duration','1.1s');
  await expect(companion(page)).toHaveAttribute('data-stage','idle');
  await stage.selectOption('left');
  await expect(color).toHaveValue('gold');
  await expect(duration).toHaveValue('1000');
  await stage.selectOption('failed');
  const sample = page.locator('.lamp-preview [data-signal=failed]');
  await expect(sample.locator('.send-button[data-disabled] svg')).toBeVisible();
  await expect(sample.locator('.intent-light')).toBeVisible();
  await expect(sample).not.toContainText('!');
  await stage.selectOption('answering');
  await expect(page.getByRole('switch',{name:'启用此光效'})).not.toBeChecked();
  await stage.selectOption('first');
  await color.selectOption('mint');
  await stage.selectOption('second');
  await expect(companion(page)).toHaveAttribute('data-stage','idle');
  await expect(color).toHaveValue('violet');
  await page.keyboard.press('Escape');
  await page.reload();
  await edit();
  await stage.selectOption('right');
  await expect(color).toHaveValue('violet');
  await expect(duration).toHaveValue('1100');
  await page.getByRole('button',{name:'恢复本项默认'}).click();
  await expect(color).toHaveValue('gold');
  await stage.selectOption('first');
  await expect(color).toHaveValue('mint');
  expect(intents).toHaveLength(before);
});

test('生成灯默认关闭，关闭发送键呼吸灯后桌宠仍跟随侧栏', async ({page})=>{
  await observe(page);
  const {intents} = await open(page,true);
  const gate = Promise.withResolvers<void>();
  await page.route('**/messages?stream=v2',async route=>{
    await gate.promise;
    await route.continue();
  },{times:1});
  await composer(page).fill('镜面的反射角如何测量？');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  try {
    await expect(page.getByRole('button',{name:'停止',exact:true})).toBeVisible();
    await expect(companion(page)).toHaveAttribute('data-stage','off');
  } finally { gate.resolve(); }
  await expect(companion(page)).toHaveAttribute('data-stage','ready');
  await settings(page);
  await options(page).click();
  await page.getByRole('switch',{name:'发送键呼吸灯',exact:true}).click();
  await page.keyboard.press('Escape');
  await expect(companion(page)).toHaveAttribute('data-stage','off');
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await answers(page).last().getByRole('button',{name:'从这里分支'}).click();
  await expect(page.locator('body')).toHaveAttribute('data-pet-flashes','right');
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  await expect(companion(page)).toHaveAttribute('data-stage','off');
  expect(intents.map(row=>row.mode)).toEqual(['chat','branch']);
});

test('右侧收起时新方向提醒一次，展开查看复用已生成的建议',async ({page})=>{
  await observe(page);
  await page.addInitScript(()=>localStorage.setItem('mindnova.intent.policy.v1',JSON.stringify({map:'auto'})));
  const {intents} = await open(page,true);
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await send(page,'反射角如何计算？');
  await expect(page.locator('body')).toHaveAttribute('data-flashes','right');
  await expect(page.locator('body')).toHaveAttribute('data-pet-flashes','right');
  const received = intents.length;
  expect(intents.filter(i=>i.withDirections)).toHaveLength(1);
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  await expect(companion(page)).toHaveAttribute('data-stage','ready');
  await page.getByRole('button',{name:'查看分支建议'}).click();
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await expect(page.locator('.app-shell > .suggestion-light')).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-flashes','right');
  await expect(page.locator('body')).toHaveAttribute('data-pet-flashes','right');
  expect(intents).toHaveLength(received);
});

test('点从这里分支时保持折叠，等新建议到达才亮一次，手动打开即可查看',async ({page})=>{
  await observe(page);
  const gate = Promise.withResolvers<void>();
  const {intents} = await open(page,true,mode=>mode==='branch' ? gate.promise : undefined);
  await send(page,'反射光的方向？');
  const right = page.locator('#right-sidebar');
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  const branch = answers(page).last().getByRole('button',{name:'从这里分支'});
  try {
    await branch.click();
    await expect.poll(()=>intents.some(i=>i.mode==='branch')).toBe(true);
    await expect(companion(page)).toHaveAttribute('data-stage','working');
    await expect(right).toBeHidden();
    await expect(page.locator('body')).not.toHaveAttribute('data-flashes',/.+/);
  } finally { gate.resolve(); }
  await expect(page.locator('body')).toHaveAttribute('data-flashes','right');
  await expect(page.locator('body')).toHaveAttribute('data-pet-flashes','right');
  await expect(right).toBeHidden();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-fold-right','true');
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  await expect(right.locator('.intent-map [data-predicted]')).toBeVisible();
  await expect(page.locator('.app-shell > .suggestion-light')).toHaveCount(0);
  await expect(companion(page)).toHaveAttribute('data-stage','ready');
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await branch.click();
  await branch.click();
  await expect(right.locator('.intent-map [data-predicted]')).toHaveCount(1);
  await expect(right).toBeHidden();
  expect(intents.filter(i=>i.mode==='branch')).toHaveLength(1);
  await expect(page.locator('body')).toHaveAttribute('data-flashes','right');
});

test('右侧展开时直接显示，不因随后收起重播',async ({page})=>{
  await observe(page);
  await open(page,true);
  await send(page,'反射角如何计算？');
  await answers(page).last().getByRole('button',{name:'从这里分支'}).click();
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await expect(page.locator('.app-shell > .suggestion-light')).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveAttribute('data-flashes',/.+/);
  await expect(companion(page)).toHaveAttribute('data-lights','ready');
});

test('左侧收起时到达的灵感提示不会冒充用户已读',async ({page})=>{
  await observe(page);
  await page.addInitScript(()=>{
    const observer=new MutationObserver(()=>{
      if(!document.querySelector('#left-sidebar .idea-chip .idea-open'))return;
      observer.disconnect();
      document.body.dataset.firstIdeaLight=String(!!document.querySelector('.app-shell > .suggestion-light[data-edge=left]'));
    });
    observer.observe(document,{childList:true,subtree:true});
  });
  let shown = 0;
  await page.route('**/nodes/*/inspiration**',async route=>{
    if (route.request().url().endsWith('/suggest')) {
      const {answer,token}=route.request().postDataJSON();
      return route.fulfill({json:{answer,token,title:'方向变化',question:'如何验证？'}});
    }
    if (route.request().method() === 'POST') {
      shown++;
      return route.fulfill({json:{ok:true}});
    }
    return route.fulfill({json:{enabled:true,through:4,candidate:{
      token:'a'.repeat(32),kind:'contrast',title:'方向变化',prompt:'如何验证？',why:'',check:'',
      expiresAt:new Date(Date.now()+60000).toISOString(),evidence:[{seq:1,label:'光'},{seq:2,label:'角'}],
    }}});
  });
  await open(page,true);
  await page.bringToFront();
  await page.getByRole('button',{name:'收起左侧栏',exact:true}).click();
  await send(page,'光的反射？');
  await expect(page.locator('body')).toHaveAttribute('data-flashes','left',{timeout:7500});
  await expect(page.locator('body')).toHaveAttribute('data-pet-flashes','left');
  await expect(page.locator('body')).toHaveAttribute('data-first-idea-light','true');
  expect(shown).toBe(0);
  await page.getByRole('button',{name:'展开左侧栏',exact:true}).click();
  await expect(page.getByText('方向变化',{exact:true})).toBeVisible();
});

test('实际发送键使用自选颜色与亮度，关闭右侧光带不阻止分支建议',async ({page})=>{
  await observe(page);
  await open(page,true);
  await settings(page);
  await page.getByText('自定义光效',{exact:true}).click();
  const stage = page.getByLabel('提示场景');
  await stage.selectOption('ready');
  await page.getByLabel('自选颜色').fill('#8844cc');
  await page.getByRole('slider',{name:'亮度'}).press('ArrowLeft');
  await page.getByLabel('动效',{exact:true}).selectOption('breath');
  await page.getByRole('slider',{name:'呼吸周期'}).press('ArrowRight');
  await page.locator('.light-editor').screenshot({path:artifact('light-editor.png')});
  await stage.selectOption('right');
  await page.getByRole('switch',{name:'启用此光效'}).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await send(page,'反射角如何计算？');
  const ring = page.locator('.composer-row [data-signal=ready] .intent-light');
  await expect(ring).toHaveCSS('color','rgb(136, 68, 204)');
  await expect(ring).toHaveCSS('opacity','0.95');
  await expect(ring).toHaveAttribute('data-motion','breath');
  expect(await ring.evaluate(el=>getComputedStyle(el,'::after').animationDuration)).toBe('0.7s');
  await expect(companion(page)).toHaveAttribute('data-stage','ready');
  await expect(companion(page)).toHaveCSS('--lamp','#8844cc');
  await expect(companion(page)).toHaveCSS('--lamp-strength','0.95');
  await expect(companion(page)).toHaveCSS('--lamp-time','700ms');
  await answers(page).last().getByRole('button',{name:'从这里分支'}).click();
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  await expect(page.locator('.right-sidebar')).toBeHidden();
  await expect(page.locator('body')).not.toHaveAttribute('data-flashes',/.+/);
  // 光带关了，桌宠照样先去新方向那里等着。
  await expect(companion(page)).toHaveCount(0);
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  await expect(page.locator('.intent-map [data-predicted]')).toBeVisible();
  await expect(page.locator('.intent-map .companion-visual')).toHaveAttribute('data-lights','ready');
});
