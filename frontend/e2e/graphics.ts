import { test as base, expect, type Locator, type Page, type Route } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { answers, send } from './helpers';

const targets = new WeakMap<Page,string>();
const endpoint = (route:Route) => {
  const original = new URL(route.request().url());
  return new URL(original.pathname+original.search,targets.get(route.request().frame().page())).href;
};
export const forward = (route:Route) => route.fetch({url:endpoint(route)});

/** 一个测试一个临时目录。页面仍发正式请求，服务只替换模型依赖，图解表、回执与授权都走现有应用服务。 */
export const test=base.extend<{ example:string }>({
  example:['gradient',{option:true}],
  page:async({page,baseURL,example},use)=>{
    const proc=spawn('../backend/.venv/bin/python',['-I','-B','../backend/tests/graphics_browser.py',example,baseURL!],{
      cwd:process.cwd(),stdio:['pipe','pipe','inherit'],env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},
    });
    const done=once(proc,'close');
    const lines=createInterface({input:proc.stdout});
    try {
      const ready=await Promise.race([once(lines,'line'),done]);
      const origin=String(ready[0]);
      expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      targets.set(page,origin);
      await page.route('**/api/v1/**',route=>route.continue({url:endpoint(route)}));
      await use(page);
    } finally {
      lines.close();
      proc.stdin.end();
      await done;
    }
  },
});

export async function more(box:Locator) {
  const button=box.locator('.figure-more').first();
  await expect(button).toBeVisible();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-expanded','true');
}

export async function illustrate(page:Page) {
  const answer=answers(page).last();
  await expect(answer.locator('figure[data-figure-id]')).toHaveCount(0);
  const request=page.waitForResponse(r=>r.url().endsWith('/illustrations') && r.request().method()==='POST');
  const button=answer.getByRole('button',{name:'图解',exact:true});
  const phone = await page.locator('html').getAttribute('data-shell') === 'android';
  await expect(button).toHaveAccessibleDescription(phone ? '' : /这轮问答.+最多 1 次.+本机/);
  await button.click();
  const reply=await request;
  const row=await reply.json();
  expect(reply.status(),JSON.stringify(row).slice(0,250)).toBe(200);
  const payload=reply.request().postDataJSON();
  expect(Object.keys(payload).sort()).toEqual(['messageId','modelVersion','regionId','requestId','revision']);
  expect(row.anchors).toEqual([{messageId:payload.messageId,slot:16,version:1}]);
  expect(row.spec.walk.steps.length).toBeGreaterThanOrEqual(3);
  const figure=answer.locator('figure[data-figure-id]');
  await expect(figure).toHaveAttribute('data-figure-id',row.id);
  await figure.scrollIntoViewIfNeeded();
  await expect(figure.locator('.figure-body').first()).toHaveAttribute('data-ready','true');
  return row;
}

export async function draw(page:Page,question:string){
  await send(page,question);
  return illustrate(page);
}

/** 换成改造前保存的完整讲解，每步带着「为什么不选别的」。旧图要照样能对照、播放和导出。 */
export async function olderStory(page:Page, forked:boolean) {
  // 列表和保存滑杆的回执都要换，否则存一次就变回新格式。
  await page.route(/\/nodes\/[^/]+\/figures(\?|\/[^/]+$)/,async route=>{
    const response=await forward(route), data=await response.json();
    for (const {spec} of Array.isArray(data) ? data : [data]) {
      if (!spec?.walk) continue;
      delete spec.walk.brief;
      delete spec.walk.skipped;
      const others=[{label:'移动原点',reason:'移动参照会混入额外位移。'},
        forked?{to:3,reason:'此处比较的是数值变化，还不能只按方向作出结论。'}:{label:'只看零点',reason:'零点本身没有记录运动变化。'},
        {label:'两次相加',reason:'位置相加不能给出这一秒的变化量。'}];
      spec.walk.steps.forEach((step:{reject:object[]},i:number)=>{ step.reject=[others[i]]; });
    }
    await route.fulfill({response,json:data});
  });
  await page.reload();
  const figure=answers(page).last().locator('figure[data-figure-id]');
  await expect(figure.locator('.figure-body').first()).toHaveAttribute('data-ready','true');
  await figure.locator('canvas[role=img]').scrollIntoViewIfNeeded();
}
