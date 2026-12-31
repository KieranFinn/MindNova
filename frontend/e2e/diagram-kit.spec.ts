import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { preview, visibility, drag } from './diagram-preview';

const camera = `
  const cam=MN.camera(cv,v=>{
    const pt=v.project(10,0,0);
    cv.dataset.view=JSON.stringify([v.x,v.y,v.zoom,v.yaw,v.pitch,pt.x]);
  });
`;
test('主题图三维旋转、持续平移、指针锚定、复位和键盘', async ({page})=>{
  const f=await preview(page,camera);
  const stage=f.locator('.mn-stage');
  const view=async()=>JSON.parse((await f.locator('canvas').getAttribute('data-view'))!);
  const first=await view();
  await drag(page,stage);
  const rotated=await view();
  expect(rotated[3]).toBeGreaterThan(0);
  expect(rotated[4]).toBeGreaterThan(0);
  expect(rotated[5]).toBeLessThan(first[5]);
  await page.keyboard.down('Shift');
  await drag(page,stage);
  await page.keyboard.up('Shift');
  expect((await view()).slice(0,5)).toEqual([62,14,1,...rotated.slice(3,5)]);
  const hand=f.getByRole('button',{name:'平移',exact:true});
  await hand.click();
  await drag(page,stage);
  expect((await view()).slice(0,2)).toEqual([124,28]);
  await hand.click();
  await drag(page,stage,'middle');
  expect((await view()).slice(0,2)).toEqual([186,42]);
  await stage.press('Home');
  expect(await view()).toEqual(first);
  await stage.press('Shift+ArrowRight');
  expect((await view())[0]).toBe(20);
  const wheel=(altKey:boolean)=>stage.evaluate((el,altKey)=>{
    const box=el.getBoundingClientRect();
    return el.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,altKey,
      clientX:box.left+box.width/2+30,clientY:box.top+box.height/2,deltaY:-100}));
  },altKey);
  expect(await wheel(false)).toBe(true);
  expect(await wheel(true)).toBe(false);
  const v=await view();
  expect(v[2]).toBeGreaterThan(1);
  expect(v[5]).toBeCloseTo(first[5]+20);
  await stage.dblclick();
  expect(await view()).toEqual(first);
  await visibility(page,true,true);
  await expect.poll(()=>wheel(false)).toBe(false);
  await f.getByRole('button',{name:'复位视角'}).click();
  expect(await view()).toEqual(first);
});

test('主题图旧画布保留拖动处理器，平移与放大不触发原旋转', async ({page})=>{
  const f=await preview(page,`
    let dragging=false,n=0;
    cv.onpointerdown=()=>dragging=true;
    cv.onpointerup=()=>dragging=false;
    cv.onpointermove=()=>{if(dragging)cv.dataset.turn=String(++n)};
    cv.onwheel=e=>e.preventDefault();
    MN.player(3,i=>'步骤'+i);
  `);
  const stage=f.locator('.mn-stage'), cv=f.locator('canvas');
  await drag(page,stage);
  const turns=await cv.getAttribute('data-turn');
  expect(Number(turns)).toBeGreaterThan(0);
  await page.keyboard.down('Alt');
  await drag(page,stage);
  await page.keyboard.up('Alt');
  await expect(cv).toHaveCSS('translate','62px 14px');
  await expect(cv).toHaveAttribute('data-turn',turns!);
  await f.getByRole('button',{name:'放大'}).click();
  await expect(cv).toHaveCSS('scale','1.25');
  await f.getByRole('button',{name:'复位平移和缩放'}).click();
  await expect(cv).toHaveCSS('translate','none');
  await expect(cv).toHaveCSS('scale','none');
  await f.getByRole('button',{name:'下一步'}).click();
  await expect(f.locator('.mn-playbar output')).toHaveText('2 / 3');
});

