/** 在 frontend 运行 node tests/offline/reader-trim.mjs。隔离页只展示合成材料，无服务、导入或写入。 */
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import assert from 'node:assert/strict';

const source = `
import { createRoot } from 'react-dom/client';
import { Timeline } from './src/features/research/Timeline';
import { PrivateReading } from './src/features/research/PrivateReading';
import { project } from './src/features/research/records';
import './src/styles/tokens.css';
import './src/styles/base.css';
import './src/styles/motion.css';
import './src/features/research/research.css';
const root=createRoot(document.getElementById('root'));
const items=Array.from({length:60},(_,index)=>({
  id:'r'+index, title:'记录 '+index, kind:'observation', topic:'topic', summary:'合成观察 '+index,
  source:{role:'user', turn:index+1, turnStartedAt:null, excerpt:'局部证据 '+index},
  links:Array.from({length:Math.min(index,10)},(_,n)=>({to:'r'+(index-n-1),rel:'supports'})),
}));
const log=window.log={titles:0,requests:0,quotes:0};
window.fetch=()=>{log.requests++;throw Error('意外调用');};
const view=project({topics:{topic:'合成主题'},batches:[{batchId:'sample',title:'合成批次',changes:items}]});
const get=view.index.get.bind(view.index);
view.index.get=id=>{if(id)log.titles++;return get(id);};
window.timeline=()=>root.render(<div className="research-workspace">
  <Timeline data={view} topic="" selected="" release={()=>{}} />
</div>);
const text='从这里开始。'+ '前段。'.repeat(1997)+'检查📖准备前段。'+ '前段。'.repeat(303)
  +'真正的入口🪶。准备 查询。' + '后段。'.repeat(2400) + '全文末尾';
const page={rootId:'node',nodeId:'node',regionId:'r',summary:'',title:'合成练习',nodeCount:1,
  children:[],items:[{...items[0],source:{...items[0].source,excerpt:'真正的入口🪶。'}}],itemCount:1,sourceCount:1,
  sources:[{key:'source',role:'user',kind:'message',turn:1,text}]};
window.read=()=>root.render(<PrivateReading page={page} active nodes={{}} onQuote={()=>{log.quotes++;return true;}}/>);
`;
const bundle=await build({stdin:{contents:source,loader:'tsx',resolveDir:process.cwd()},
  bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},outdir:'unused'});
const browser=await chromium.launch();
const dir=process.env.STUDY_RECORD;
const page=await browser.newPage({viewport:{width:920,height:720},...(dir && {recordVideo:{dir}})});
const errors=[];
page.on('pageerror',error=>errors.push(error.message));
page.setDefaultTimeout(5000);
const settle=async()=>page.evaluate(async()=>{
  await new Promise(requestAnimationFrame);
  await Promise.allSettled(document.getAnimations().filter(a=>Number.isFinite(a.effect.getTiming().iterations)).map(a=>a.finished));
});
const shot=async name=>{if(dir)await page.screenshot({path:dir+'/'+name+'.png'});};
const evidence=[];
try {
  await page.route('**/*',route=>{errors.push('发现外部请求');return route.abort();});
  await page.setContent('<!doctype html><div id="root"></div>');
  for(const file of bundle.outputFiles){
    if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
    else await page.addScriptTag({content:file.text});
  }
  await page.addStyleTag({content:'body{padding:18px} .research-workspace,.rn-reader{height:calc(100dvh - 36px);max-width:780px;margin:auto}'});
  for(const [width,height,motion] of [[920,720,'no-preference'],[420,540,'reduce'],[420,540,'no-preference']]){
    await page.setViewportSize({width,height});
    await page.emulateMedia({reducedMotion:motion});
    await page.evaluate(()=>{log.titles=0;timeline();});
    const list=page.locator('.rs-timeline');
    const box=width>620?list:page.locator('.research-workspace');
    const position=()=>box.evaluate(el=>el.scrollTop);
    const expand=list.locator('.rs-expand').last();
    await expand.waitFor();
    const reads=await page.evaluate(()=>log.titles);
    await expand.click();
    await settle();
    const follow=async()=>{
      const link=list.locator('.rs-wire button').last();
      await link.evaluate(el=>{el.scrollIntoView({block:'center'});el.focus({preventScroll:true});});
      const top=await position();
      const label=await link.innerText();
      await page.keyboard.press('Enter');
      await settle();
      return {top,label};
    };
    const back=async before=>{
      await page.getByRole('button',{name:/← (上一条记录|返回列表)/}).click();
      await settle();
      return {before:before.top,after:await position(),focus:await page.evaluate(()=>document.activeElement.innerText)===before.label};
    };
    const first=await follow(), second=await follow();
    const nested=await back(second), returned=await back(first);
    console.log('时间线',width,{reads,nested,returned});
    evidence.push({reads,nested,returned});
    await shot('timeline-'+width+'-'+motion);
    await page.evaluate(()=>read());
    await page.locator('.rn-materials').waitFor();
  }
  await page.locator('.rn-record .text-button').first().click();
  await page.locator('.rn-evidence .rn-open').waitFor();
  await settle();
  const copies=await page.locator('.rn-evidence').evaluate(el=>el.innerText.split('真正的入口').length-1);
  await page.locator('.rn-evidence .rn-open').click();
  const result=page.locator('.rn-original .rn-quote');
  await result.waitFor();
  const cited=(await result.innerText()).includes('真正的入口');
  const query=page.getByLabel('搜索本节点资料');
  await query.fill('真正的入口');
  await shot('search');
  await page.getByRole('button',{name:/原始消息/}).click();
  await page.locator('.rn-results > .rn-original .rn-open').click();
  await result.waitFor();
  await settle();
  const hit=(await result.innerText()).includes('真正的入口');
  await shot('location');
  const reset=page.getByRole('button',{name:'清空',exact:true});
  await reset.press('Enter');
  const focused=await query.evaluate(e=>e===document.activeElement);
  console.log('短摘次数、展开依据与搜索首段含目标、清空后输入框焦点',{copies,cited,hit,focused});
  assert.deepEqual(errors,[]);
  assert.deepEqual(await page.evaluate(()=>[log.requests,log.quotes]),[0,0]);
  assert.deepEqual({copies,cited,hit,focused},{copies:1,cited:true,hit:true,focused:true});
  await query.fill('“准备 查询”');
  const start=page.getByRole('button',{name:'从头阅读'});
  await start.waitFor();
  assert.ok((await result.innerText()).slice(0,100).includes('准备 查询'));
  await start.press('Enter');
  const first=await result.innerText();
  assert.ok(first.startsWith('从这里开始。') && first.endsWith('📖'));
  await page.getByRole('button',{name:'回到匹配处'}).press('Enter');
  assert.ok((await result.innerText()).slice(0,100).includes('准备 查询'));
  await page.getByRole('button',{name:'继续阅读全文'}).press('Enter');
  assert.ok((await result.innerText()).endsWith('全文末尾'));
  await query.press('Escape');
  assert.equal(await query.inputValue(),'');
  assert.deepEqual(await page.evaluate(()=>[log.requests,log.quotes]),[0,0]);
  assert.deepEqual(errors,[]);
  for(const {reads,nested,returned} of evidence){
    assert.equal(reads,0);
    for(const step of [nested,returned]){
      assert.equal(step.before,step.after);
      assert.equal(step.focus,true);
    }
  }
}finally{
  await page.context().close();
  await browser.close();
}
