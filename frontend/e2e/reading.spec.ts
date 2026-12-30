import { expect, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { draw, more, test, olderStory } from './graphics';
import { answers, artifact, composer, createRegion, send } from './helpers';

const button=(p:Page|Locator,name:string)=>p.getByRole('button',{name,exact:true});
const panel=(p:Page)=>p.locator('figure[data-figure-id]').first();
const current=(el:Locator)=>el.locator('.lesson-jump[aria-current=step]');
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

test.describe('图文同步',()=>{
  for (const kind of ['network','solar']) test.describe(kind,()=>{
    test.use({example:kind});
    test('完整讲解逐段定位、暂停、全屏与交互导出同一进度 · '+kind,async({page,context})=>{
      const errors:string[]=[];
      page.on('pageerror',e=>errors.push(e.message));
      // 比较同一标注。切换步骤和动画过渡期间，最后画出的文字可能属于另一阶段。
      await page.addInitScript((sample:string)=>{
        const drawText=CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText=function(...args: Parameters<typeof drawText>){
          if (args[0]===sample && this.canvas.matches('canvas[role=img]')) this.canvas.dataset.drawnFont=this.font;
          return drawText.apply(this,args);
        };
      },kind==='network'?'本例结论':'标记点');
      await page.goto('/');
      await createRegion(page,'讲解与定位');
      await draw(page,'怎样比较两次位置的变化？');
      await olderStory(page,kind==='network');
      const chart=panel(page);
      const controls=chart.locator('.figure-body').first();
      const canvas=controls.locator('canvas[role=img]');
      const source=await canvas.elementHandle();
      const requests:string[]=[];
      page.on('request',r=>{if(r.method()==='POST' && /illustrations|lesson|messages/.test(r.url()))requests.push(r.url());});
      await button(chart,'完整讲解').click();
      const list=chart.getByRole('region',{name:'完整讲解'});
      await expect(list.locator('.lesson-section')).toHaveCount(3);
      await expect(list).toContainText('固定零点');
      await expect(list).toContainText('两次相加');
      await expect(current(chart)).toHaveText(/^01/);
      if (kind==='network') {
        const inactive=list.locator('.walk-alt[data-compare]').first();
        await expect(inactive).toHaveAttribute('aria-pressed','false');
        await expect(inactive.locator('.walk-locate')).toHaveText('定位');
      }
      await more(chart);
      const speed=chart.getByLabel('播放倍速');
      await speed.selectOption('4');
      await button(chart,'播放').click();
      await expect(current(chart)).toHaveText(/^02/);
      await list.locator('.lesson-section').last().locator('.lesson-text').click();
      await expect(controls).toHaveAttribute('data-playing','false');
      await expect(chart.getByLabel('演示进度')).toHaveValue('2000');
      await expect(current(chart)).toHaveText(/^03/);
      await expect(chart.getByLabel('跳到讲解步骤')).toHaveValue('2');
      await expect(speed).toHaveValue('4');
      const text=list.locator('.lesson-text').first();
      const normal=await pixels(text);
      const labelSize=async()=>Number((await canvas.getAttribute('data-drawn-font'))?.match(/([\d.]+)px/)?.[1]);
      await expect.poll(labelSize).toBeGreaterThan(0);
      const label=await labelSize();
      await settings(page);
      await percentage(page,'右栏',85);
      await percentage(page,'中间对话',110);
      await percentage(page,'图解和题目',150);
      await button(page,'关闭设置').click();
      await expect.poll(labelSize).toBeCloseTo(label*1.5,1);
      expect(await pixels(text)).toBeCloseTo(normal*1.5,1);
      await expect(current(chart)).toHaveText(/^03/);
      await button(chart,'上一步').click();
      await expect(current(chart)).toHaveText(/^02/);
      if(kind==='network'){
        await list.locator('.walk-alt[data-compare]').first().click();
        await expect(list.locator('.walk-alt[data-compare]').first()).toHaveAttribute('aria-pressed','true');
      }
      await button(chart,'看全图').click();
      await list.locator('.lesson-jump').first().press('Enter');
      await expect(controls).toHaveAttribute('data-mode','guide');
      await expect(current(chart)).toHaveText(/^01/);
      await expect(chart.getByLabel('演示进度')).toHaveValue('0');
      await more(chart);
      await button(chart,'移至右侧').click();
      await list.locator('.lesson-jump').nth(1).click();
      expect(await pixels(text)).toBeCloseTo(normal*1.5,1);
      const ordinal=current(chart).locator('.lesson-ordinal');
      await expect(ordinal).toHaveText('02');
      expect(await ordinal.evaluate(el=>el.clientHeight / parseFloat(getComputedStyle(el).lineHeight))).toBeLessThan(1.1);
      await expect(current(chart)).toHaveText(/^02/);
      await expect.poll(()=>list.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      await button(chart,'全屏查看').click();
      const full=page.getByRole('dialog');
      await expect(current(full)).toHaveText(/^02/);
      expect(await pixels(full.locator('.lesson-text').first())).toBeCloseTo(normal*1.5,1);
      const script=full.locator('.lesson-script');
      const stage=full.locator('.figure-stage');
      await expect.poll(async()=> (await script.boundingBox())!.x-(await stage.boundingBox())!.x-(await stage.boundingBox())!.width).toBeGreaterThan(0);
      await full.locator('.lesson-jump').last().click();
      await page.keyboard.press('Escape');
      await expect(current(chart)).toHaveText(/^03/);
      await button(chart,'移回对话').click();
      expect(await canvas.evaluate((node,prior)=>node===prior,source)).toBe(true);
      await button(chart,'逐步讲解').click();
      await expect(list).toHaveCount(0);
      await expect(chart.locator('.lesson-explain')).toContainText('第二次的位置');
      await more(chart);
      const download=page.waitForEvent('download');
      await button(chart,'导出交互图').click();
      const file=artifact('reading-'+kind+'.html');
      await (await download).saveAs(file);
      const html=await readFile(file,'utf8');
      expect(Buffer.byteLength(html)).toBeLessThan(120000);
      expect(html).not.toMatch(/unsafe-eval|unsafe-inline/);
      expect(html).not.toContain('mindnova.typefaces');
      expect(html).not.toContain('mindnova.textSizes');
      expect(requests).toEqual([]);
      await context.setOffline(true);
      await page.goto(pathToFileURL(file).toString());
      const main=page.locator('main');
      await expect(main).toHaveAttribute('data-ready','true');
      await button(main,'完整讲解').click();
      expect(await pixels(main.locator('.lesson-text').first())).toBeCloseTo(normal,1);
      await expect(current(main)).toHaveText(/^03/);
      await main.locator('.lesson-jump').first().click();
      await expect(main.getByLabel('演示进度')).toHaveValue('0');
      expect(errors).toEqual([]);
    });
  });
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
