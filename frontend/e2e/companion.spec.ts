import { expect, test, type Locator, type Page } from '@playwright/test';
import { moods } from '../src/features/companion/moves';
import { answers, changesThings, composer, createRegion, currentTitle, send } from './helpers';
import { awake, canvas, header, mark, pet, settled } from './companionPage';

test.use({viewport:{width:1440,height:900},reducedMotion:'no-preference'});

async function preferences(page:Page) {
  await page.getByRole('button',{name:/^设置/}).click();
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:/外观|显示/}).click();
}
async function knock(page:Page,times:number) {
  // 标志每点一下都会回弹，连点时不等它停稳。
  for (let i=0;i<times;i++) await mark(page).click({force:true});
}

test('可以拎到窗口任何地方，不会被切掉，松手自己飞回来',async({page})=>{
  const problems:string[]=[];
  page.on('pageerror',error=>problems.push(error.message));
  await awake(page);
  await page.goto('/');
  await createRegion(page,'没有空气墙');
  await send(page,'第一个问题');
  await settled(header(page));
  const body=canvas(header(page)), home=(await body.boundingBox())!;
  const x=home.x+home.width/2, y=home.y+home.height/2;
  const centre=async()=>{ const b=(await body.boundingBox())!; return [b.x+b.width/2,b.y+b.height/2]; };
  const selected=()=>page.evaluate(()=>window.getSelection()?.toString() ?? '');
  await page.mouse.move(x,y);
  await page.mouse.down();
  // 依次经过标题栏、左栏、正文底部和右边的图谱。
  for (const [i,[tx,ty]] of [[x-60,y+6],[140,430],[700,820],[1300,450]].entries()) {
    await page.mouse.move(tx,ty,{steps:12});
    await expect.poll(async()=>{ const [cx,cy]=await centre(); return Math.hypot(cx-tx,cy-ty); }).toBeLessThan(26);
    expect(await selected()).toBe('');
    // 在最上层，没有任何容器能裁掉它，四周也留足了圆环和卫星的余地。
    expect(await body.evaluate(el=>el.matches(':popover-open'))).toBe(true);
    expect((await body.boundingBox())!.width).toBeGreaterThan(200);
    await page.screenshot({path:test.info().outputPath('拎着-'+i+'.png')});
  }
  await page.mouse.up();
  await expect.poll(async()=>{ const [cx,cy]=await centre(); return Math.hypot(cx-x,cy-y); }).toBeLessThan(6);
  await expect.poll(()=>body.evaluate(el=>el.hasAttribute('popover'))).toBe(false);
  // 松手的位置正好在图谱上，不能误点到底下的东西。
  await expect(currentTitle(page)).toHaveText('没有空气墙');
  expect(await selected()).toBe('');
  const line=(await answers(page).last().locator('.markdown p').first().boundingBox())!;
  await page.mouse.move(line.x+2,line.y+10);
  await page.mouse.down();
  await page.mouse.move(line.x+84,line.y+10,{steps:6});
  await page.mouse.up();
  expect((await selected()).length).toBeGreaterThan(0);
  expect(problems).toEqual([]);
});

