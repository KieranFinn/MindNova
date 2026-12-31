import { expect, type Page } from '@playwright/test';
import { test } from './graphics';
import { answers, branchLast, composer, createRegion, currentTitle, nodeActions, selectRegion, send } from './helpers';

test.use({ viewport:{width:1440,height:780}, reducedMotion:'reduce' });
const button = (page:Page,name:string) => page.getByRole('button',{name,exact:true});
const search = (page:Page) => page.getByRole('combobox',{name:'查找正文'});
const tree = (page:Page) => page.getByRole('list',{name:'思维脉络'});

test('首屏只问一次，选字不发送，写入期间能继续起草并按第一句命名',async({page})=>{
  const order:string[]=[];
  let resume!:()=>void;
  const held=new Promise<void>(ok=>{resume=ok;});
  await page.route('**/api/v1/regions',async route=>{
    if (route.request().method()==='POST') {
      order.push('create');
      await held;
    }
    await route.fallback();
  });
  page.on('request',req=>{
    if (req.method()==='POST' && req.url().includes('/messages?stream=')) order.push('send');
  });
  await page.goto('/');
  const first=page.getByRole('textbox',{name:'想弄明白什么？'});
  await expect(first).toBeFocused();
  await expect(page.getByLabel('区域名称')).toHaveCount(0);
  await first.fill('为什么树叶会变色？');
  await first.dispatchEvent('keydown',{key:'Enter',isComposing:true});
  await first.press('Shift+Enter');
  await expect(first).toHaveValue('为什么树叶会变色？\n');
  await first.pressSequentially('用两句话解释。');
  await first.press('Enter');
  try {
    await expect(currentTitle(page)).toHaveText('为什么树叶会变色');
    await expect(composer(page)).toBeFocused();
    await composer(page).fill('下一问先写着');
    await composer(page).press('Enter');
    await expect(composer(page)).toHaveValue('下一问先写着');
    expect(order).toEqual(['create']);
  } finally {resume();}
  await expect(answers(page)).toHaveCount(1);
  await expect(page.locator('.message.user')).toContainText('用两句话解释');
  expect(order).toEqual(['create','send']);
  await page.reload();
  await expect(composer(page)).toHaveValue('下一问先写着');
  await expect(answers(page)).toHaveCount(1);
});

test('当前查找和全局查找分开，搜索定位原文不发送、不会挤掉别处草稿',async({page})=>{
  await page.goto('/');
  await createRegion(page,'光与影');
  await send(page,'傍晚逆光为什么更柔和？');
  await createRegion(page,'水与云');
  await send(page,'下雨的原因');
  await composer(page).fill('不要发送这句话');
  const calls:string[]=[];
  page.on('request',req=>{if(req.url().includes('/messages?stream=')) calls.push(req.url());});
  await page.keyboard.press('Meta+f');
  await expect(search(page)).toBeFocused();
  await expect(button(page,'当前对话')).toHaveAttribute('aria-pressed','true');
  await search(page).fill('逆光');
  await expect(page.getByText('没有找到这段话。')).toBeVisible();
  await page.keyboard.press('Meta+k');
  await expect(button(page,'全部对话')).toHaveAttribute('aria-pressed','true');
  await expect(search(page)).toHaveValue('逆光');
  const hit=page.getByRole('option').filter({hasText:'光与影 · 你'});
  await expect(hit.locator('mark')).toHaveText('逆光');
  await search(page).press('ArrowDown');
  if (await hit.getAttribute('aria-selected')!=='true') await search(page).press('ArrowUp');
  await expect(hit).toHaveAttribute('aria-selected','true');
  await search(page).press('Enter');
  await expect(currentTitle(page)).toHaveText('光与影');
  await expect(page.locator('.message.user.highlighted')).toContainText('傍晚逆光');
  await selectRegion(page,'水与云');
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('shell',{detail:'search'})));
  await expect(search(page)).toBeFocused();
  await page.keyboard.press('Meta+l');
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue('不要发送这句话');
  expect(calls).toEqual([]);
});

test('思维脉络用方向键和菜单操作，默认取消删除，可以从最近回答分支',async({page})=>{
  await page.goto('/');
  await createRegion(page,'气象');
  await send(page,'什么是气压？');
  await branchLast(page,'气压梯度');
  await send(page,'梯度如何改变风速？');
  const lastReply = (await answers(page).last().locator('.markdown p').first().innerText()).trim();
  expect(lastReply).toBeTruthy();
  const list=tree(page);
  await expect(list.locator('button[tabindex="0"]')).toHaveCount(1);
  const child=list.getByRole('button',{name:'气压梯度',exact:true});
  await child.focus();
  await child.press('ArrowUp');
  await expect(list.getByRole('button',{name:'气象',exact:true})).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(child).toBeFocused();
  await child.press('Shift+F10');
  const menu=page.getByRole('group',{name:'整理思路'});
  await expect(menu.getByRole('button').last()).toHaveText('删除');
  await page.keyboard.press('Escape');
  await expect(child).toBeFocused();
  await nodeActions(page,'气压梯度');
  await button(page,'重命名节点 气压梯度').click();
  const rename=page.getByRole('textbox',{name:'重命名节点'});
  await expect(rename).toBeFocused();
  await rename.fill('风的形成');
  await rename.press('Enter');
  await expect(currentTitle(page)).toHaveText('风的形成');
  await nodeActions(page,'风的形成');
  await button(page,'删除节点 风的形成').click();
  const dialog=page.getByRole('alertdialog');
  await expect(dialog.locator('.delete-impact')).not.toBeEmpty();
  await expect(dialog.getByRole('button',{name:'取消'})).toBeFocused();
  await page.keyboard.press('Enter');
  await nodeActions(page,'风的形成');
  await button(page,'从最近回答分支').click();
  await expect(page.locator('.intent-source')).toContainText(lastReply);
  await expect(composer(page)).toBeFocused();
  await expect(list.locator('.tree-row')).toHaveCount(2);
  await composer(page).fill('地形会改变风速吗？');
  await expect(page.getByLabel('分支标题')).toHaveValue('地形会改变风速吗');
});

