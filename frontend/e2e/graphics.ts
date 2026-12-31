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

export async function draw(page:Page,question:string) {
  await send(page,question);
  const answer=answers(page).last();
  await answer.getByRole('button',{name:'图解',exact:true}).click();
  await expect(answer.locator('.studio-page .html-page')).toBeVisible();
  return answer.locator('.studio-page');
}