test('连续时间轴中间帧、暂停、离屏冻结、定位和重播',async({page})=>{
  const f=await preview(page,camera+`
    const ctx=cv.getContext('2d');
    const track=MN.timeline(4,(i,u,t)=>{
      ctx.clearRect(0,0,300,150);
      ctx.fillRect(80*(i+u),0,10,10);
      cv.dataset.t=String(t);
      return '阶段'+i;
    },1000);
  `);
  const cv=f.locator('canvas');
  const read=async()=>Number(await cv.getAttribute('data-t'));
  const play=f.locator('.mn-go');
  await play.click();
  await expect.poll(read).toBeGreaterThan(.08);
  await play.click();
  const t=await read();
  expect(t).toBeLessThan(1);
  await page.waitForTimeout(100);
  expect(await read()).toEqual(t);
  const seek=async(t:number)=>f.getByRole('slider').evaluate((el:HTMLInputElement,t)=>{
    el.value=String(t);el.dispatchEvent(new Event('input'));
  },t);
  await seek(1.5);
  expect(await read()).toBeCloseTo(1.5);
  expect(await cv.evaluate((c:HTMLCanvasElement)=>c.getContext('2d')!.getImageData(121,1,1,1).data[3])).toBe(255);
  await f.getByRole('button',{name:'上一步'}).click();
  expect(await read()).toEqual(1);
  await play.click();
  await visibility(page,false);
  await expect(f.locator('html')).toHaveAttribute('data-mn-paused','');
  const frozen=await read();
  await page.waitForTimeout(180);
  expect(await read()).toEqual(frozen);
  await visibility(page,true);
  await expect.poll(read).toBeGreaterThan(frozen);
  await seek(2.9);
  await f.getByLabel('播放方式').selectOption('once');
  await play.click();
  await expect(play).toHaveAttribute('aria-label','重新播放');
  expect(await read()).toBe(3);
  await play.click();
  await expect.poll(read).toBeLessThan(1);
});

test('默认全程循环，单段复看可重新定位，旧播放器也能循环',async({page})=>{
  const f=await preview(page,`
    const log=[];
    const render=i=>{if(log.at(-1)!==i)log.push(i);cv.dataset.log=log.join('')};
    MN.timeline(4,render,200);
    const old=document.body.appendChild(document.createElement('button'));
    old.textContent='旧播放器';
    old.onclick=()=>{log.length=0;MN.player(2,render,180)};
  `);
  const play=f.locator('.mn-go'), mode=f.getByLabel('播放方式'), cv=f.locator('canvas');
  await expect(mode).toHaveValue('all');
  await play.click();
  await expect(cv).toHaveAttribute('data-log',/^01230/);
  await expect(play).toHaveAttribute('aria-label','暂停');
  await play.click();
  await mode.selectOption('segment');
  await f.getByRole('slider').evaluate((el:HTMLInputElement)=>{
    el.value='1.4';el.dispatchEvent(new Event('input'));
  });
  const prefix=await cv.getAttribute('data-log');
  await play.click();
  await expect(cv).toHaveAttribute('data-log',new RegExp('^'+prefix+'2121'));
  await play.click();
  await f.getByRole('button',{name:'下一步'}).click();
  await expect(play).toHaveAttribute('aria-label',/播放/);
  await f.getByRole('button',{name:'旧播放器'}).click();
  await expect(mode.locator('option')).toHaveCount(2);
  await play.click();
  await expect(cv).toHaveAttribute('data-log',/^0101/);
});

