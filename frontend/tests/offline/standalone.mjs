/** 在 frontend 下执行 node tests/offline/standalone.mjs。只读写临时目录里的合成离线文件。 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { figureBundles } from '../../scripts/figureBundles.mjs';
import { offlineDocument } from '../../src/features/interactive/offlineDocument.ts';
import { startingState } from '../../src/features/interactive/state.ts';
import { packet } from '../../src/features/replay/sharePacket.ts';
import { example, motion } from '../graphics.ts';

const figure = spec => ({spec,version:2,state:startingState(spec,{})});
const trial = {kind:'experiment',label:'调节步长',text:'先试一试，再对照。',result:'固定时刻，比较位置。',baseline:{rate:.3}};
const quiz = {kind:'exercise',label:'选择条件',text:'怎样比较？',options:['固定时刻','改变时刻'],correct:0,result:'保持时刻不变。'};
const end = {kind:'reading',label:'后文标记',text:'后文不会进入前一章的独立分支。'};
const practice = {title:'比较读数',items:[2,3].map(n=>({
  mode:'单选',topic:'差值',prompt:n+' 加 2 是多少？',correct:0,
  options:[2,3,4].map(i=>({text:String(n+i),why:'增加量为 2。'})),
}))};
const files = {
  scene:figure(motion), plots:figure(example), practice,
  journey:packet([{...trial,figure:figure(motion)},quiz,end]),
  'journey-text':packet([trial,quiz,end]),
};
const dir = await mkdtemp(join(process.env.MINDNOVA_RECORD_DIR || tmpdir(),'standalone-'));
const root = pathToFileURL(dir+sep).href;
const html = file => join(dir,file+'.html');
const plugin = figureBundles();
plugin.addWatchFile=()=>{};
const browser = await chromium.launch({headless:true,args:['--disable-background-networking','--enable-unsafe-swiftshader']});
const errors=[];
async function open(javaScriptEnabled) {
  const context=await browser.newContext({javaScriptEnabled,offline:true,viewport:{width:900,height:740}});
  await context.route('**/*',route=>{
    if (route.request().url().startsWith(root)) return route.continue();
    errors.push('意外外部请求');
    return route.abort();
  });
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{ if (m.type()==='error') errors.push(m.text()); });
  page.setDefaultTimeout(5000);
  return page;
}
try {
  for (const [name,data] of Object.entries(files)) {
    const runtime=JSON.parse((await plugin.load('\0virtual:mindnova-file-'+name)).slice(15));
    const kind=name.startsWith('journey')?'journey':name==='practice'?'practice':'figure';
    for (const key of ['js','css']) assert.equal(createHash('sha256').update(runtime[key]).digest('base64'),runtime[key+'Hash']);
    const source=offlineDocument('light',kind,data,runtime);
    assert.match(source,/connect-src 'none'/);
    assert.match(source,/script-src-attr 'none'/);
    assert.doesNotMatch(source,/<(?:link|script)\b[^>]+(?:src|href)="(?:https?:|\/)/i);
    await writeFile(html(name),source);
    if (name==='journey') await writeFile(html('invalid'),offlineDocument('light',kind,{...data,version:99},runtime));
    console.log(name,Buffer.byteLength(source));
  }
  const plain=await open(false);
  for (const name of Object.keys(files)) {
    await plain.goto(root+name+'.html');
    if (name.startsWith('journey')) {
      await plain.locator('noscript #chapter-2 > summary').click();
      await plain.locator('noscript #chapter-2 details summary').click();
      assert.match(await plain.locator('noscript #chapter-2').innerText(),/固定时刻/);
    } else assert.match(await plain.locator('noscript').innerText(),/JavaScript/);
  }
  await plain.context().close();

  const page=await open(true);
  const btn=name=>page.getByRole('button',{name,exact:true});
  const field=name=>page.getByRole('textbox',{name,exact:true});
  const seek=page.getByLabel('演示进度',{exact:true});
  const ready=()=>page.locator('.figure-body[data-ready="true"]').waitFor();
  const focused=loc=>loc.evaluate(el=>el===document.activeElement);
  const chapter=page.getByRole('combobox',{name:'跳到章节'});
  async function save(button,file) {
    const event=page.waitForEvent('download');
    await btn(button).click();
    await (await event).saveAs(html(file));
    const text=await readFile(html(file),'utf8');
    return JSON.parse(text.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)[1]);
  }
  for (const name of ['scene','plots']) {
    await page.goto(root+name+'.html');
    await ready();
    const start=await seek.inputValue();
    const canvas=page.locator('canvas[role=img]');
    await canvas.press('PageDown');
    await page.waitForFunction(value=>document.querySelector('[aria-label="演示进度"]').value!==value,start);
    assert.ok(await focused(canvas));
    await btn('更多').click();
    await btn('返回导出时的状态').click();
    assert.equal(await seek.inputValue(),start);
    await btn('全屏查看').click();
    await btn('退出全屏').click();
    await btn('全屏查看').waitFor();
  }
  await page.goto(root+'practice.html');
  const first=page.locator('.practice-option').first();
  await first.press('Enter');
  assert.ok(await focused(page.locator('.practice-feedback')));
  await first.press('Space');
  await page.locator('.practice-retry').click();
  assert.ok(await focused(page.locator('.practice-question')));

  await page.goto(root+'invalid.html');
  assert.match(await page.locator('main').innerText(),/无法交互/);
  await page.goto(root+'journey.html');
  await ready();
  await page.evaluate(()=>Object.defineProperty(HTMLElement.prototype,'requestFullscreen',{value:undefined}));
  await btn('全屏查看').click();
  await btn('退出全屏').waitFor();
  await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',isComposing:true})));
  assert.equal(await btn('退出全屏').count(),1);
  for (let i=0;i<24;i++) {
    await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(()=>document.activeElement===document.body ||
      !!document.activeElement.closest('.figure-body.expanded')));
  }
  await page.keyboard.press('Escape');
  assert.ok(await focused(btn('全屏查看')));
  assert.equal(await page.locator('[inert]').count(),0);
  await page.evaluate(()=>{window.canvasBefore=document.querySelector('canvas[role=img]');});
  const rate=page.getByLabel('步长数值',{exact:true});
  await rate.fill('0.75');
  await rate.press('Enter');
  await seek.press('ArrowRight');
  const current=await seek.inputValue();
  await field('我的预测').fill('这次预测');
  await field('添加观察').fill('第一次');
  await btn('追加观察').press('Enter');
  assert.ok(await focused(field('添加观察')));
  assert.equal(await field('我的预测').inputValue(),'这次预测');
  await field('添加观察').fill('草稿不进文件');
  await btn('记下这次试调').click();
  await btn('播放').click();
  await btn('跟学').click();
  assert.equal(await btn('暂停').count(),1);
  await btn('暂停').click();
  await seek.fill(current);
  await btn('和记录对照').press('Enter');
  assert.ok(await focused(page.locator('article')));
  await btn('查看记录现场').press('Enter');
  assert.ok(await focused(btn('回到我的试调')));
  assert.equal(await rate.inputValue(),'0.2');
  await rate.fill('0.9');
  await rate.press('Enter');
  await btn('回到我的试调').press('Enter');
  assert.equal(await rate.inputValue(),'0.75');
  await btn('记下这次试调').click();
  assert.equal(await seek.inputValue(),current);
  assert.equal(await field('添加观察').inputValue(),'草稿不进文件');
  assert.ok(await page.evaluate(()=>window.canvasBefore===document.querySelector('canvas[role=img]')));
  await btn('观看').click();
  assert.equal(await field('添加观察').count(),0);
  await btn('跟学').click();
  await ready();
  assert.equal(await rate.inputValue(),'0.75');
  assert.equal(await field('添加观察').inputValue(),'草稿不进文件');
  await chapter.focus();
  await chapter.selectOption('1');
  assert.ok(await focused(chapter));
  assert.equal(await field('添加观察').inputValue(),'');
  await btn('B · 改变时刻').press('Enter');
  assert.ok(await focused(page.locator('article')));
  await btn('再答一次').click();
  assert.ok(await focused(btn('A · 固定时刻')));
  await btn('A · 固定时刻').press('Enter');
  await chapter.selectOption('0');
  await ready();
  assert.equal(await field('添加观察').inputValue(),'草稿不进文件');
  const copy=await save('另存进度','saved');
  assert.deepEqual(copy.progress.entries[0].notes,['第一次']);
  assert.equal(copy.progress.entries[0].prediction,'这次预测');
  assert.deepEqual(copy.progress.entries[0].observations.map(row=>row.seen),[false,true]);
  assert.deepEqual(copy.progress.entries[1].guesses,[{choice:1,seen:false},{choice:0,seen:true}]);
  assert.ok(!JSON.stringify(copy).includes('草稿不进文件'));
  await btn('追加观察').click();
  assert.equal(await page.locator('footer [role=status]').innerText(),'');
  await page.goto(root+'saved.html');
  await ready();
  assert.equal(await rate.inputValue(),'0.75');
  assert.equal(await seek.inputValue(),current);
  assert.equal(await field('添加观察').inputValue(),'');
  await page.getByText('从这里开始我的探索',{exact:true}).click();
  await field('分支问题').fill('下一步如何核对？');
  const branch=await save('另存独立分支','branch');
  assert.equal(branch.chapters.length,2);
  assert.ok(!(await readFile(html('branch'),'utf8')).includes('后文标记'));
  await page.goto(root+'branch.html');
  assert.equal(await chapter.inputValue(),'1');
  await field('添加观察').fill('清空前');
  await page.getByText('清除本页个人记录',{exact:true}).click();
  await btn('确认清空').click();
  assert.equal(await chapter.locator('option').count(),1);
  assert.equal(await field('添加观察').inputValue(),'');
  assert.equal(await page.getByText('第一次',{exact:true}).count(),0);

  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(root+'journey-text.html#chapter-2');
  assert.equal(await chapter.inputValue(),'1');
  assert.equal(await btn('A · 固定时刻').evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
  await btn('直接看解析').click();
  assert.ok(await focused(page.locator('article')));
  assert.deepEqual(errors,[]);
  console.log('通过离线打开、无脚本、焦点、输入、进度与分支核对');
} finally {
  await browser.close();
  if (!process.env.MINDNOVA_RECORD_DIR) await rm(dir,{recursive:true,force:true});
}
