/** 在 frontend 下执行 node tests/offline/study.mjs。合成界面只收内存响应，无需服务或账号。 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const recording=process.env.STUDY_RECORD;
const bundle=await build({
  entryPoints:['tests/offline/study.fixture.tsx'],
  write:false,bundle:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
  outdir:'study-output',external:['virtual:*'],
});
const browser=await chromium.launch({headless:true});
const errors=[];
const page=await browser.newPage({viewport:{width:520,height:860},
  ...(recording && {recordVideo:{dir:recording, size:{width:520,height:860}}})});
page.setDefaultTimeout(4000);
page.on('pageerror',e=>errors.push(e.message));
await page.route('**/*',route=>route.request().isNavigationRequest() ?
  route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div class="practice-card"><div id="practice" class="practice-body"></div></div><div id="root"></div>'})
  :(errors.push('意外外部请求'),route.abort()));
async function setup(reducedMotion='no-preference'){
  await page.emulateMedia({reducedMotion});
  await page.goto('http://localhost/');
  for (const chunk of bundle.outputFiles) {
    if(chunk.path.endsWith('.css')) await page.addStyleTag({content:chunk.text});
    else if(chunk.path.endsWith('.js')) await page.addScriptTag({content:chunk.text});
  }
  await page.addStyleTag({content:'body{padding:16px} p{margin:0}.analysis-section{height:820px}.practice-card{max-width:480px}#root{height:100%}'});
  assert.deepEqual(errors,[]);
}
const shot=async name=>{if(recording)await page.screenshot({path:resolve(recording,name+'.png')});};
try{
  await setup();
  const metrics=await page.evaluate(()=>{
    ui.render();
    const height=practice.offsetHeight;
    ui.pending();
    const answer=practice.querySelector('.practice-response');
    const shrink=height-practice.offsetHeight;
    ui.commit();
    const sameResponse=answer.isConnected;
    const task=practice.querySelector('.practice-task');
    const style=getComputedStyle(task);
    const opacity=Number(style.opacity),delay=style.animationDelay;
    const focused=task.querySelector('button');
    focused.focus();
    const first=practice.querySelector('details');
    first.open=true;
    ui.render(false,{gaps:new Set([0])});
    return {sameResponse,shrink,opacity,delay,sameTask:task.isConnected,focus:document.activeElement===focused,
      sameDetail:first.isConnected&&first.open,updated:practice.textContent.includes('没有匹配的图解')};
  });
  console.log('练习保存、到达路径',metrics);
  assert.ok(metrics.opacity>=.6 && metrics.delay==='0s' && metrics.shrink<=0);
  assert.ok(metrics.sameResponse&&metrics.focus&&metrics.sameDetail&&metrics.sameTask&&metrics.updated);
  await page.waitForTimeout(300);
  await shot('practice');
  await page.locator('.practice-option').first().dblclick();
  assert.equal(await page.evaluate(()=>ui.picks()),1);
  await page.locator('.practice-history summary').first().click();
  await page.locator('.practice-history .practice-response').first().waitFor();
  await page.locator('.practice-dot').first().click();
  await page.locator('.practice-dot').last().click();
  const active=await page.evaluate(()=>ui.views());
  console.log('两个视角、两题交替与回访',active);
  assert.deepEqual(active,['case10',1,'case01',0,true]);
  await page.locator('.case-views button').first().click();
  assert.equal(await page.evaluate(()=>ui.active()),'case00');
  await page.locator('.case-views button').nth(1).click();
  assert.equal(await page.evaluate(()=>ui.active()),'case10');
  await page.locator('.case-back').click();
  assert.equal(await page.evaluate(()=>ui.active()),undefined);
  await setup();
  await page.evaluate(()=>ui.article());
  await page.getByRole('button',{name:'生题',exact:true}).waitFor();
  await page.evaluate(()=>ui.attach());
  await page.getByRole('button',{name:'查看练习',exact:true}).dblclick();
  await page.locator('.practice-coverage summary').click();
  await page.locator('.practice-links section').waitFor();
  const continued = await page.locator('.practice-coverage').evaluate(async details=>{
    const section = details.querySelector('section');
    const toggle = open => new Promise(resolve=>{
      details.addEventListener('toggle',()=>requestAnimationFrame(()=>resolve()),{once:true});
      details.open = open;
    });
    await toggle(false);
    const blocked = section.closest('[inert]') !== null;
    await toggle(true);
    return {blocked,retained:section.isConnected && !section.closest('[inert]'),
      reads:ui.log.filter(row=>row[0].includes('/coverage')).length};
  });
  console.log('图解关联收起并立即重开',continued);
  assert.deepEqual(continued,{blocked:true,retained:true,reads:1});
  await page.evaluate(()=>ui.replayRow('hint'));
  await page.locator('.practice-cue').waitFor();
  await page.evaluate(()=>ui.replayRow('reveal'));
  await page.locator('.practice-solution').waitFor();
  await page.evaluate(()=>ui.replayRow('disputed'));
  await page.getByText('本组题目均存疑。').waitFor();
  const linkReads=await page.evaluate(()=>({
    coverage:ui.log.filter(e=>e[0].includes('/coverage')).length,
    posts:ui.log.filter(e=>e[1]==='POST').length,
    contradictory:document.querySelector('.practice-links').textContent.includes('都有对应的图解'),
  }));
  console.log('同一入口初次生题、已有练习、提示、解析和存疑',linkReads);
  assert.deepEqual(linkReads,{coverage:2,posts:0,contradictory:false});
  await page.locator('.practice-coverage summary').click();
  await page.locator('.practice-links').waitFor({state:'detached'});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.locator('.practice-coverage summary').press('Enter');
  await page.getByText('本组题目均存疑。').waitFor();
  assert.equal(await page.evaluate(()=>ui.log.filter(e=>e[0].includes('/coverage')).length),3);
  await page.locator('.practice-coverage summary').press('Enter');
  await page.locator('.practice-links').waitFor({state:'detached'});
  await setup('reduce');
  const calm=await page.evaluate(()=>{
    ui.render();ui.commit();
    return practice.getAnimations({subtree:true}).filter(a=>a.effect.getTiming().duration>1).length;
  });
  console.log('减少动态效果，题卡动画数',calm);
  assert.equal(calm,0);
  await setup();
  const reads=()=>page.evaluate(()=>ui.log.filter(e=>e[0].endsWith('/study')).length);
  const consent=page.locator('.study-disclosure');
  await page.evaluate(()=>{
    ui.scope('capsules',1);
    ui.scope('r',null);
    window.dispatchEvent(new Event('mindnova:study'));
  });
  assert.equal(await reads(),0);
  await page.evaluate(()=>ui.scope('r',1));
  await consent.getByText('合并增量 · 增加两箱').click();
  await consent.getByText('原有十箱，现有十二箱',{exact:false}).waitFor();
  assert.equal(await reads(),1);
  await page.evaluate(()=>{
    ui.scope(undefined,1);
    window.dispatchEvent(new Event('mindnova:study'));
  });
  assert.equal(await consent.count(),0);
  assert.equal(await reads(),1);
  for(const [region,version] of [['other',1],['r',2]]) {
    await page.evaluate(([r,v])=>ui.scope(r,v),[region,version]);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await consent.count(),0);
  }
  assert.equal(await reads(),3);
  console.log('胶囊、等待设置、移出区域不读学习记录，区域或模型不匹配不显示。');
  await setup();
  await page.evaluate(()=>{
    // 让本机读取乱序返回，保存的失败回执留到切换之后。
    window.pending=[];
    window.fetch=(path,init)=>new Promise(resolve=>pending.push({
      signal:init.signal, method:init.method, release:(region,chat=true)=>resolve(region
        ? Response.json({regionId:region,modelVersion:1,hasStudy:true,chat,receiver:region})
        : Response.json({detail:'前一页保存失败'},{status:409})),
    }));
    ui.scope('a',1);
    for(let i=0;i<2;i++) window.dispatchEvent(new Event('mindnova:study'));
  });
  await page.waitForFunction(()=>pending.length===3);
  assert.deepEqual(await page.evaluate(()=>pending.map(job=>job.signal.aborted)),[true,true,false]);
  await page.evaluate(()=>{pending[2].release('a');pending[1].release('a',false);pending[0].release('a',false);});
  const share=consent.getByRole('checkbox');
  await share.waitFor();
  assert.ok(await share.isChecked());
  await share.click();
  await page.waitForFunction(()=>pending[3]?.method==='PUT');
  await page.evaluate(()=>ui.scope('b',1));
  await page.waitForFunction(()=>pending.length===5);
  await page.evaluate(()=>pending[4].release('b'));
  await share.waitFor();
  assert.ok(await share.isEnabled());
  await page.evaluate(()=>pending[3].release(null));
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  assert.equal(await consent.getByRole('alert').count(),0);
  assert.ok(await share.isChecked());
  assert.equal(await page.evaluate(()=>pending.length),5);
  console.log('只接受最新读取，前一页的保存不锁住新页，也不把错误带到新页。');
  await setup();
  await page.evaluate(()=>ui.knowledge());
  await page.locator('.knowledge-card .unit-details').first().waitFor();
  await page.waitForTimeout(350);
  const panel=await page.evaluate(()=>{
    const query=document.querySelector('.knowledge-search input');
    const top=query.getBoundingClientRect().top;
    const init={nodes:document.querySelectorAll('#root *').length,units:document.querySelectorAll('.unit-details').length,
      options:document.querySelectorAll('option').length,reads:ui.log.length,top};
    return init;
  });
  await shot('knowledge');
  const query=page.getByLabel('知识关键词');
  await query.fill('库存');
  const shift=Math.round((await query.boundingBox()).y-panel.top);
  console.log('50 张知识卡，首次显示与输入框位移',panel,shift);
  assert.equal(shift,0);
  assert.equal(panel.units,50);
  assert.equal(panel.options,0);
  await query.fill('');
  await page.locator('.observation summary').first().click();
  await page.locator('.observation .citation').first().click();
  assert.deepEqual(await page.evaluate(()=>ui.replay),[1]);
  await page.locator('.knowledge-card .unit-details > summary').first().click();
  await page.locator('.knowledge-card .unit-details summary').filter({hasText:'关联另一条知识'}).first().click();
  const selector=page.locator('.knowledge-card').first().getByLabel('选择关联的知识').first();
  await selector.selectOption('c2');
  assert.equal(await selector.inputValue(),'c2');
  const first=page.locator('.knowledge-card').first();
  await first.getByRole('button',{name:'管理'}).click();
  await first.getByRole('button',{name:'编辑',exact:true}).click();
  await first.locator('textarea').fill('编辑中的正文');
  await page.evaluate(()=>window.dispatchEvent(new Event('mindnova:study')));
  assert.equal(await first.locator('textarea').inputValue(),'编辑中的正文');
  assert.equal(await selector.inputValue(),'c2');
  await first.getByRole('button',{name:'取消',exact:true}).click();
  await first.getByTitle('查看版本记录').click();
  await first.locator('.card-current').waitFor();
  const reopened = await first.getByTitle('查看版本记录').evaluate(async button=>{
    const card = button.closest('article'), item = card.querySelector('.card-current');
    const fold = item.closest('.fold');
    button.click();
    await Promise.resolve();
    const blocked = fold.inert;
    button.click();
    await Promise.resolve();
    return {blocked,retained:item.isConnected && !fold.inert,
      reads:ui.log.filter(row=>row[0].endsWith('/editions')).length};
  });
  console.log('版本面板收起并立即重开',reopened);
  assert.deepEqual(reopened,{blocked:true,retained:true,reads:1});
  await first.getByRole('button',{name:'管理'}).click();
  await first.getByRole('button',{name:'删除',exact:true}).click();
  await first.getByRole('button',{name:'确定删除'}).dispatchEvent('click',{detail:2});
  assert.equal(await page.evaluate(()=>ui.log.filter(row=>row[1]==='DELETE').length),0);
  await first.getByRole('button',{name:'取消'}).click();
  await first.getByRole('button',{name:'管理'}).click();
  await first.getByRole('button',{name:'编辑',exact:true}).waitFor();
  assert.equal(await first.getByRole('button',{name:'确定删除'}).count(),0);
  await query.pressSequentially('库存');
  await page.getByRole('button',{name:'检索',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.knowledge-card').length===2);
  await page.getByRole('button',{name:'全部',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.knowledge-card').length===50);
  assert.equal(await query.inputValue(),'');
  assert.ok(await query.evaluate(e=>e===document.activeElement));
  await setup('reduce');
  await page.evaluate(()=>{ui.more();ui.knowledge();});
  const pending=page.locator('.pending-cards');
  await pending.getByText('待确认内容一').waitFor();
  await pending.getByRole('button',{name:'收录'}).click();
  await pending.getByText('待确认内容二').waitFor();
  await pending.getByRole('button',{name:'收录'}).dispatchEvent('click',{detail:2});
  const writes=await page.evaluate(()=>ui.log.filter(row=>row[1]==='POST').length);
  console.log('同位置连续点击收录，实际写入次数',writes);
  assert.equal(writes,1);
  await first.locator('.unit-details > summary').click();
  const refs=first.locator('.unit-evidence');
  await refs.nth(0).locator('summary').click();
  await refs.nth(1).locator('summary').click();
  await refs.nth(0).getByText('回看作答与图解').click();
  await refs.nth(1).getByText('看这次作答').click();
  await refs.nth(1).getByText('回看案例').click();
  assert.deepEqual(await page.evaluate(()=>ui.replay),[1,2,3]);
  assert.equal(await first.getByText('回到原回答',{exact:false}).count(),1);
  assert.equal(await page.evaluate(()=>root.getAnimations({subtree:true}).filter(a=>a.effect.getTiming().duration>1).length),0);
  const measure=()=>page.evaluate(()=>{
    const element=document.querySelector('.capsule-list');
    return [Math.round(element.getBoundingClientRect().top),element.clientHeight,element.children.length];
  });
  for (const [height,count] of [[390,1],[450,20],[860,1]]) {
    await page.setViewportSize({width:320,height});
    await setup();
    await page.evaluate(n=>ui.preview(n),count);
    await page.locator('.capsule-list').waitFor();
    const initial=await measure();
    await page.waitForTimeout(1950);
    const actual=await measure(),chip=await page.locator('.idea-open').isVisible();
    console.log('窄窗胶囊区', {height,count,initial,actual,chip});
    await shot('capsules-'+height);
    assert.deepEqual(initial,actual);
    assert.equal(chip,height===860);
  }
  await page.setViewportSize({width:520,height:860});
  await setup();
  await page.evaluate(()=>ui.preview());
  await page.locator('.idea-open').waitFor();
  assert.equal(await page.evaluate(()=>ui.focusCount()),0);
  await page.locator('.idea-open').click();
  await page.locator('.idea-note summary').click();
  await page.locator('.idea-note .citation').last().click();
  assert.deepEqual(await page.evaluate(()=>ui.replay),[2]);
  await page.getByRole('button',{name:'补全'}).click();
  await page.getByRole('button',{name:'解除关联'}).click();
  assert.equal(await page.getByLabel('草稿').inputValue(),'能换个条件让我预测吗？');
  await page.waitForFunction(()=>ui.log.some(row=>row[2]?.action==='fill'));
  const actions=await page.evaluate(()=>ui.log.filter(row=>row[1]==='POST').map(row=>row[2].action));
  console.log('虚影动作，仅有本机控制记录',actions);
  assert.deepEqual(actions,['shown','open','fill']);
  await setup();
  await page.evaluate(()=>{ui.duplicateEvidence();ui.preview();});
  await page.waitForFunction(()=>ui.log.length>0);
  await page.waitForTimeout(200);
  assert.equal(await page.locator('.idea-open').count(),0);
  await setup();
  await page.evaluate(()=>ui.preview());
  await page.locator('.idea-open').click();
  await page.locator('.idea-note').waitFor();
  await page.evaluate(()=>ui.replaceDraft('尚未完成的草稿'));
  await page.locator('.idea-note').waitFor({state:'detached'});
  assert.equal(await page.getByLabel('草稿').inputValue(),'尚未完成的草稿');
  await page.waitForFunction(()=>ui.log.some(row=>row[2]?.action==='open'));
  assert.deepEqual(await page.evaluate(()=>ui.log.filter(row=>row[1]==='POST').map(row=>row[2].action)),['shown','open']);
  assert.deepEqual(errors,[]);
}finally{
  if(errors.length) console.error(errors);
  await page.context().close();
  await browser.close();
}
