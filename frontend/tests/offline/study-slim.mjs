/** 在 frontend 执行 node tests/offline/study-slim.mjs。只读合成卡片，所有请求留在隔离页。 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

const fixture = `
import { createRoot } from 'react-dom/client';
import { CardRow } from './src/features/analysis/CardRow';
import { UnitDetails } from './src/features/analysis/UnitDetails';
import './src/styles/tokens.css';
import './src/styles/base.css';
import './src/styles/motion.css';
import './src/styles/knowledge.css';
import './src/styles/knowledge-changes.css';
const count = window.count = { labels: 0, reads: 0, writes: [] };
const current = {id:'one', nodeId:'n', version:26, content:'已校对 🟢 本次测试。' + '核对重复出现的材料。'.repeat(240)};
const rows = Array.from({length:26},(_,i)=>({...current, origin:'edit', version:26-i,
  content:i===0 || i===2 ? current.content : current.content.replace('🟢','🟣'+i)}));
window.fetch = async (path, init) => {
  count.reads++;
  if (!path.endsWith('/editions') || init.method !== 'GET') throw Error('意外请求');
  return Response.json(rows);
};
const units = Array.from({length:100},(_,i)=>({
  id:'k'+i, cardIds:['k'+i], nodeId:'n', version:1, kind:'规则',
  get claim(){ count.labels++; return '原句'+i+'🟢'+ '合成材料'.repeat(600); },
  links:[], change:'可回到原回答进行核实。', sources:[], conditions:[], boundaries:[], examples:[], relations:[],
}));
const root = createRoot(document.querySelector('article'));
window.render = (locked=false) => root.render(<>
  <CardRow card={{...current,locked}} own source="离线样本" busy={false}
    onWrite={async change=>{count.writes.push(change); return true;}}/>
  <UnitDetails reader={{scope:{nodeId:'n'},units}} unit={units[0]} />
</>);
render();
`;
const { outputFiles } = await build({ stdin:{contents:fixture,loader:'tsx',resolveDir:process.cwd()},
  bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},outdir:'unused' });
const browser = await chromium.launch({ headless:true });
const dir = process.env.STUDY_RECORD;
const page = await browser.newPage({viewport:{width:640,height:720}, ...(dir && {recordVideo:{dir}})});
const errors = [];
page.on('pageerror', error=>errors.push(error.message));
page.setDefaultTimeout(4000);
try {
  await page.route('**/*', route=>{ errors.push('意外外连'); return route.abort(); });
  await page.setContent('<article class="knowledge-card"></article>');
  await page.addStyleTag({content:'body{padding:20px;overflow:auto}article{overflow-wrap:anywhere}.card-content{max-height:5em;overflow:auto}'});
  for (const file of outputFiles) {
    if (file.path.endsWith('.css')) await page.addStyleTag({content:file.text});
    else await page.addScriptTag({content:file.text});
  }
  const unit = page.locator('.unit-details > summary');
  await unit.click();
  const more = page.getByText('关联另一条知识',{exact:true});
  await more.waitFor();
  const labels = await page.evaluate(()=>count.labels);
  await more.press('Enter');
  const selector = page.getByLabel('选择关联的知识');
  await selector.selectOption('k77');
  assert.equal(await selector.locator('option').count(),100);
  assert.equal(await selector.locator('option:checked').innerText(),'原句77🟢'+'合成材料'.repeat(8).slice(0,30)+'…');
  await more.click();
  await more.press('Enter');
  assert.equal(await selector.inputValue(),'k77');
  await unit.click();
  await page.getByTitle('查看版本记录').click();
  const editions = page.locator('.card-editions');
  await editions.locator('summary').first().waitFor();
  assert.equal(await editions.locator('summary').count(),25);
  const stats = await editions.evaluate(el=>({ comparisons:el.querySelectorAll('.card-difference').length,
    elements:el.querySelectorAll('*').length, characters:el.textContent.length }));
  console.log('显示出处但未打开关联时，候选正文读取',labels,'打开版本目录后',stats);
  const old = editions.locator('details').first();
  await old.locator('summary').press('Enter');
  await old.locator('del').waitFor();
  assert.equal(await old.locator('del').innerText(),'🟣1');
  assert.equal(await old.locator('ins').innerText(),'🟢');
  const same = editions.locator('details').nth(1);
  await same.locator('summary').press('Enter');
  await same.getByText('正文相同').waitFor();
  assert.equal(await same.getByRole('button').count(),0);
  await page.evaluate(()=>render(true));
  await old.getByText('先解锁卡片，才能恢复正文。').waitFor();
  assert.equal(await old.getByRole('button').count(),0);
  await page.evaluate(()=>render(false));
  await old.getByRole('button',{name:'恢复第 25 版正文，保留后续记录'}).click();
  await editions.waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>[count.reads,count.writes]),[1,[{restore:25}]]);
  assert.deepEqual(errors,[]);
  assert.deepEqual([labels,stats.comparisons],[0,0]);
} finally {
  await page.context().close();
  await browser.close();
}
