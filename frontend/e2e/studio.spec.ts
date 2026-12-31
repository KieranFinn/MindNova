import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { studioLibrary } from '../scripts/figureBundles.mjs';
import { preview, drag } from './diagram-preview';

test('新架构二维图无三维库也能拖动到任意时刻', async ({page})=>{
  const kit=await readFile('src/features/interactive/studio/plot.js','utf8');
  const frame=await preview(page,`Studio.plot({steps:3,draw(ctx,w,h,t,c){
    ctx.fillStyle=c.accent;ctx.fillRect(w*t/4,0,20,20);
    return typeof Studio.scene+' '+t.toFixed(2)
  }})`,kit);
  await frame.locator('.mn-playbar input').evaluate((el:HTMLInputElement)=>{
    el.value='1.35';el.dispatchEvent(new Event('input'));
  });
  await expect(frame.locator('#mn-player')).toContainText('undefined 1.35');
});

test('新架构三维场景可复用，模型传入几何、镜头和连续运动',async({page})=>{
  const frame=await preview(page,`let p; Studio.scene({chapters:['靠近','接触'],init(s){
    p=s.ball(-2,0,0,.7,0xe4ae61);s.box(2,0,0,1,2,1,0x537fab)
  },update(t,s,i){p.position.x=-2+t*2;s.label('物体',[p.position.x,0,0]);return t===0?'位置 -2.00':{look:'看小球',why:'位置 '+p.position.x.toFixed(2),at:[p.position.x,0,0]}}})`,
    await studioLibrary());
  await expect(frame.locator('#explain')).toContainText('位置 -2.00');
  await frame.locator('.mn-playbar input').evaluate((el:HTMLInputElement)=>{
    el.value='1.35';el.dispatchEvent(new Event('input'));
  });
  await expect(frame.locator('#explain')).toContainText('位置 0.70');
  await expect(frame.locator('#explain .mn-guide-pin')).toBeVisible();
  await frame.locator('#pan').click();
  await drag(page,frame.locator('#world'));
  await expect(frame.locator('#follow')).toHaveAttribute('aria-pressed','false');
  await frame.locator('#follow').click();
  await expect(frame.locator('#follow')).toHaveAttribute('aria-pressed','true');
});

