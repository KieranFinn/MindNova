import { expect, type Page } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { answers, composer, createRegion, currentTitle, selectTreeNode, send } from './helpers';

export const phrase = '我手头只有一盏小灯和两张纸，怎么验证这个现象？';
export const next = '如果我改变灯和物体的距离，影子的边缘会怎样变化？';
export const question = '我刚刚入门，想学会判断光从哪个方向照过来。';
export const answer = ['先看物体投下的影子，沿着影子反推光来的方向。',
  '保持物体和白纸的位置不动，只移动光源。观察阴影的方向、长度和边缘。',
  '把灯从画面左侧移到右侧，再把灯升高一些。记录哪一项改变了，哪一项不变。',
  '最后分别用哑光和光滑表面做一次对照，检查高光是否也能说明光源的位置。'].join('\n\n');
export const ideas = [
  {title:'投影方向',question:'不移动物体，怎样从影子判断光源在左边还是右边？'},
  {title:'光源高度',question:'保持水平距离相同，灯升高后，影子为什么变短？'},
  {title:'半影与边缘',question:'换成面积更大的光源，阴影边缘为什么会变柔和？'},
  {title:'材质与高光',question:'同一束光照在玻璃和纸上，反光会有什么不同？'},
];
export const related = {title:'把观察用于摄影',question:'如果改成拍人像，怎么通过投影判断布光方式？'};
export const buttons = (page:Page,name:string) => page.getByRole('button',{name,exact:true});
export const branch = (page:Page) => answers(page).first().getByRole('button',{name:'从这里分支'});
export const nodes = (page:Page) => page.locator('.intent-map [data-predicted]');
export const wait = (time:number) => new Promise<void>(ok=>setTimeout(ok,time));
type Call = {role:string;content:string};
type ModelCall = {system:string;messages:Call[]; max?: number};

export async function fixture(page:Page, work:(calls:ModelCall[])=>Promise<void>, options:{
  answer?:string;
  limited?:boolean;
  many?:number; slow?:boolean; broken?:boolean; noChat?:boolean; delayAnswer?:boolean; gate?: (stage:number)=>Promise<void>; fromChat?:boolean;
}={}) {
  const calls:ModelCall[]=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req) raw+=chunk;
    const body=JSON.parse(raw) as {messages:Call[];stream:boolean;max_tokens?: number};
    const system=body.messages[0].content.split('\n')[0];
    calls.push({system,messages:body.messages,max:body.max_tokens});
    let content=options.answer ?? answer;
    if(options.delayAnswer && !system.startsWith('INTENT_')) await wait(1200);
    if(system.startsWith('INTENT_')) {
      const branches=options.many === undefined ? ideas : Array.from({length:options.many},(_,i)=>({
        title:'方向 '+(i+1), question:'请详细讲解第 '+(i+1)+' 个观察角度。',
      }));
      const combined = system==='INTENT_COMBINED_JSON';
      const question = { completion:phrase, title:'单灯投影实验' };
      const complete = combined && options.fromChat ? {completion:next, first:phrase, branches}
        : combined && !options.broken ? {branches, ...question}
        : system==='INTENT_NAME_JSON' ? {completion:'相机的曝光原理'}
        : system==='INTENT_OPENING_JSON' ? {completion:'拍摄夜景时怎样控制曝光？'}
        : system==='INTENT_BRANCHES_JSON' ? {branches}
        : system==='INTENT_CHAT_JSON' ? {completion:options.noChat ? null : next, capsule:related}
        : question;
      content=JSON.stringify(complete);
      await wait(options.slow ? 1300 : 100);
      if (combined && !options.broken && (!options.fromChat || options.gate) && !res.destroyed) {
        expect(body.stream).toBe(true);
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        const delta = (part:string, finish_reason:string|null=null) => res.write('data: '+JSON.stringify({
          id:'sim',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta:{content:part},finish_reason}],
        })+'\n\n');
        if (options.limited) {
          delta(JSON.stringify({ completion:phrase, branches:branches.slice(0,1) }).slice(0,-2)
            + ',{"title":"未完成方向","question":"还没写完', 'length');
        } else if (options.gate) {
          let offset = 0;
          const chunks=[branches[0].question.slice(0,3),branches[0].question+'"',branches[1].title+'"'];
          for (const [index,segment] of chunks.entries()) {
            const end=content.indexOf(segment)+segment.length;
            delta(content.slice(offset,end));
            offset=end;
            await options.gate(index);
            if (res.destroyed) return;
          }
          delta(content.slice(offset),'stop');
        } else {
          const at=content.indexOf('"completion"');
          delta(content.slice(0,at));
          await wait(options.many===1 ? 1150 : 280);
          if (res.destroyed) return;
          delta(content.slice(at),'stop');
        }
        res.end('data: [DONE]\n\n');
        return;
      }
    }
    if (res.destroyed) return;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const limited = options.limited && system==='INTENT_CHAT_JSON';
    const frame = { id:'sim',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,
      delta:{content:limited ? '{"completion":"半截预测' : content},finish_reason:limited ? 'length' : 'stop'}] };
    res.end('data: '+JSON.stringify(frame)+'\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const baseUrl = 'http://127.0.0.1:'+(server.address() as AddressInfo).port+'/v1';
  const change = async (provider:string) => {
    const path='/api/v1/settings/model';
    const before=await (await page.request.get(path+'?includeVersion=true')).json();
    const result=await page.request.put(path,{data:{provider,model:'fixture',baseUrl,expectedVersion:before.version}});
    expect(result.status(),await result.text()).toBe(200);
  };
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.name + ' ' + error.message));
  try {
    await change('openai');
    await page.goto('/');
    await work(calls);
    expect(errors).toEqual([]);
  } finally {
    await change('fake');
    server.closeAllConnections();
    server.close();
  }
}

