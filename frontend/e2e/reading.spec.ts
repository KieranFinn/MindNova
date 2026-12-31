import { expect, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { test } from './graphics';
import { answers, composer, createRegion, send } from './helpers';

const button=(p:Page|Locator,name:string)=>p.getByRole('button',{name,exact:true});
async function settings(page:Page) {
  await page.getByRole('button',{name:/^设置/}).first().click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'外观与提示'}).click();
}
test.use({reducedMotion:'reduce'});

test('全局字体只在本机载入，换主题和重开仍生效，移除不丢草稿',async({page})=>{
  await page.goto('/');
  await createRegion(page,'本地阅读');
  const sends:string[]=[];
  const draft='还没发出的内容';
  await composer(page).fill(draft);
  await settings(page);
  page.on('request',req=>{ if(req.postData()?.includes('ReadingSample')) sends.push(req.url()); });
  const file={name:'ReadingSample.woff2',mimeType:'font/woff2',buffer:await readFile('node_modules/katex/dist/fonts/KaTeX_Main-Regular.woff2')};
  const add=async()=>{
    const opening=page.waitForEvent('filechooser');
    await button(page,'添加字体').click();
    await (await opening).setFiles(file);
  };
  const chooser=page.getByRole('combobox',{name:'全局字体'});
  await add();
  await expect(chooser).toHaveValue(/^file-/);
  await expect(page.locator('body')).toHaveCSS('font-family',/MN-file/);
  const id=await chooser.inputValue();
  await add();
  await expect(chooser.locator('option[value="'+id+'"]')).toHaveCount(1);
  await expect(page.getByRole('status').filter({hasText:'该字体已添加'})).toBeVisible();
  await page.locator('input[name=theme]').last().check({force:true});
  await expect(chooser).toHaveValue(id);
  await page.getByLabel('选择本机字体文件').setInputFiles({...file,buffer:Buffer.from('corrupt font')});
  await expect(page.getByText('无法使用这个字体文件',{exact:false})).toBeVisible();
  await expect(chooser).toHaveValue(id);
  await button(page,'关闭设置').click();
  await expect(composer(page)).toHaveCSS('font-family',/MN-file/);
  await page.reload();
  await expect(composer(page)).toHaveValue(draft);
  await expect(composer(page)).toHaveCSS('font-family',/MN-file/);
  await settings(page);
  await button(page,'恢复默认').click();
  await expect(chooser).toHaveValue('');
  await chooser.selectOption(id);
  await button(page,'移除字体').click();
  await button(page,'确认移除').click();
  await expect(chooser.locator('option[value="'+id+'"]')).toHaveCount(0);
  await expect(chooser).toHaveValue('');
  await expect(page.locator('body')).not.toHaveCSS('font-family',/MN-file/);
  expect(sends).toEqual([]);
});

async function percentage(page:Page,zone:string,value:number){
  await page.getByRole('combobox',{name:zone+'字号比例'}).selectOption(String(value));
  await expect(page.getByRole('slider',{name:zone+'字号'})).toHaveAttribute('aria-valuetext',value+'%');
}
function pixels(target:Locator){
  return target.evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
}

test.describe('分区字号',()=>{
  test.use({example:'practice',viewport:{width:1230,height:820}});
  test('四区独立，嵌入练习、重开与恢复默认',async({page})=>{
    await page.addInitScript(()=>localStorage.setItem('mindnova.intent.mode','off'));
    await page.goto('/');
    await createRegion(page,'计算结果与步骤检查');
    await send(page,'怎样求再增加两个后的数量？');
    await button(answers(page).last(),'生题').click();
    const question=page.locator('.practice-question').first();
    await expect(question).toContainText('开始有 0 个');
    const targets=[
      page.locator('.left-sidebar .region-name').first(),
      answers(page).last().locator('.markdown').first(),
      page.locator('.right-sidebar .tool-tabs button').first(),
      question,
      page.locator('.right-sidebar .graph-node strong').first(),
      composer(page),
    ];
    const read=()=>Promise.all(targets.map(pixels));
    const base=await read();
    await composer(page).fill('待编辑的解题思路');
    await settings(page);
    await expect(button(page,'重置字号')).toBeDisabled();
    await percentage(page,'左栏',120);
    await page.getByRole('slider',{name:'左栏字号'}).press('ArrowRight');
    await expect(page.getByRole('combobox',{name:'左栏字号比例'})).toHaveValue('125');
    await percentage(page,'中间对话',90);
    await percentage(page,'右栏',110);
    await percentage(page,'图解和题目',150);
    await button(page,'关闭设置').click();
    await expect(composer(page)).toHaveValue('待编辑的解题思路');
    const changed=await read();
    [1.25,.9,1.1,1.5,1.1,.9].forEach((ratio,i)=>expect(changed[i],'第 '+i+' 项').toBeCloseTo(base[i]*ratio,1));
    const card=page.locator('.practice-card').first();
    await button(card,'移至右侧').click();
    await expect(button(card,'移回对话')).toBeVisible();
    expect(await pixels(question)).toBeCloseTo(changed[3],1);
    await button(card,'移回对话').click();
    await page.reload();
    await expect(question).toContainText('开始有 0 个');
    expect(await read()).toEqual(changed);
    await settings(page);
    for(const zone of ['左栏','中间对话','右栏']) await percentage(page,zone,150);
    await button(page,'关闭设置').click();
    const capsule=page.locator('.capsule-input input').first();
    expect(await capsule.evaluate(el=>{
      const c=document.createElement('canvas').getContext('2d')!;
      const css=getComputedStyle(el,'::placeholder');
      c.font=css.fontSize+' '+css.fontFamily;
      return c.measureText(el.getAttribute('placeholder')!).width-el.clientWidth;
    })).toBeLessThanOrEqual(1);
    for (const area of ['.left-sidebar','.right-sidebar','.practice-card','.conversation-panel']){
      const box=page.locator(area).first();
      expect(await box.evaluate(el=>el.scrollWidth-el.clientWidth),area).toBeLessThanOrEqual(1);
    }
    await settings(page);
    await button(page,'重置字号').click();
    await button(page,'关闭设置').click();
    expect(await read()).toEqual(base);
    expect(await page.evaluate(()=>localStorage.getItem('mindnova.textSizes.v1'))).toBeNull();
  });
});
