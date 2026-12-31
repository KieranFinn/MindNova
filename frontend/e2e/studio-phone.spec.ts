import { test, expect, type Page, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { studioLibrary } from '../scripts/figureBundles.mjs';
import { preview } from './diagram-preview';

test.use({viewport:{width:810,height:730},hasTouch:true, deviceScaleFactor:2.75, userAgent:'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/137 Mobile'});
test.beforeEach(async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator,'hardwareConcurrency',{value:4});
    if (window===window.top) return;
    window.addEventListener('error',e=>{
      document.documentElement.dataset.testError=String(e.message || '加载失败');
    });
  });
});

async function size(page:Page,w:number,h:number,full=false) {
  await page.locator('#test-diagram').evaluate((node:HTMLIFrameElement,{w,h,full})=>{
    node.style.width=w+'px';
    node.style.height=h+'px';
    node.contentWindow!.postMessage({channel:'mindnova-visibility',key:'rcdoc',expanded:full,fullscreen:full,visible:true},'*');
  },{w,h,full});
}
async function gesture(page:Page,canvas:Locator,zoom:number,dx:number,dy:number) {
  const box=await canvas.boundingBox();
  if(!box)throw Error('没有画布');
  const c=await page.context().newCDPSession(page);
  const points=(u:number)=>[-1,1].map((sign,id)=>({id:id+1,
    x:Math.round(box.x+box.width*.5+sign*38*(1+u*(zoom-1))+u*dx),
    y:Math.round(box.y+box.height*.5+dy*u)}));
  await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(0)});
  for(let i=1;i<=8;i++) await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(i/8)});
  await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await c.detach();
}
const plot = `Studio.plot({steps:3,height:312,draw(ctx,w,h,t,c){
  ctx.fillStyle=c.accent;ctx.fillRect(w/2-12,h/2-12,24,24);MN.focus(ctx,w/2,h/2);
  return {look:'方块怎样沿着轨道移动？',why:'把手指放在方块附近，观察它和中心标记的距离如何改变。'}
}})`;

test('安卓二维图双指同向平移、围绕中点缩放，切换横屏保留进度和位置',async({page})=>{
  const f=await preview(page,plot,await readFile('src/features/interactive/studio/plot.js','utf8'));
  await size(page,312,720);
  const cv=f.locator('canvas'), bar=f.locator('.mn-transport'), stage=f.locator('.mn-stage');
  await expect(stage).toHaveAttribute('data-mn-drag','native');
  await expect.poll(()=>cv.evaluate((n:HTMLCanvasElement)=>n.width)).toBe(468);
  await expect.poll(()=>f.locator('body').evaluate(b=>b.scrollWidth)).toBe(312);
  expect((await f.locator('.mn-go').boundingBox())!.height).toBeGreaterThanOrEqual(40);
  await gesture(page,cv,1,34,-20);
  await expect.poll(()=>cv.evaluate(c=>c.style.translate)).toBe('34px -20px');
  await gesture(page,stage,1.5,0,0);
  await expect(f.locator('.mn-zoom')).toHaveText('150%');
  await expect.poll(()=>cv.evaluate(c=>parseFloat(c.style.translate))).toBeCloseTo(51,0);
  await f.getByRole('button',{name:'下一步'}).click();
  await size(page,742,292,true);
  await expect.poll(async()=> (await stage.boundingBox())!.width).toBeLessThan(560);
  await expect(f.getByLabel('演示进度')).toHaveValue('1');
  await expect(f.locator('.mn-zoom')).toHaveText('150%');
  const s=(await stage.boundingBox())!,g=(await f.locator('.mn-guide').boundingBox())!,b=(await bar.boundingBox())!;
  expect(g.x).toBeGreaterThanOrEqual(s.x+s.width);
  expect(s.height).toBeGreaterThan(188);
  expect(b.y+b.height-s.y).toBeLessThanOrEqual(293);
  await f.getByRole('button',{name:'复位平移和缩放'}).click();
  await expect(f.locator('.mn-zoom')).toHaveText('100%');
  await size(page,312,720);
  await expect.poll(()=>cv.evaluate(c=>c.clientHeight)).toBe(312);
  expect(await f.locator('html').getAttribute('data-test-error')).toBeNull();
  await expect(f.getByLabel('演示进度')).toHaveValue('1');
});