export const count = (calls:ModelCall[], name:string) => calls.filter(c=>c.system===name).length;

export async function checkRenderedSelection(page: Page) {
  await page.addInitScript(()=>localStorage.setItem('mindnova.intent.mode','branch'));
  const full = ['先看物体的位置。',
    '| 光源 | **位置** | 样本 |\n| --- | --- | --- |\n| 一 | 左侧 | `x > 0` |\n| 二 | 右侧 | [对照](https://example.invalid) |',
    '1. 改变 *高度*\n2. 记录 **光影**\n   - 观察影长',
    '```js\nconst distance = 2;\nif (distance > 0) observe(distance);\n```',
    '逐项观测：' + '观察光源移动后影长的变化。'.repeat(300) + '最后一次对照。'].join('\n\n');
  await fixture(page,async calls=>{
    await createRegion(page,'划词来源核对');
    await send(page,question,'最后一次对照');
    const text = answers(page).last().locator('.markdown');
    const select = async (selector:string) => {
      const block = text.locator(selector).last();
      await block.scrollIntoViewIfNeeded();
      const original=await block.evaluate(el=>{
        const r=document.createRange();
        r.selectNodeContents(el);
        const sel=window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(r);
        return sel.toString().trim();
      });
      await buttons(page,'就这句分支').click();
      return original;
    };
    const cell=text.locator('td').first();
    await cell.evaluate(el=>el.textContent='并不存在的表格内容');
    await select('table');
    await expect(page.locator('.intent-status [role=status]')).toContainText('重新划选');
    await expect(page.locator('.composer-action[data-signal=failed] .prediction-warning')).toBeVisible();
    expect(count(calls,'INTENT_COMBINED_JSON')).toBe(0);
    await buttons(page,'取消分支').click();
    await cell.evaluate(el=>el.textContent='一');
    const input=composer(page);
    for (const selector of ['table','ol','pre','p']) {
      const chosen=await select(selector);
      await expect(input).toHaveAttribute('placeholder',phrase);
      await expect(page.locator('.intent-choices button')).toHaveCount(5);
      await expect(page.locator('.prediction-warning')).toHaveCount(0);
      const payload=JSON.parse(calls.at(-1)!.messages[1].content);
      expect(payload.selection).toBe(chosen);
      if (selector==='p') expect(chosen.length).toBeGreaterThan(3200);
      else await buttons(page,'取消分支').click();
    }
    await input.press('Tab');
    await expect(input).toHaveValue(phrase);
    await input.fill('我想先核对这段很长的观察记录。');
    await page.reload();
    await expect(input).toHaveValue('我想先核对这段很长的观察记录。');
    await expect(page.locator('.intent-choices button')).toHaveCount(0);
    expect(count(calls,'INTENT_COMBINED_JSON')).toBe(4);
    await expect(answers(page)).toHaveCount(1);
  },{answer:full});
}

/** 标题先于内容抵达。模拟用户在收到完整方向前，先改名、只建分支的竞态。 */
export async function checkPendingSelection(page:Page) {
  let release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  try {
    await fixture(page, async calls => {
      const input = composer(page);
      await createRegion(page,'光与影的实验');
      await send(page,question,'先看物体');
      await expect(input).toHaveAttribute('placeholder',next);
      await buttons(page,'忽略').click();
      await branch(page).click();
      await buttons(page,ideas[0].title).click();
      await page.getByLabel('分支标题').fill('手写的标题');
      await buttons(page,'创建分支').click();
      await expect(currentTitle(page)).toHaveText('手写的标题');
      await expect(page.locator('.intent-stream')).toHaveText(ideas[0].question.slice(0,3));
      await input.press('Enter');
      await expect(input).toHaveValue('');
      release();
      await expect(input).toHaveAttribute('placeholder',ideas[0].question);
      await expect(buttons(page,'停止预测')).toHaveCount(0);
      await input.press('Tab');
      await expect(input).toHaveValue(ideas[0].question);
      await expect(answers(page)).toHaveCount(0);
      await selectTreeNode(page,'光与影的实验');
      await page.reload();
      await expect(branch(page)).toBeVisible();
      await expect(input).not.toHaveAttribute('placeholder',next);
      await branch(page).click();
      await expect(nodes(page)).toHaveCount(3);
      await expect(buttons(page,ideas[0].title)).toHaveCount(0);
      expect(count(calls,'INTENT_COMBINED_JSON')).toBe(1);
      expect(count(calls,'INTENT_CHAT_JSON')).toBe(1);
    },{gate:()=>gate});
  } finally { release(); }
}
