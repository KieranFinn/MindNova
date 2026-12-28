/** 在 frontend 运行 node tests/offline/reader-scopes.mjs。内存中控制时点回执顺序，不访问本机服务。 */
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import assert from 'node:assert/strict';

const fixture=`
import { createRoot } from 'react-dom/client';
import { ResearchReader } from './src/features/research/ResearchReader';
import Materials from './src/features/research/PrivateMaterials';
import './src/styles/tokens.css';
import './src/styles/base.css';
import './src/styles/motion.css';
import './src/features/research/research.css';
import './src/features/research/private-node.css';
const root=createRoot(document.querySelector('main'));
window.queue=[];
const row=(title, turn=1, kind='idea')=>({id:'i'+turn,kind,topic:'x',title,summary:'合成说明 '+turn,links:[],
  source:{role:'user',turn,turnStartedAt:null,excerpt:'本轮摘录'}});
window.show=id=>root.render(<div className="research-workspace">
  <ResearchReader key={id} item={{id}} view="timeline" readOnly onSeek={()=>{}} />
</div>);
window.deliver=(i,n)=>queue[i].resolve({document:{format:'mindnova-mtl',version:'0.1',visibility:'private',
  topics:{x:'合成主题'}, batches:Array.from({length:n},(_,k)=>({batchId:'v'+(k+1),title:'样本'+k,
    changes:[row(queue[i].id+' '+(k+1),k+1,k===2?'proposal':'idea')]}))}});
window.material=(kind,word='')=>root.render(<div className="rn-reader">
  <Materials active key={kind} keyword={word} page={{items:kind==='raw'?[]:[row('清单')],
    sources:kind==='items'?[]:[{key:'origin',turn:1,kind:'message',role:'user',text:'原文独有'}]}} />
</div>);
show('甲');`;
const {outputFiles}=await build({stdin:{contents:fixture,loader:'tsx',resolveDir:process.cwd()},bundle:true,write:false,
  outdir:'unused',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{
    name:'memory',setup(builder){
      builder.onResolve({filter:/api\/research$/},()=>({path:'research',namespace:'fixture'}));
      builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export const readStream=(id,at,signal)=>new Promise(resolve=>window.queue.push({id,at,signal,resolve}));
        export const withdraw=unexpected,readPrivateNode=unexpected,resolve=unexpected;
        function unexpected(){throw Error('意外操作')}`}));
    }}]});
const browser=await chromium.launch();
const dir=process.env.STUDY_RECORD;
const page=await browser.newPage({viewport:{width:850,height:660},...(dir&&{recordVideo:{dir}})});
page.setDefaultTimeout(3500);
const errors=[];
page.on('pageerror',error=>errors.push(error.message));
const shot=async name=>{if(dir)await page.screenshot({path:dir+'/'+name+'.png'});};
try {
  await page.route('**/*',route=>{errors.push('意外网络请求');return route.abort();});
  await page.setContent('<!doctype html><main></main>');
  for(const file of outputFiles) {
    if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
    else await page.addScriptTag({content:file.text});
  }
  await page.addStyleTag({content:'body{padding:24px}.research-workspace{height:560px}'});
  const requests=i=>page.waitForFunction(i=>queue.length===i,i);
  const reply=async (index,size)=>{await requests(index+1);await page.evaluate(([i,n])=>deliver(i,n),[index,size]);};
  const batch=page.getByLabel('接入截至'),turn=page.getByLabel('讨论截至');
  const title=page.locator('.rs-timeline h3'),kind=page.getByLabel('按类型筛选'),sort=page.getByTitle('切换记录顺序');
  await reply(0,3);
  await kind.selectOption('idea');
  assert.deepEqual(await title.allInnerTexts(),['甲 2','甲 1']);
  await sort.click();
  assert.deepEqual(await title.allInnerTexts(),['甲 1','甲 2']);
  await batch.selectOption('v1');
  await requests(2);
  assert.equal(await title.count(),0);
  await reply(1,2);
  await page.getByRole('alert').waitFor();
  assert.equal(await title.count(),0);
  await page.getByRole('button',{name:'重试'}).click();
  await reply(2,1);
  await batch.waitFor();
  assert.equal(await batch.locator('option').count(),4);
  assert.deepEqual(await title.allInnerTexts(),['甲 1']);
  const controls=await kind.count()+await sort.count();
  await shot('single');
  await page.getByRole('button',{name:'回到最新'}).click();
  await reply(3,3);
  await turn.selectOption('2');
  assert.deepEqual(await title.allInnerTexts(),['甲 2','甲 1']);
  assert.equal(await batch.inputValue(),'');
  await batch.selectOption('v2');
  await requests(5);
  await page.evaluate(()=>show('乙'));
  await reply(5,3);
  await batch.waitFor();
  await page.evaluate(()=>deliver(4,2));
  await page.evaluate(()=>new Promise(requestAnimationFrame));
  assert.deepEqual(await title.allInnerTexts(),['乙 3','乙 2','乙 1']);
  assert.equal(await page.evaluate(()=>queue[4].signal.aborted),true);
  assert.deepEqual(await page.evaluate(()=>queue.map(r=>r.at)),['','v1','v1','','v2','']);
  const tabs=page.getByRole('group',{name:'切换阅读内容'});
  await page.evaluate(()=>material('items'));
  await page.locator('.rn-record').waitFor();
  const single=await tabs.getByRole('button').count();
  await shot('entries');
  await page.evaluate(()=>material('raw'));
  await page.locator('.rn-original').waitFor();
  const raw=await tabs.getByRole('button').count();
  await page.evaluate(()=>material('both'));
  await tabs.getByRole('button',{name:/研究记录/}).click();
  await page.evaluate(()=>material('both','原文独有'));
  await page.getByText(/当前范围没有匹配内容/).waitFor();
  const empty=await tabs.getByRole('button',{name:/研究记录/}).isEnabled();
  assert.equal(await page.locator('.rn-original').count(),0);
  await tabs.getByRole('button',{name:/原始消息/}).click();
  await page.locator('.rn-original').waitFor();
  // 搜索只命中记录时可直接查看，清空后回到手选分类。不要反向自动展开原文。
  await page.evaluate(()=>material('both','清单'));
  await page.locator('.rn-record').waitFor();
  assert.equal(await page.locator('.rn-original').count(),0);
  await page.evaluate(()=>material('both',''));
  await page.locator('.rn-original').waitFor();
  assert.equal(await page.locator('.rn-record').count(),0);
  assert.deepEqual(errors,[]);
  console.log('单条记录筛选排序、单类切换按钮、空类可选',{controls,single,raw,empty});
  assert.deepEqual({controls,single,raw,empty},{controls:0,single:0,raw:0,empty:false});
}finally{
  await page.context().close();
  await browser.close();
}
