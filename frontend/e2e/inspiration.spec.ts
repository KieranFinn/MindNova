import { expect, test } from '@playwright/test';
import { open } from './embeddedIntent';
import { answers, composer, send } from './helpers';

// 真实提交问答和操作预览。仅替换本机模型与灵感响应，触发判据和数据库由后端用例覆盖。
const scenarios = [
  ['换角度', '大小轮子', '相同距离下哪个轮子转得更多？'],
  ['串联方向', '每天卖多少杯', '房租和工资如何影响保本销量？'],
  ['迁移', '故障版本', '怎样找到第一个出现故障的版本？'],
  ['错题对照', '同一个条件', '两道题里分别由谁承担时态？'],
];
for (const [label,title,question] of scenarios) {
  test('灵感虚影 · '+label+'，分支同时预生成，点击预览后才补全',async({page})=>{
    await page.addInitScript(()=>localStorage.setItem('mindnova.intent.policy.v1', JSON.stringify({first:'auto',map:'auto'})));
    const crowded=label==='串联方向';
    if(crowded) {
      await page.setViewportSize({width:1366,height:1040});
      await page.route('**/api/v1/capsules', route => route.fulfill({json:Array.from({length:14},
        (_,id)=>({id:'older'+id,title:'旧问题'+id,createdAt:new Date().toISOString()}))}));
    }
    const {intents}=await open(page,true);
    await page.bringToFront();
    if(crowded) await page.getByRole('button',{name:'展开灵感胶囊'}).click();
    const practice=label==='错题对照';
    let calls=0, suggestions=0;
    await page.route('**/nodes/*/inspiration**',async route=>{
      if(route.request().url().endsWith('/suggest')){
        const { answer,token,modelVersion }=route.request().postDataJSON();
        expect(typeof modelVersion).toBe('number');
        expect(token).toBe(practice?'1'.repeat(32):undefined);
        suggestions++;
        return route.fulfill({json:{title,question,answer,token}});
      }
      if(route.request().method()==='POST')return route.fulfill({json:{ok:true}});
      const source=intents.at(-1) as { messageId:string; revision:string }|undefined;
      if(!source || !calls++)return route.fulfill({json:{enabled:true,through:1,candidate:null,pending:true}});
      const eligible=source.messageId+'/'+source.revision;
      const candidate=practice?{title:'旧标题',prompt:'旧问题',kind:'contrast',token:'1'.repeat(32),why:'同一判据',check:'',
        expiresAt:new Date(Date.now()+60_000).toISOString(),evidence:[{seq:1,label:'第一题'},{seq:2,label:'第二题'}]}:null;
      return route.fulfill({json:{enabled:true,through:2,candidate,eligible}});
    });
    const sent=page.waitForRequest(r=>r.url().includes('/messages?stream='));
    await send(page,'再帮我梳理一次条件。');
    expect((await sent).postDataJSON().nodeReview).toMatchObject({inspiration:true,readAhead:{directions:true}});
    const option=page.getByRole('button',{name:'在本对话预览追问 · '+title});
    await expect(option).toBeVisible({timeout:9500});
    expect(suggestions).toBe(1);
    if(crowded) expect(await page.locator('.capsule-list').evaluate(list =>
      list.scrollHeight > list.clientHeight && list.clientHeight >= list.children[0].getBoundingClientRect().height)).toBe(true);
    expect(intents).toMatchObject([{mode:'chat',withDirections:true,capsule:false}]);
    await option.click();
    const input=composer(page);
    await expect(input).toHaveValue('');
    await expect(input).toHaveAttribute('placeholder',question);
    await input.press('Tab');
    await expect(input).toHaveValue(question);
    await expect(answers(page)).toHaveCount(1);
    await expect(page.locator('.capsule-list')).not.toContainText(title);
    if(!practice && label==='换角度'){
      for (const [index,allowed] of [false,false,true].entries()){
        const next=page.waitForRequest(r=>r.url().includes('/messages?stream='));
        await send(page,'后续观察 '+index);
        expect((await next).postDataJSON().nodeReview.inspiration).toBe(allowed);
      }
    }
  });
}