test('盾构工况共用测点读数，切换和窄屏都保留播放器',async({page})=>{
  const frame=await preview(page,'Studio.shield({pressure:165,captions:["测点说明"]})',await studioLibrary());
  await expect(frame.locator('#explain')).toContainText('测点说明');
  await frame.locator('#even').click();
  await expect(frame.locator('#explain')).not.toContainText('测点说明');
  await expect(frame.locator('.big')).toContainText('165');
  await frame.locator('#loss').click();
  await frame.getByLabel('播放速度').selectOption('2');
  await frame.locator('.mn-go').click();
  await expect.poll(()=>frame.locator('.mn-playbar input').inputValue().then(Number)).toBeGreaterThan(0.01);
  await frame.locator('.mn-go').click();
  await page.locator('iframe').evaluate(el=>{el.style.width='350px'});
  await expect.poll(()=>frame.locator('body').evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(351);
  await expect(frame.locator('.big')).toContainText('165');
  await expect(frame.locator('.mn-playbar')).toBeVisible();
});

test('二维主题图按实际尺寸绘制，兼容未初始化的旧画布和自己管理像素的脚本',async({page})=>{
  const frame=await preview(page,`
    const cam=MN.camera(cv,v=>{
      const ctx=v.ctx||cv.getContext('2d');
      ctx.fillRect(v.width-10,v.height-10,10,10);
      cv.dataset.ready=v.width;
    },{mode:'2d'});
    const own=document.createElement('canvas');
    own.width=360;own.height=160;
    cv.parentElement.after(own);
    MN.camera(own,()=>{},{mode:'2d'});
  `);
  const cv=frame.locator('canvas').first();
  const edge=()=>cv.evaluate((c:HTMLCanvasElement)=>{
    const px=Math.round(c.clientWidth*devicePixelRatio);
    const py=Math.round(c.clientHeight*devicePixelRatio);
    return c.width===px && c.height===py && c.getContext('2d')!.getImageData(px-2,py-2,1,1).data[3]===255;
  });
  await expect.poll(edge).toBe(true);
  await page.locator('iframe').evaluate(el=>{el.style.width='393px'});
  await expect(cv).toHaveAttribute('data-ready','393');
  await expect.poll(edge).toBe(true);
  await expect(frame.locator('canvas').last()).toHaveAttribute('width','360');
});

test('自动节奏按事件类型、重复和距离分配，倍速切换不改位置与时间',async({page})=>{
  const frame=await preview(page,`
    const plan=MN.sequence();
    plan.compare(3,1);plan.compare(2,1);plan.compare(4,1);plan.compare(3,3);
    plan.swap(0,1);plan.swap(0,5);plan.focus();plan.explain('观察关键变化');plan.conclusion();
    let elapsed=0;
    const track=MN.timeline(plan.actions.length+1,(i,u,t,sec)=>{elapsed=sec},plan);
    const times=[0];
    for(let j=1;j<=plan.actions.length;j++){track.seek(j);times.push(elapsed*1000)}
    cv.dataset.ms=JSON.stringify(times.slice(1).map((n,i)=>Math.round(n-times[i])));
    track.seek(2.5);
  `);
  const lengths=JSON.parse((await frame.locator('canvas').getAttribute('data-ms'))!);
  expect(lengths[2]).toBeLessThan(lengths[0]);
  expect(lengths[3]).toBeGreaterThan(lengths[0]);
  expect(lengths[5]).toBeGreaterThan(lengths[4]);
  expect(lengths[7]).toBeGreaterThan(lengths[6]);
  const rate=frame.getByLabel('播放速度'), rhythm=frame.getByRole('button',{name:'自动节奏'});
  await expect(rate.locator('option')).toHaveCount(5);
  await rate.selectOption('4');
  await rhythm.click();
  await expect(rhythm).toHaveAttribute('aria-pressed','false');
  await expect(frame.getByRole('slider')).toHaveValue('2.5');
  await rhythm.click();
  await frame.locator('.mn-go').click();
  await expect.poll(()=>frame.getByRole('slider').inputValue().then(Number)).toBeGreaterThan(3);
  await frame.locator('.mn-go').click();
  await page.locator('iframe').evaluate(el=>{el.style.width='320px'});
  await expect.poll(()=>frame.locator('body').evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(320);
});

test('旧版快排整场误填单段，明确的每段时长和整场时长独立处理',async({page})=>{
  const kit=await readFile('src/features/interactive/studio/plot.js','utf8');
  const frame=await preview(page,`
    const fixed=MN.timeline(25,()=>{},{stepMs:21600}).durationMs;
    const total=MN.timeline(25,()=>{},{totalMs:21600}).durationMs;
    const track=Studio.plot({steps:24,ms:21600,draw(ctx,w,h,t,c,seconds){
      ctx.canvas.dataset.t=String(seconds);
    }});
    const cv=document.querySelector('canvas');
    cv.dataset.ms=[fixed,total,Math.round(track.durationMs)].join(',');
    track.seek(24);
  `,kit);
  const cv=frame.locator('canvas');
  await expect(cv).toHaveAttribute('data-ms','518400,21600,21600');
  expect(Number(await cv.getAttribute('data-t'))).toBeCloseTo(21.6);
  await frame.getByLabel('播放速度').selectOption('4');
  await frame.locator('.mn-go').click();
  await expect.poll(()=>frame.getByRole('slider').inputValue().then(Number)).toBeLessThan(6);
});

test('新架构快排改数列、切换基准、校验、反拖和复位都共用一个播放器',async({page})=>{
  const lib=(await Promise.all(['plot','quickSort'].map(n=>readFile('src/features/interactive/studio/'+n+'.js','utf8')))).join('\n');
  const f=await preview(page,"Studio.quickSort({values:[8,3,7,1,9,3,2],pivot:'last'})",lib);
  const list=f.getByLabel('初始数列'), mode=f.getByLabel('基准'), bar=f.locator('.mn-playbar input'), cv=f.locator('canvas');
  const pos=(n:number)=>bar.evaluate((e:HTMLInputElement,t)=>{e.value=String(t);e.dispatchEvent(new Event('input'));},n);
  await expect(f.locator('.mn-guide')).toContainText('最右边的 2');
  const initial=await bar.getAttribute('max');
  await pos(999);
  await expect(cv).toHaveAttribute('aria-label',/已排好 1、2、3F、3B、7、8、9。比较 12 次，交换 6 次/);
  await f.getByLabel('播放速度').selectOption('2');
  await f.getByLabel('播放方式').selectOption('once');
  await list.fill('5, 3, 8, 2，1，7，11，128');
  await mode.selectOption('first');
  await f.getByText('重排演示',{exact:true}).click();
  await expect(f.locator('.mn-guide')).toContainText('最左边的 5');
  await expect(bar).toHaveValue('0');
  expect(await bar.getAttribute('max')).not.toBe(initial);
  await expect(f.getByLabel('播放速度')).toHaveValue('2');
  await expect(f.getByLabel('播放方式')).toHaveValue('once');
  await pos(999);
  await expect(cv).toHaveAttribute('aria-label',/已排好 1、2、3、5、7、8、11、128。比较 14 次，交换 13 次/);
  await pos(0);
  await expect(cv).toHaveAttribute('aria-label',/当前顺序 5、3、8、2、1、7、11、128/);
  await list.fill('1,2,,5');
  await list.press('Enter');
  await expect(f.getByRole('alert')).toContainText('整数');
  await expect(cv).toHaveAttribute('aria-label',/当前顺序 5、3、8、2、1、7、11、128/);
  await list.fill('-4 -4 2');
  await list.press('Enter');
  await pos(999);
  await expect(cv).toHaveAttribute('aria-label',/已排好 -4[A-B]、-4[A-B]、2/);
  await f.getByRole('button',{name:'重置',exact:true}).click();
  await expect(list).toHaveValue('8, 3, 7, 1, 9, 3, 2');
  await expect(mode).toHaveValue('last');
  await expect(bar).toHaveAttribute('max',initial!);
  await expect(f.locator('.mn-transport,.mn-guide,.mn-camera')).toHaveCount(3);
  await page.locator('iframe').evaluate(el=>{el.style.width='344px'});
  await expect.poll(()=>f.locator('body').evaluate(b=>b.scrollWidth)).toBeLessThanOrEqual(344);
});

test('新架构自绘二维图可声明数值字段重算，旧快排图例可直接升级',async({page})=>{
  const lib=(await Promise.all(['plot','quickSort'].map(n=>readFile('src/features/interactive/studio/'+n+'.js','utf8')))).join('\n');
  const f=await preview(page,`
    const track=Studio.plot({fields:[{key:'a',label:'距离',value:2,min:1,max:5}],build({a}){
      return {steps:a,draw(ctx,w,h,t){return {look:'走了 '+t,why:'总距离 '+a}}};
    }});
    document.addEventListener('dblclick',()=>track.seek(3));
  `,lib);
  await f.getByLabel('距离').fill('4');
  await f.getByText('重新演示').click();
  await expect(f.locator('.mn-guide')).toContainText('总距离 4');
  await f.locator('body').evaluate(b=>b.dispatchEvent(new Event('dblclick',{bubbles:true})));
  await expect(f.locator('.mn-guide')).toContainText('走了 3');
  await page.locator('iframe').evaluate(el=>el.remove());
  const legacy=await preview(page,`
    const host=document.querySelector('main');
    const note=document.createElement('div'),code=document.createElement('div');
    note.className='note';code.className='code';note.textContent='选区间末元素作 pivot';
    const values=document.createElement('b');values.textContent='[9,2,5,1]';note.append(values);
    code.textContent='分区不变量：左区 ≤ pivot';host.append(note,code);
    Studio.plot({steps:3,draw(){return '旧图'}})
  `,lib);
  await expect(legacy.getByLabel('初始数列')).toHaveValue('9, 2, 5, 1');
  await expect(legacy.locator('.mn-guide')).toContainText('最右边的 1');
});

test('Studio 预测按输入重算，记录可恢复原参数和进度', async ({page})=>{
  const lib=(await Promise.all(['plot','quickSort'].map(n=>readFile('src/features/interactive/studio/'+n+'.js','utf8')))).join('\n');
  await page.evaluate(()=>window.addEventListener('message',e=>{
    if (e.source===(document.querySelector('#test-diagram') as HTMLIFrameElement)?.contentWindow &&
        e.data?.channel==='mindnova-lesson') document.body.dataset.snapshot=JSON.stringify(e.data);
  }));
  const f=await preview(page,"Studio.quickSort({values:[8,3,1],pivot:'last'})",lib);
  const get=()=>page.evaluate(()=>JSON.parse(document.body.dataset.snapshot||'{}'));
  await expect.poll(async()=> (await get()).quiz?.correct).toBe(1);
  const point=await get();
  const list=f.getByLabel('初始数列');
  await list.fill('1, 2, 8');
  await f.getByText('重排演示').click();
  await expect.poll(async()=> (await get()).quiz?.correct).toBe(0);
  const seek=(key:string)=>page.locator('#test-diagram').evaluate((el:HTMLIFrameElement,data)=>{
    el.contentWindow!.postMessage(data,'*');
  },{channel:'mindnova-lesson-control',key,action:'seek',position:1.5,fields:point.fields});
  await seek('other');
  await expect(list).toHaveValue('1, 2, 8');
  await seek('rcdoc');
  await expect(list).toHaveValue(point.fields[0]);
  await expect.poll(async()=> (await get()).position).toBe(1.5);
  await expect(f.locator('.mn-playbar')).toHaveCount(1);
});

test('自动播放按可见讲解留白，重复数字不重读，结论读完再循环',async({page})=>{
  await page.clock.install({time:new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  const f=await preview(page,`
    const rows=['短句','这里有一段较长的讲解，先看清楚这个步骤发生了什么，再看接下来的变化。','比较 3 和 5','比较 4 和 5','演示结束了。先想一想，为什么这些数会按从小到大的顺序排列？'];
    const track=MN.timeline(5,(i,u,t,seconds)=>{
      cv.dataset.scene=String(seconds);
      return {look:rows[i]};
    },{stepMs:300});
    cv.dataset.duration=String(track.durationMs);
  `);
  const cv=f.locator('canvas'), progress=f.locator('.mn-playbar input');
  const read=async()=>Number(await progress.inputValue());
  await expect(cv).toHaveAttribute('data-duration','1200');
  await f.locator('.mn-go').evaluate((el:HTMLButtonElement)=>el.click());
  await page.clock.runFor(1000);
  const paused=await read();
  expect(paused).toBeGreaterThan(.99);
  await page.clock.runFor(350);
  expect(await read()).toEqual(paused);
  await page.clock.runFor(3300);
  expect(await read()).toBeGreaterThan(1);
  expect(await read()).toBeLessThan(2);
  await expect(f.locator('.mn-guide')).toContainText('较长的讲解');
  await page.clock.runFor(4200);
  expect(Math.floor(await read())).toBe(2);
  await page.clock.runFor(1750);
  expect(Math.floor(await read())).toBe(3);
  await page.clock.runFor(1700);
  expect(await read()).toBe(4);
  await expect(cv).toHaveAttribute('data-scene','1.2');
  await page.clock.runFor(2000);
  expect(await read()).toBe(4);
  await page.clock.runFor(3550);
  expect(await read()).toBeLessThan(1);
});

test('开场与正文都能读，实时读数不会卡住位置，匀速可跳过阅读等待',async({page})=>{
  await page.clock.install({time:new Date('2026-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-01-01T00:00:01Z'));
  const f=await preview(page,`
    MN.timeline(3,(i,u,t)=>({look:i?'结束':'移动了 '+t.toFixed(2)+' 米'}),{
      stepMs:300,intro:{look:'怎样读懂这幅图？',why:'先找到正在移动的小球。'}
    });
  `);
  const progress=f.locator('.mn-playbar input');
  const read=async()=>Number(await progress.inputValue());
  await f.locator('.mn-go').evaluate((el:HTMLButtonElement)=>el.click());
  await page.clock.runFor(1300);
  await expect(f.locator('.mn-guide')).toContainText('怎样读懂');
  await page.clock.runFor(3000);
  await expect(f.locator('.mn-guide')).toContainText('移动了');
  await page.clock.runFor(2200);
  expect(Math.floor(await read())).toBe(1);
  const pos=await read();
  await f.locator('.mn-rhythm').evaluate((el:HTMLButtonElement)=>el.click());
  expect(await read()).toEqual(pos);
  await page.clock.runFor(400);
  expect(await read()).toBe(2);
});