test('镜头按讲解聚焦，手动接管后不抢回，播放条紧贴画布',async({page})=>{
  const f=await preview(page,`
    cv.removeAttribute('style');
    const camera=MN.camera(cv,v=>{
      cv.width=v.width*2; cv.height=v.height*2;
      cv.dataset.test=JSON.stringify([v.project(80,0,0).x,v.zoom]);
    },{worldWidth:620,shots:[{at:0,target:[0,0,0]},{at:1,target:[80,0,0],zoom:2},{at:2,target:[0,0,0]}]});
    const para=document.createElement('p');
    para.textContent='说明'.repeat(260);
    document.getElementById('mn-player').before(para);
    MN.timeline(3,()=>camera.redraw());
  `);
  const canvas=f.locator('canvas');
  const pose=async()=>JSON.parse((await canvas.getAttribute('data-test'))!);
  const seek=(t:number)=>f.getByRole('slider').evaluate((el:HTMLInputElement,t)=>{
    el.value=String(t);el.dispatchEvent(new Event('input'));
  },t);
  expect(await pose()).toEqual([390,1]);
  await seek(.5);
  expect(await pose()).toEqual([370,1.5]);
  await seek(1);
  expect(await pose()).toEqual([310,2]);
  await drag(page,f.locator('.mn-stage'),'middle');
  const manual=await pose();
  await seek(2);
  expect(await pose()).toEqual(manual);
  const follow=f.getByRole('button',{name:'跟随讲解'});
  await expect(follow).toHaveAttribute('aria-pressed','false');
  await follow.click();
  expect(await pose()).toEqual([390,1]);
  const box=(await canvas.boundingBox())!, bar=(await f.locator('.mn-playbar').boundingBox())!;
  expect(box.height).toBe(360);
  expect(bar.y-box.y-box.height).toBeLessThanOrEqual(4);
  expect(bar.height).toBeLessThanOrEqual(44);
  await expect(f.locator('html')).toHaveCSS('overflow','clip');
});

test('含图例的旧 SVG 播放条在图下，滑块和工具栏不撑宽文档',async({page})=>{
  const f=await preview(page,`
    cv.outerHTML='<svg viewBox="0 0 600 240" style="display:block;width:100%"></svg><div>图例</div>';
    const sliders=document.createElement('div');
    sliders.innerHTML='<input type="range" style="width:100%">';
    sliders.style.height='800px';
    document.getElementById('mn-player').before(sliders);
    MN.player(3,i=>'讲解'+i);
  `);
  const svg=(await f.locator('.mn-stage > svg').boundingBox())!;
  const bar=(await f.locator('.mn-playbar').boundingBox())!;
  expect(bar.y-svg.y-svg.height).toBeLessThanOrEqual(4);
  expect(await f.locator('body').evaluate(b=>b.scrollWidth-innerWidth)).toBe(0);
});