test('安卓三维图双指缩放平移，精简渲染保留清晰标注，横屏后可恢复跟随',async({page})=>{
  const f=await preview(page,`Studio.scene({chapters:['观察','对比'],intro:{look:'看清楚球的位置',why:'注意球与标记的距离。'},
    init(s){s.ball(0,0,0,.5,0x55bb99)},update(t,s,i){return {look:'小球',why:'球心的位置',at:[1,0,0]}}})`,await studioLibrary());
  await size(page,374,645,true);
  await expect(f.locator('#world')).toBeVisible();
  await size(page,780,318,true);
  const cv=f.locator('#world'), overlay=f.locator('#overlay'), pin=f.locator('.mn-guide-pin');
  await expect.poll(()=>cv.evaluate(c=>c.clientWidth)).toBeLessThan(580);
  await expect.poll(()=>cv.evaluate((c:HTMLCanvasElement)=>c.width/c.clientWidth)).toBeCloseTo(1.5,1);
  expect(await overlay.evaluate((c:HTMLCanvasElement)=>c.width/c.clientWidth)).toBeCloseTo(2,1);
  await f.getByLabel('下一步').click();
  await expect(pin).toBeVisible();
  const x=async()=> (await pin.boundingBox())!.x;
  const initial=await x();
  await gesture(page,cv,1,32,0);
  await expect(f.locator('#follow')).toHaveAttribute('aria-pressed','false');
  await expect.poll(x).toBeGreaterThan(initial+18);
  await f.locator('#follow').click();
  await expect.poll(x).toBeCloseTo(initial,0);
  await gesture(page,cv,1.7,0,0);
  await expect.poll(x).toBeGreaterThan(initial+4);
  await f.locator('#follow').click();
  await expect.poll(x).toBeCloseTo(initial,0);
  await expect.poll(()=>f.locator('.mn-transport').evaluate(b=>b.getBoundingClientRect().bottom)).toBeLessThanOrEqual(319);
  expect(await f.locator('html').getAttribute('data-test-error')).toBeNull();
});

test('两指先后松开或系统取消手势时不跳动，下一次单指仍能操作',async({page})=>{
  const f=await preview(page,plot,await readFile('src/features/interactive/studio/plot.js','utf8'));
  await size(page,282,730);
  await expect.poll(()=>f.locator('body').evaluate(n=>n.scrollWidth)).toBe(282);
  const guide=f.locator('.mn-guide');
  expect(await guide.evaluate(el=>{
    const box=el.getBoundingClientRect();
    return [...el.querySelectorAll('strong,span')].every(node=>{
      const r=node.getBoundingClientRect();
      return r.left>=box.left-1 && r.right<=box.right+1 && r.top>=box.top-1 && r.bottom<=box.bottom+1;
    });
  })).toBe(true);
  await f.getByRole('button',{name:'平移',exact:true}).click();
  const states=await f.locator('.mn-stage').evaluate(stage=>{
    const cv=stage.querySelector('canvas')!;
    function touch(type:string,id:number,x:number){
      stage.dispatchEvent(new PointerEvent(type,{pointerType:'touch',pointerId:id,clientX:x,clientY:214,
        button:0,buttons:1,bubbles:true,cancelable:true,isPrimary:id===1}));
    }
    touch('pointerdown',1,42); touch('pointerdown',2,114);
    touch('pointermove',1,60); touch('pointermove',2,132);
    touch('pointerup',2,132);
    const together=cv.style.translate;
    touch('pointermove',1,101);
    const residual=cv.style.translate;
    touch('pointercancel',1,101);
    touch('pointerdown',1,60); touch('pointermove',1,80); touch('pointerup',1,80);
    return [together,residual,cv.style.translate,stage.hasAttribute('data-mn-dragging')];
  });
  expect(states).toEqual(['18px','18px','38px',false]);
});
