import { test, expect, type Page } from '@playwright/test';
import { androidChannel } from './androidChannel';
import { answers, composer, createRegion, openRegions } from './helpers';
import { awake, canvas, header, settled } from './companionPage';

test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'no-preference'});

const rail=(page:Page)=>page.locator('.left-sidebar .brand-row .companion');
const closeRail=(page:Page)=>page.locator('.left-sidebar .drawer-close').tap();

test('安卓区域栏和对话用同一标志，连点唤醒，重开和冷启动再变身',async({page})=>{
  await androidChannel(page);
  await page.goto('/');
  await createRegion(page,'小行星');
  const main=header(page), side=rail(page);
  await openRegions(page);
  await expect(side).toBeVisible();
  for (const at of [main,side]) {
    await expect(at.locator('.emblem-ball')).toHaveCount(1);
    await expect(at.locator('.companion-mark')).toHaveCSS('width','44px');
  }
  await expect(canvas(page)).toHaveCount(0);
  const mark=side.locator('.companion-mark');
  // 第一击等抽屉滑到位，随后在同一个屏幕坐标连点。
  await mark.tap();
  const box=(await side.boundingBox())!;
  for (let i=1;i<10;i++) await page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2);
  await settled(side);
  await expect(side.getByRole('button',{name:/戳一戳桌宠/})).toBeVisible();
  const first=await canvas(side).elementHandle();
  await closeRail(page);
  await settled(main);
  await openRegions(page);
  await expect(canvas(side)).toHaveAttribute('data-act','转个圈');
  expect(await canvas(side).evaluate((el,original)=>el===original,first)).toBe(true);
  await expect(canvas(page)).toHaveCount(1);
  await closeRail(page);
  await expect(canvas(main)).toBeVisible();
  await page.reload();
  await settled(main);
  await expect(canvas(main)).toHaveAttribute('data-act','转个圈');
  await expect(canvas(page)).toHaveCount(1);
  await page.emulateMedia({reducedMotion:'reduce'});
  await openRegions(page);
  await settled(side);
  await expect(side.getByRole('button')).toHaveCount(0);
  await expect(canvas(page)).toHaveCount(1);
});

test('安卓只有非空草稿停笔五秒才顶替发送，组词、改写和清空都会打断，首击不发',async({page})=>{
  await androidChannel(page);
  await awake(page);
  const start=Date.now();
  await page.clock.install({time:new Date(start)});
  await page.goto('/');
  await createRegion(page,'观察停笔');
  const input=composer(page), button=page.locator('.send-button'), seat=canvas(button);
  const sends:string[]=[];
  page.on('request',r=>{
    if (r.method()==='POST' && r.url().includes('/messages?stream=')) sends.push(r.postDataJSON().content);
  });
  await settled(header(page));
  await page.clock.pauseAt(new Date(start+60000));
  const tick=(ms:number)=>page.clock.fastForward(ms);
  await tick(5300);
  await expect(seat).toHaveCount(0);
  await input.fill('   ');
  await tick(5100);
  await expect(seat).toHaveCount(0);
  await input.fill('朝阳');
  await button.hover();
  await tick(4900);
  await expect(seat).toHaveCount(0);
  await input.fill('夕阳');
  await tick(4999);
  await expect(seat).toHaveCount(0);
  await input.dispatchEvent('compositionstart');
  await tick(6000);
  await expect(seat).toHaveCount(0);
  await input.dispatchEvent('compositionend');
  await tick(4999);
  await expect(seat).toHaveCount(0);
  await tick(1);
  await expect(seat).toHaveCount(1);
  // 停笔后重新打字，立刻让出按键。应用在后台的时间不计入下一轮。
  await input.fill('夕阳西下');
  await expect(seat).toHaveCount(0);
  const hidden=(value:boolean)=>page.evaluate(value=>{
    Object.defineProperty(document,'hidden',{configurable:true,value});
    document.dispatchEvent(new Event('visibilitychange',{bubbles:true}));
  },value);
  await tick(3900);
  await hidden(true);
  await tick(7100);
  await expect(seat).toHaveCount(0);
  await hidden(false);
  await tick(4999);
  await expect(seat).toHaveCount(0);
  await tick(1);
  await expect(seat).toHaveCount(1);
  await input.fill('');
  await expect(seat).toHaveCount(0);
  await tick(5400);
  await expect(seat).toHaveCount(0);
  await input.fill('落日为什么是红色的？');
  await tick(5001);
  await expect(seat).toHaveCount(1);
  await button.tap();
  await tick(5600);
  await expect(seat).toHaveCount(0);
  await expect(input).toHaveValue('落日为什么是红色的？');
  expect(sends).toEqual([]);
  await page.clock.resume();
  await button.tap();
  await expect(answers(page)).toHaveCount(1);
  expect(sends).toEqual(['落日为什么是红色的？']);
});