test('独立收栏跨重开，1100 像素附近不跳动，小窗抽屉不改变桌面偏好',async({page})=>{
  await page.goto('/');
  await createRegion(page,'窗口布局');
  await createRegion(page,'窗口布局二');
  await expect(page.locator('.region-row')).toHaveCount(1);
  const actions = button(page,'区域操作 窗口布局二');
  await actions.press('Enter');
  await expect(button(page,'重命名区域 窗口布局二')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  expect(await tree(page).evaluate(el=>el.clientHeight/innerHeight)).toBeGreaterThanOrEqual(.4);
  const resize=async(width:number)=>{
    await page.setViewportSize({width,height:780});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1);
    // 等待分栏的 ResizeObserver 与下一帧布局都已应用。
    return page.locator('.conversation-panel').evaluate(el=>new Promise<number>(resolve=>
      requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(el.clientWidth)))));
  };
  expect(Math.abs(await resize(1100)-await resize(1099))).toBeLessThan(4);
  await button(page,'收起区域栏').click();
  await expect(page.locator('.left-sidebar')).toBeHidden();
  await expect(page.locator('.right-sidebar')).toBeVisible();
  await button(page,'收起探索工具').click();
  await page.reload();
  await expect(button(page,'打开探索工具')).toBeVisible();
  await expect(button(page,'打开区域栏')).toBeVisible();
  await resize(390);
  await button(page,'打开区域栏').click();
  await expect(page.locator('.left-sidebar')).toBeInViewport();
  await expect(page.locator('.regions-button')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('.regions-button')).toHaveAttribute('aria-expanded', 'false');
  await resize(1440);
  await expect(page.locator('.left-sidebar')).toBeHidden();
  await button(page,'打开探索工具').click();
  await button(page,'打开区域栏').click();
  await expect(tree(page)).toBeVisible();
  await expect(page.locator('.right-sidebar')).toBeVisible();
});

test('默认随系统变化，手选外观立即覆盖并可恢复跟随',async({page})=>{
  await page.emulateMedia({colorScheme:'dark'});
  await page.goto('/');
  const html=page.locator('html');
  await expect(html).toHaveAttribute('data-theme','workshop');
  await page.emulateMedia({colorScheme:'light'});
  await expect(html).toHaveAttribute('data-theme','light');
  await page.getByRole('button',{name:/^设置/}).click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'外观与提示'}).click();
  await page.getByText('档案',{exact:true}).click();
  await expect(html).toHaveAttribute('data-theme','archive');
  await page.emulateMedia({colorScheme:'dark'});
  await expect(html).toHaveAttribute('data-theme','archive');
  await page.getByText('跟随系统',{exact:true}).click();
  await expect(html).toHaveAttribute('data-theme','workshop');
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme','workshop');
});

test('跨区查找可以撤回，迟到的读取和已删除的结果都不能抢走当前位置',async({page})=>{
  await page.goto('/');
  await createRegion(page,'另一边');
  await send(page,'需要定位的那一束光');
  await createRegion(page,'原位置');
  await composer(page).fill('留在这里');
  const locate=async()=>{
    await button(page,'搜索全部对话').click();
    await search(page).fill('一束光');
    const hit=page.getByRole('option').filter({hasText:'另一边 · 你'});
    await expect(hit).toBeVisible();
    return hit;
  };
  const original=await locate();
  let resume!:()=>void;
  const held=new Promise<void>(ok=>{resume=ok;});
  let reading=false,ended=false;
  await page.route(/\/nodes\/[^/]+\/messages\?regionId=/,async route=>{
    reading=true;
    await held;
    await route.fallback();
    ended=true;
  },{times:1});
  try {
    await original.click();
    await expect.poll(()=>reading).toBe(true);
    await page.keyboard.press('Escape');
    await expect(search(page)).toHaveCount(0);
  } finally {resume();}
  await expect.poll(()=>ended).toBe(true);
  await expect(currentTitle(page)).toHaveText('原位置');
  const stale=await locate();
  await page.evaluate(async()=>{
    const {regions}=await (await fetch('/api/v1/regions')).json();
    const old=regions.find((r:{name:string})=>r.name==='另一边');
    if (!(await fetch('/api/v1/regions/'+old.id,{method:'DELETE'})).ok) throw Error('测试区域未删除');
  });
  await stale.click();
  await expect(page.getByRole('dialog')).toContainText('这条结果已移动');
  await button(page,'重新查找').click();
  await expect(page.getByText('没有找到这段话。')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(currentTitle(page)).toHaveText('原位置');
  await expect(composer(page)).toHaveValue('留在这里');
});
