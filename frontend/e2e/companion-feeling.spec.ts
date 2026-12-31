import { expect, test, type Page } from '@playwright/test';
import { moods } from '../src/features/companion/moves';
import { androidChannel } from './androidChannel';
import { createRegion, send } from './helpers';
import { awake, canvas, header, open, settled } from './companionPage';

test.use({viewport:{width:1440,height:900},reducedMotion:'no-preference'});

const moodOf=(act:string)=>moods.find(m=>m.name===act || m.moves.some(move=>move.name===act))?.name;
type Log={acts:string[]};
/** 记下它做过的每个动作。换对话时画布不重建，一直有效。 */
async function record(page:Page) {
  await canvas(page).evaluate(el=>{
    const log=(window as unknown as {log:Log}).log={acts:[]};
    new MutationObserver(()=>log.acts.push((el as HTMLElement).dataset.act!)).observe(el,{attributes:true,attributeFilter:['data-act']});
  });
}
/** 取出至今的动作，换算成情绪，重新开始记。 */
const felt=async(page:Page)=>(await page.evaluate(()=>(window as unknown as {log:Log}).log.acts.splice(0))).map(moodOf);
async function expectMood(page:Page,name:string) {
  const seen:(string|undefined)[]=[];
  await expect.poll(async()=>{ seen.push(...await felt(page)); return seen; }).toContain(name);
}
/** 拦下感知请求，按句子给出预设的答复，不载入真实模型。 */
async function listen(page:Page,reply:Record<string,object>) {
  const asked:Record<string,unknown>[]=[];
  await page.route('**/api/v1/companion/feeling',async route=>{
    const body=route.request().postDataJSON();
    asked.push(body);
    await route.fulfill({json:reply[body.text] ?? {}});
  });
  return asked;
}

test('发问时感知心情：明显的话当场有反应，看不出来才问本机模型',async({page})=>{
  await awake(page);
  await open(page,true);
  const asked=await listen(page,{'努力了这么久还是没用':{feeling:'sad',level:2},'二分查找怎么写':{feeling:'calm',level:1}});
  await page.goto('/');
  await createRegion(page,'听得懂');
  await settled(header(page));
  await page.mouse.move(400,700);
  await record(page);
  await send(page,'谢谢你，讲得很明白');
  await expectMood(page,'害羞');
  expect(asked).toEqual([]);
  await send(page,'努力了这么久还是没用');
  await expectMood(page,'喜爱');
  expect(asked).toHaveLength(1);
  expect(Object.keys(asked[0]).sort()).toEqual(['idleSeconds','localRevision','memoryGb','text']);
  await felt(page);
  await send(page,'二分查找怎么写');
  await expectMood(page,'思考');
  expect(asked.map(a=>a.text)).toEqual(['努力了这么久还是没用','二分查找怎么写']);
});

test('没唤醒、专注模式或没有本机模型时不发感知请求，对话照常',async({page})=>{
  const asked=await listen(page,{});
  await open(page,true);
  await page.goto('/');
  await createRegion(page,'睡着');
  await send(page,'努力了这么久还是没用');
  expect(asked).toEqual([]);
  await awake(page);
  await page.addInitScript(()=>localStorage.setItem('mindnova.automation.mode','focus'));
  await page.reload();
  await settled(header(page));
  await record(page);
  await send(page,'我把整本书的习题都做完了');
  await expectMood(page,'思考');
  // 字面能看出来的仍有反应。
  await send(page,'哈哈哈太好笑了');
  await expectMood(page,'兴奋');
  expect(asked).toEqual([]);
});

/** 刚进对话、还没被碰过的桌宠，以及它的中心。 */
async function untouched(page:Page,name:string) {
  await awake(page);
  await page.goto('/');
  await createRegion(page,name);
  await settled(header(page));
  await page.mouse.move(400,700);
  await record(page);
  const box=(await canvas(header(page)).boundingBox())!;
  const x=box.x+box.width/2, y=box.y+box.height/2;
  // 慢慢靠近，猛地冲过去会吓到它。
  await page.mouse.move(x-30,y+10);
  await page.waitForTimeout(300);
  await page.mouse.move(x,y);
  await felt(page);
  return {x,y};
}
test('连着戳会从好奇到兴奋，再戳就生气',async({page})=>{
  const {x,y}=await untouched(page,'别戳了');
  for (let i=0;i<7;i++) { await page.mouse.click(x,y); await page.waitForTimeout(60); }
  const seen=await felt(page);
  for (const mood of ['好奇','开心','兴奋','生气']) expect(seen).toContain(mood);
});

test('拎着来回甩会晕',async({page})=>{
  const {x,y}=await untouched(page,'别甩了');
  await page.mouse.down();
  await page.mouse.move(x,y+120,{steps:4});
  for (let i=0;i<8;i++) { await page.mouse.move(x+(i%2 ? -90 : 90),y+120,{steps:4}); await page.waitForTimeout(40); }
  await expect(canvas(header(page))).toHaveAttribute('data-act','晕头转向');
  await page.mouse.up();
});

test('轻抚会亲近',async({page})=>{
  const {x,y}=await untouched(page,'摸摸');
  for (let i=0;i<80;i++) await page.mouse.move(x+(i%8<4 ? i%4 : 4-i%4)*2-4,y);
  await expectMood(page,'喜爱');
});

test('悬浮窗按编号回应心情，换主题时不重演',async({page})=>{
  // 与真实浮窗同样大小。
  await page.setViewportSize({width:184,height:156});
  await page.goto('/companion.html');
  const publish=(theme:string,cue:object|null)=>page.evaluate(({theme,cue})=>
    window.dispatchEvent(new CustomEvent('mindnova:companion',{detail:{theme,finish:0,lights:[],cue}})),{theme,cue});
  await publish('light',null);
  await settled(page);
  await record(page);
  await publish('light',{id:4,name:'sad',level:3});
  await expectMood(page,'难过');
  await publish('light',{id:5,name:'nod',level:0});
  await expect(canvas(page)).toHaveAttribute('data-act','点头哼歌');
  await felt(page);
  await publish('archive',{id:5,name:'nod',level:0});
  await page.waitForTimeout(300);
  expect(await felt(page)).toEqual([]);
});

test.describe('安卓桌宠',()=>{
  test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true});

  test('手机无本机模型也会回应，说不准时只思考，不额外请求感知',async({page})=>{
    await androidChannel(page);
    await awake(page);
    const asked=await listen(page,{});
    await page.goto('/');
    await createRegion(page,'手机上的表情');
    await settled(header(page));
    await record(page);
    await send(page,'谢谢你，讲得很明白');
    await expectMood(page,'害羞');
    await felt(page);
    await send(page,'二分查找怎么写');
    await expectMood(page,'思考');
    expect(asked).toEqual([]);
  });
});