test('平时只是一枚平面标志，每点一下更立体，连点十下醒来并出现设置，可以变回去',async({page})=>{
  const problems:string[]=[], scripts:string[]=[], changes:string[]=[];
  page.on('pageerror',error=>problems.push(error.message));
  page.on('request',request=>{ if (/companion\/(player|glass|creature)/.test(request.url())) scripts.push(request.url()); });
  await page.goto('/');
  await createRegion(page,'彩蛋');
  await composer(page).fill('还没提交的想法');
  const before=await mark(page).boundingBox();
  // 落在标题栏正中，和正文同一条中线。
  const bar=(await page.locator('.conversation-header').boundingBox())!;
  expect(Math.abs(before!.x+before!.width/2-bar.x-bar.width/2)).toBeLessThan(1);
  const title=await page.locator('.conversation-title').boundingBox();
  await preferences(page);
  await expect(page.getByText('桌宠',{exact:false})).toHaveCount(0);
  await page.keyboard.press('Escape');
  page.on('request',request=>{ if (changesThings(request)) changes.push(request.url()); });
  // 没人点的时候不下载绘制代码。
  expect(scripts).toEqual([]);
  const depth=()=>header(page).evaluate(el=>getComputedStyle(el).getPropertyValue('--depth').trim());
  const opacity=(at:Locator)=>at.evaluate(el=>Number(getComputedStyle(el).opacity));
  // 截图较慢，满负载时会拖过连点的间隔，只在录演示时保留。
  const shot=async(name:string)=>{
    if (process.env.MINDNOVA_E2E_VIDEO!=='on') return;
    await page.screenshot({path:test.info().outputPath(name+'.png'),clip:{x:before!.x-14,y:0,width:100,height:64}});
  };
  await shot('0');
  // 每点一下多一分立体：平面标志渐渐隐去，底下的玻璃渐渐显出来。
  let flat=1, solid=0;
  for (let n=1;n<=9;n++) {
    await knock(page,1);
    expect(await depth()).toBe(String(n/10));
    await settled(header(page));
    await page.waitForTimeout(n<9 ? 180 : 330);
    const [a,b]=[await opacity(mark(page)),await opacity(canvas(header(page)))];
    expect(a).toBeLessThanOrEqual(flat);
    expect(b).toBeGreaterThanOrEqual(solid);
    [flat,solid]=[a,b];
    await shot(String(n));
  }
  expect([flat,solid]).toEqual([0,1]);
  await expect(header(page).getByRole('button')).toHaveCount(0);
  // 差一下时停手，慢慢退回平面，前面的不算数。
  await expect.poll(depth).toBe('0');
  await page.waitForTimeout(500);
  expect(await opacity(mark(page))).toBeGreaterThan(.05);
  expect(await opacity(mark(page))).toBeLessThan(1);
  await expect(pet(page)).toHaveCount(0);
  await expect(mark(page)).toHaveCSS('opacity','1');
  await knock(page,9);
  await expect(header(page).getByRole('button')).toHaveCount(0);
  await knock(page,1);
  await expect(header(page).getByRole('button',{name:/戳一戳桌宠/})).toBeVisible();
  for (const name of ['10a','10b','10c','10d']) { await shot(name); await page.waitForTimeout(260); }
  await settled(header(page));
  await expect(mark(page)).toHaveCSS('opacity','0');
  expect(await page.locator('.conversation-title').boundingBox()).toEqual(title);
  await expect(composer(page)).toHaveValue('还没提交的想法');
  await preferences(page);
  const group=page.getByRole('group',{name:/桌宠/});
  await group.getByText('薄荷青').click();
  await page.keyboard.press('Escape');
  await page.reload();
  await settled(header(page));
  await preferences(page);
  await expect(group.getByRole('radio',{name:'薄荷青'})).toBeChecked();
  await group.getByRole('button',{name:'变回标志'}).click();
  await expect(group).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pet(page)).toHaveCount(0);
  await expect(mark(page)).toHaveCSS('opacity','1');
  await expect.poll(()=>mark(page).boundingBox()).toEqual(before);
  expect(changes).toEqual([]);
  expect(problems).toEqual([]);
});

