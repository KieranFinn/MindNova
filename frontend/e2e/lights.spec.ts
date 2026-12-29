import { expect, test, type Page } from '@playwright/test';
import { answers, artifact, send } from './helpers';
import { open, settings } from './embeddedIntent';

test.use({ viewport:{width:1280,height:820}, reducedMotion:'no-preference' });

// 只计实际挂到窗口边缘的提示，设置预览不计入。
async function observe(page:Page) {
  await page.addInitScript(() => {
    document.addEventListener('animationstart', event => {
      const target = event.target as HTMLElement;
      if (target.matches('.app-shell > .suggestion-light > em')) {
        document.body.dataset.flashes = (document.body.dataset.flashes || '') + target.parentElement!.dataset.edge;
      }
    });
  });
}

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
  await stage.selectOption('left');
  await expect(color).toHaveValue('gold');
  await expect(duration).toHaveValue('1000');
  await stage.selectOption('answering');
  await expect(page.getByRole('switch',{name:'启用此光效'})).not.toBeChecked();
  await stage.selectOption('first');
  await color.selectOption('mint');
  await stage.selectOption('second');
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

test('右侧收起时新方向提醒一次，展开查看复用已生成的建议',async ({page})=>{
  await observe(page);
  await page.addInitScript(()=>localStorage.setItem('mindnova.intent.policy.v1',JSON.stringify({map:'auto'})));
  const {intents} = await open(page,true);
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await send(page,'反射角如何计算？');
  await expect(page.locator('body')).toHaveAttribute('data-flashes','right');
  const received = intents.length;
  expect(intents.filter(i=>i.withDirections)).toHaveLength(1);
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  await page.getByRole('button',{name:'查看分支建议'}).click();
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await expect(page.locator('.app-shell > .suggestion-light')).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-flashes','right');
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
    await expect(right).toBeHidden();
    await expect(page.locator('body')).not.toHaveAttribute('data-flashes',/.+/);
  } finally { gate.resolve(); }
  await expect(page.locator('body')).toHaveAttribute('data-flashes','right');
  await expect(right).toBeHidden();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-fold-right','true');
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  await expect(right.locator('.intent-map [data-predicted]')).toBeVisible();
  await expect(page.locator('.app-shell > .suggestion-light')).toHaveCount(0);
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
});

test('左侧收起时到达的灵感提示不会冒充用户已读',async ({page})=>{
  await observe(page);
  let shown = 0;
  await page.route('**/nodes/*/inspiration**',async route=>{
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
  await answers(page).last().getByRole('button',{name:'从这里分支'}).click();
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  await expect(page.locator('.right-sidebar')).toBeHidden();
  await expect(page.locator('body')).not.toHaveAttribute('data-flashes',/.+/);
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  await expect(page.locator('.intent-map [data-predicted]')).toBeVisible();
});