test('新手讲解与画面相邻，定位随进度和缩放移动且不截获手势',async({page})=>{
  const f=await preview(page,`
    MN.timeline(3,(i,u,t)=>i===2 ? {look:'结束',why:'<img src=x>',at:[1.5,0]}
      : {look:'看小球',why:'斜坡有高低，小球会向低处滚。',at:[.25+t*.25,.5]});
  `);
  const guide=f.locator('.mn-guide'), pin=f.locator('.mn-guide-pin'), canvas=f.locator('canvas');
  await expect(guide).toHaveCount(1);
  await expect(guide).toContainText('斜坡');
  await expect(pin).toBeVisible();
  await expect(pin).toHaveCSS('pointer-events','none');
  expect(await guide.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(17);
  const check=async(fraction:number)=>{
    const b=(await canvas.boundingBox())!, top=(await guide.boundingBox())!;
    expect(Math.abs(top.y+top.height-b.y)).toBeLessThan(2);
    const mark=(await pin.boundingBox())!;
    expect(Math.abs(mark.x+mark.width/2-b.x-b.width*fraction)).toBeLessThan(2);
    expect(Math.abs(mark.y+mark.height/2-b.y-b.height*.5)).toBeLessThan(2);
  };
  await check(.25);
  await f.getByRole('button',{name:'下一步'}).click();
  await check(.5);
  await page.locator('iframe').evaluate(el=>{el.style.width='344px'});
  await expect.poll(()=>canvas.evaluate(c=>c.clientWidth)).toBe(344);
  await check(.5);
  await f.getByRole('button',{name:'下一步'}).click();
  await expect(pin).toBeHidden();
  await expect(guide).toContainText('<img src=x>');
  await expect(guide.locator('img')).toHaveCount(0);
  await expect(f.locator('body').evaluate(b=>b.scrollWidth)).resolves.toBeLessThanOrEqual(344);
});

test('旧快排图折叠重复的原话，切换动作后保留原文并解释相等的数',async({page})=>{
  const kit=await readFile('src/features/interactive/studio/plot.js','utf8');
  const f=await preview(page,`Studio.plot({steps:2,draw(ctx,w,h,t){
    const raw=t===0?'比较 6 与 pivot 4：>，留在右侧。':'比较 4 与 pivot 4：≤，准备放入左侧区域。';
    ctx.beginPath();ctx.rect(5,h-32,w-10,28);ctx.fill();ctx.textAlign='left';
    ctx.fillText(t===2?'另一条独立说明':raw,14,h-12);return raw;
  }})`,kit);
  await expect(f.locator('.mn-guide')).toContainText('先用 4');
  await expect(f.locator('canvas')).not.toHaveCSS('clip-path','none');
  const detail=f.locator('.mn-guide-details');
  await expect(detail.locator('div')).toBeHidden();
  await detail.locator('summary').click();
  await expect(detail.locator('div')).toContainText('比较 6');
  await f.getByLabel('下一步').click();
  await expect(f.locator('.mn-guide')).toContainText('相等');
  await expect(detail.locator('div')).toContainText('比较 4');
  await f.getByLabel('下一步').click();
  await expect(f.locator('canvas')).toHaveCSS('clip-path','none');
  await expect(f.locator('.mn-guide')).toContainText('从小到大排好了');
});

test('旧排水图随当前短标签定位，末帧空说明仍能看到结论，倒拖回到开场',async({page})=>{
  const f=await preview(page,`
    document.title='马桶到污水处理厂';
    const cam=MN.camera(cv,v=>{
      v.ctx.clearRect(0,0,v.width,v.height);
      v.ctx.fillText('虹吸',60,80);
      v.ctx.fillText('水封',305,100);
    },{mode:'2d'});
    MN.timeline(3,i=>{cam.redraw();return ['水箱水冲入弯道产生虹吸','弯管内的水叫水封',''][i]});
  `);
  const guide=f.locator('.mn-guide'), pin=f.locator('.mn-guide-label');
  await expect(guide).toContainText('在哪里变干净');
  await expect(pin).toBeVisible();
  const x=(await pin.boundingBox())!.x;
  await f.getByLabel('下一步').click();
  await expect(guide).toContainText('臭气');
  await expect.poll(async()=> (await pin.boundingBox())!.x).toBeGreaterThan(x+200);
  await f.getByLabel('下一步').click();
  await expect(guide).toContainText('达标');
  await expect(pin).toBeHidden();
  await f.getByLabel('上一步').click();
  await f.getByLabel('上一步').click();
  await expect(guide).toContainText('在哪里变干净');
});

test('开场和动作共用一处文字，定位取绘制时的实际旋转和平移',async({page})=>{
  const kit=await readFile('src/features/interactive/studio/plot.js','utf8');
  const f=await preview(page,`
    const p=document.createElement('p');p.className='intro';p.textContent='补充说明';document.querySelector('main').append(p);
    Studio.plot({steps:2,height:240,intro:{look:'为什么会动？',why:'推一下就可以看到变化。'},
      draw(ctx,w,h,t){
        ctx.translate(100+50*t,90);ctx.rotate(Math.PI/2);
        ctx.fillRect(15,-5,10,10);
        if(t<2) MN.focus(ctx,20,0);
        return {look:'看方块',why:'方块沿直线向右移动。'};
      }})`,kit);
  const g=f.locator('.mn-guide'), pin=f.locator('.mn-guide-pin');
  await expect(g).toContainText('为什么会动');
  await expect(f.locator('.intro')).toBeHidden();
  const b=(await f.locator('canvas').boundingBox())!;
  const point=async()=>{
    const box=(await pin.boundingBox())!;
    return [Math.round(box.x+10-b.x),Math.round(box.y+10-b.y)];
  };
  expect(await point()).toEqual([100,110]);
  await f.getByLabel('下一步').click();
  await expect(g).toContainText('沿直线');
  expect(await point()).toEqual([150,110]);
  await f.getByLabel('下一步').click();
  await expect(pin).toBeHidden();
});