test('只在指针靠近时盯着看，离远不理会，戳它会回应，切换对话不重生',async({page})=>{
  await awake(page);
  await page.goto('/');
  await createRegion(page,'视线');
  await settled(header(page));
  const eye=canvas(header(page));
  const box=(await eye.boundingBox())!;
  const x=box.x+box.width/2, y=box.y+box.height/2;
  await page.mouse.move(x-400,y+400);
  await expect(eye).not.toHaveAttribute('data-watching');
  await page.mouse.move(x-290,y+20);
  await page.waitForTimeout(200);
  await expect(eye).not.toHaveAttribute('data-watching');
  await page.mouse.move(x-160,y+30);
  await expect(eye).toHaveAttribute('data-watching');
  await page.mouse.move(x-400,y+400);
  await expect(eye).not.toHaveAttribute('data-watching');
  // 猛地冲过去会吓到它，先慢慢靠近。
  await page.mouse.move(x-30,y+10);
  await page.waitForTimeout(300);
  await page.mouse.click(x,y);
  // 第一下总是好奇，具体动作按当时的强弱来定。
  await expect(eye).toHaveAttribute('data-act',new RegExp(moods[1].moves.map(m=>m.name).join('|')));
  await eye.evaluate(el=>{ (el as HTMLElement).dataset.same='yes'; });
  await createRegion(page,'另一处');
  await expect(eye).toHaveAttribute('data-same','yes');
  await expect(eye).toHaveAttribute('data-renderer','webgl');
});

test('很久没人理会打瞌睡，一有动静就醒',async({page})=>{
  await page.addInitScript(()=>{
    const now=performance.now.bind(performance);
    let skipped=0;
    performance.now=()=>now()+skipped;
    window.addEventListener('test:later',()=>{ skipped+=200_000; });
  });
  await awake(page);
  await page.goto('/');
  await createRegion(page,'午后');
  const eye=canvas(header(page));
  await settled(header(page));
  await page.mouse.move(400,600);
  await expect(eye).toHaveAttribute('data-act','平静',{timeout:9000});
  await page.evaluate(()=>window.dispatchEvent(new Event('test:later')));
  await expect(eye).toHaveAttribute('data-act','打哈欠');
  await page.mouse.move(420,610);
  await expect(eye).toHaveAttribute('data-act','梦中惊醒');
});

test('没有 WebGL 时仍显示标志，窄窗标题不会被挤出去',async({page})=>{
  await awake(page);
  await page.addInitScript(()=>{
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(this:HTMLCanvasElement,name:string,...args:unknown[]){
      return name==='webgl' ? null : Reflect.apply(original,this,[name,...args]);
    } as typeof original;
  });
  await page.goto('/');
  await createRegion(page,'没有画布');
  await expect(canvas(header(page))).toHaveAttribute('data-renderer','none');
  await expect(mark(page)).toHaveCSS('opacity','1');
  await page.setViewportSize({width:360,height:640});
  expect(await page.locator('.conversation-header').evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0);
  await expect(mark(page)).toBeVisible();
  await composer(page).fill('继续提问');
  await expect(page.locator('.send-button')).toBeEnabled();
});

test('悬浮窗只收外观，换主题或恢复 WebGL 后继续显示',async({page})=>{
  const problems:string[]=[];
  page.on('pageerror',error=>problems.push(error.message));
  await page.goto('/companion.html');
  const publish=(stages:string[],theme:string)=>page.evaluate(({stages,theme})=>{
    const lights=stages.map((stage,id)=>({id,stage,color:'#a061cc',motion:'breath',strength:65,ms:1800,length:55}));
    window.dispatchEvent(new CustomEvent('mindnova:companion',{detail:{theme,lights,finish:3}}));
  },{stages,theme});
  await publish(['second','left','answering'],'hologram');
  await settled(page);
  await expect(pet(page)).toHaveAttribute('data-lights','second left answering');
  await expect(pet(page)).toHaveCSS('--lamp-strength','0.65');
  await publish(['answering'],'light');
  await expect(pet(page)).toHaveAttribute('data-stage','answering');
  // 丢失期间不能重新查询扩展，恢复时沿用故障前取得的对象。
  const extension=await canvas(page).evaluateHandle((canvas:HTMLCanvasElement)=>
    canvas.getContext('webgl')!.getExtension('WEBGL_lose_context')!);
  await extension.evaluate(ext=>ext.loseContext());
  await expect(canvas(page)).toHaveAttribute('data-renderer','none');
  await extension.evaluate(ext=>ext.restoreContext());
  await extension.dispose();
  await settled(page);
  await publish([],'archive');
  await expect(pet(page)).toHaveAttribute('data-stage','off');
  expect(problems).toEqual([]);
});
