import { expect, test, type Route } from '@playwright/test';
import { answers, artifact, branchLast, composer, createRegion, currentTitle, rootAction, send } from './helpers';
import { awake, canvas, header, mark, node, open, pet, settled } from './companionPage';

test.use({viewport:{width:1440,height:900},reducedMotion:'no-preference'});

function ideaPost(route:Route) {
  if (!route.request().url().endsWith('/suggest')) return {ok:true};
  const {answer,token}=route.request().postDataJSON();
  return {answer,token,title:'方向变化',question:'如何验证？'};
}

test('选中节点后跟到图谱，原位变回标志，开始写字或收起图谱就回来',async({page})=>{
  await awake(page);
  await page.goto('/');
  await createRegion(page,'星图做客');
  await send(page,'第一个问题');
  await branchLast(page,'支路甲');
  await settled(header(page));
  await node(page,'星图做客').getByRole('option').click({position:{x:4,y:4}});
  await expect(currentTitle(page)).toHaveText('星图做客');
  await settled(node(page,'星图做客'));
  await expect(header(page).locator('.companion-visual')).toHaveCount(0);
  await expect(mark(page)).toHaveCSS('opacity','1');
  await page.mouse.move(700,500);
  await page.waitForTimeout(700);
  await page.locator('.graph-section').screenshot({path:artifact('pet-node.png')});
  // 换一个对话，它跟着“你在这里”走。
  await page.locator('.node-tree').getByRole('button',{name:'支路甲',exact:true}).click();
  await settled(node(page,'支路甲'));
  await composer(page).pressSequentially('继');
  await settled(header(page));
  await expect(node(page,'支路甲').locator('.companion-visual')).toHaveCount(0);
  await node(page,'支路甲').getByRole('option').click({position:{x:4,y:4}});
  await settled(node(page,'支路甲'));
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await settled(header(page));
});

test('停久了顶替发送键，第一下请它回去，再点一下才发送',async({page})=>{
  await awake(page);
  const sent:string[]=[];
  page.on('request',request=>{
    if (request.method()==='POST' && request.url().includes('/messages?stream=')) sent.push(request.postDataJSON().content);
  });
  await page.goto('/');
  await createRegion(page,'发送键');
  await settled(header(page));
  const key=page.locator('.send-button'), at=(await key.boundingBox())!;
  const centre=[at.x+at.width/2,at.y+at.height/2] as const;
  const summon=async()=>{
    await page.mouse.move(300,300);
    await page.mouse.move(...centre,{steps:3});
    await settled(key);
  };
  // 还没写字时按键不可点，也能把它请回去。
  await expect(key).toBeDisabled();
  await summon();
  await page.mouse.click(...centre);
  await settled(header(page));
  await expect(key.locator('.companion-visual')).toHaveCount(0);

  await composer(page).fill('慢慢点两下');
  await page.mouse.move(300,300);
  await page.mouse.move(...centre,{steps:3});
  await page.waitForTimeout(400);
  await expect(key.locator('.companion-visual')).toHaveCount(0);
  await settled(key);
  await expect(key.locator('svg')).toBeHidden();
  expect(await key.boundingBox()).toEqual(at);
  await page.mouse.click(...centre);
  await settled(header(page));
  await expect(key.locator('svg')).toBeVisible();
  // 指针没有离开，它不会自己又跑过来。
  await page.waitForTimeout(1300);
  await expect(key.locator('.companion-visual')).toHaveCount(0);
  expect(sent).toEqual([]);
  await expect(composer(page)).toHaveValue('慢慢点两下');
  await page.mouse.click(...centre);
  await expect(answers(page)).toHaveCount(1);
  expect(sent).toEqual(['慢慢点两下']);

  // 连着点两下，第二下照样算数，只发一次。
  await composer(page).fill('连着点两下');
  await summon();
  await page.mouse.dblclick(...centre);
  await expect(answers(page)).toHaveCount(2);
  expect(sent).toEqual(['慢慢点两下','连着点两下']);

  // 回车发送不用先请它走。
  await composer(page).fill('直接回车');
  await summon();
  await composer(page).press('Enter');
  await expect(answers(page)).toHaveCount(3);
  expect(sent).toHaveLength(3);
  await page.mouse.move(300,300);
  await settled(header(page));
});

test('回答生成中它不去挡停止键，一下就能停',async({page})=>{
  await awake(page);
  await page.goto('/');
  await createRegion(page,'停止键');
  await settled(header(page));
  const gate=Promise.withResolvers<void>();
  await page.route('**/messages?stream=v2',async route=>{ await gate.promise; await route.abort(); });
  try {
    await composer(page).fill('先别急着回答');
    await composer(page).press('Enter');
    const stop=page.getByRole('button',{name:'停止',exact:true});
    await stop.hover();
    await page.waitForTimeout(1400);
    await expect(stop.locator('.companion-visual')).toHaveCount(0);
    await stop.click();
    await expect(stop).toHaveCount(0);
  } finally { gate.resolve(); }
});

test('同时长出的几个虚节点算一批，点开它旁边的那个也算看过',async({page})=>{
  await awake(page);
  await page.goto('/');
  await createRegion(page,'归纳做客');
  await settled(header(page));
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await rootAction(page,'向上归纳');
  await page.getByRole('button',{name:'开始归纳'}).click();
  await page.getByRole('button',{name:'采用归纳'}).click();
  await expect(pet(page)).toHaveCount(0);
  await expect(mark(page)).toHaveCSS('opacity','1');
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  const fresh=page.locator('.graph-section .react-flow__node-topic.virtual');
  await expect(fresh).toHaveCount(2);
  const seat=fresh.filter({has:page.locator('.companion-visual')});
  await expect(seat).toHaveCount(1);
  await settled(seat);
  await fresh.filter({hasNot:page.locator('.companion-visual')}).getByRole('option').click({position:{x:4,y:4}});
  await settled(header(page));
  await expect(seat).toHaveCount(0);
});

test('切到别的对话时上一处的灵感先离队，切回来继续等',async({page})=>{
  await awake(page);
  let first='';
  await page.route('**/nodes/*/inspiration**',route=>{
    if (route.request().method()==='POST') return route.fulfill({json:ideaPost(route)});
    const owner=/nodes\/([^/]+)\/inspiration/.exec(route.request().url())![1];
    first ||= owner;
    return route.fulfill({json:{enabled:true,through:4,candidate:owner!==first ? null : {
      token:'d'.repeat(32),kind:'contrast',title:'方向变化',prompt:'如何验证？',why:'',check:'',
      expiresAt:new Date(Date.now()+60000).toISOString(),evidence:[{seq:1,label:'光'},{seq:2,label:'角'}],
    }}});
  });
  await open(page,true);
  await settled(header(page));
  await page.bringToFront();
  await page.getByRole('button',{name:'收起左侧栏',exact:true}).click();
  await send(page,'光的反射？');
  await expect(pet(page)).toHaveCount(0,{timeout:9000});
  await page.locator('.graph-section').getByRole('button',{name:'新思路'}).click();
  await page.getByRole('textbox',{name:'思路名称'}).fill('另一条思路');
  await page.getByRole('button',{name:'开始对话',exact:true}).click();
  await expect(currentTitle(page)).toHaveText('另一条思路');
  await expect(pet(page)).toHaveCount(1);
  await node(page,'本机控制').getByRole('option').click({position:{x:4,y:4}});
  await expect(currentTitle(page)).toHaveText('本机控制');
  await expect(pet(page)).toHaveCount(0,{timeout:9000});
  await page.getByRole('button',{name:'展开左侧栏',exact:true}).click();
  await settled(page.locator('.idea-chip'));
});

test('侧栏收起时来了新方向就去虚节点上等，打开并点它才回来',async({page})=>{
  await awake(page);
  await open(page,true);
  await settled(header(page));
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await send(page,'反射角如何计算？');
  await answers(page).last().getByRole('button',{name:'从这里分支'}).click();
  await expect(page.locator('.intent-map [data-predicted]')).toHaveCount(1);
  await expect(pet(page)).toHaveCount(0);
  await expect(mark(page)).toHaveCSS('opacity','1');
  // 等着的时候不会因为打字或切页自己跑回来。
  await composer(page).pressSequentially('先写点别的');
  await page.waitForTimeout(1600);
  await expect(pet(page)).toHaveCount(0);
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  const fresh=page.locator('.react-flow__node-topic:has([data-predicted])');
  await settled(fresh);
  await expect(canvas(fresh)).toHaveAttribute('data-act','挥挥手');
  await page.mouse.move(700,500);
  await page.waitForTimeout(900);
  await page.locator('.graph-section').screenshot({path:artifact('pet-virtual.png')});
  await fresh.locator('[data-predicted]').click({position:{x:4,y:4}});
  await settled(header(page));
  await expect(fresh.locator('.companion-visual')).toHaveCount(0);
});

test('两侧都收着时按先来后到排队，看完灵感再去等新方向',async({page})=>{
  await awake(page);
  await page.addInitScript(()=>localStorage.setItem('mindnova.intent.policy.v1',JSON.stringify({map:'auto'})));
  await page.route('**/nodes/*/inspiration**',route=>route.fulfill({json:route.request().method()==='POST' ? ideaPost(route) : {
    enabled:true,through:4,candidate:{
      token:'b'.repeat(32),kind:'contrast',title:'方向变化',prompt:'如何验证？',why:'',check:'',
      expiresAt:new Date(Date.now()+60000).toISOString(),evidence:[{seq:1,label:'光'},{seq:2,label:'角'}],
    }}}));
  await open(page,true);
  await settled(header(page));
  await page.bringToFront();
  await page.getByRole('button',{name:'收起左侧栏',exact:true}).click();
  await page.getByRole('button',{name:'收起右侧栏',exact:true}).click();
  await send(page,'光的反射？');
  await expect(pet(page)).toHaveCount(0,{timeout:9000});
  // 新方向先到，灵感要等一会儿才出现。打开左栏时它还在右边等着。
  await expect(page.locator('.idea-chip:not([hidden])')).toHaveCount(1,{timeout:9000});
  await page.getByRole('button',{name:'展开左侧栏',exact:true}).click();
  await expect(page.locator('.idea-chip')).toBeVisible();
  await expect(pet(page)).toHaveCount(0);
  await page.getByRole('button',{name:'展开右侧栏',exact:true}).click();
  await settled(page.locator('.map-arrival'));
  await page.getByRole('button',{name:'查看分支建议'}).click();
  const fresh=page.locator('.react-flow__node-topic:has([data-predicted])');
  await settled(fresh);
  await fresh.locator('[data-predicted]').click({position:{x:4,y:4}});
  await expect(fresh.locator('.companion-visual')).toHaveCount(0);
});

test('灵感胶囊的虚项也能接住它，点开才回来',async({page})=>{
  await awake(page);
  await page.route('**/nodes/*/inspiration**',route=>route.fulfill({json:route.request().method()==='POST' ? ideaPost(route) : {
    enabled:true,through:4,candidate:{
      token:'c'.repeat(32),kind:'contrast',title:'方向变化',prompt:'如何验证？',why:'',check:'',
      expiresAt:new Date(Date.now()+60000).toISOString(),evidence:[{seq:1,label:'光'},{seq:2,label:'角'}],
    }}}));
  await open(page,true);
  await settled(header(page));
  await page.bringToFront();
  await page.getByRole('button',{name:'收起左侧栏',exact:true}).click();
  await send(page,'光的反射？');
  await expect(pet(page)).toHaveCount(0,{timeout:9000});
  await expect(mark(page)).toHaveCSS('opacity','1');
  await page.getByRole('button',{name:'展开左侧栏',exact:true}).click();
  await settled(page.locator('.idea-chip'));
  await page.locator('.idea-open').click();
  await settled(header(page));
});

test('拖动时被拎着走，定位时在目标上眨眼，回放时一步步跟着',async({page})=>{
  await awake(page);
  await page.goto('/');
  await createRegion(page,'同行');
  await send(page,'第一个问题');
  await branchLast(page,'支路乙');
  await settled(header(page));
  const card=(await node(page,'支路乙').getByRole('option').boundingBox())!;
  await page.mouse.move(card.x+card.width/2,card.y+card.height/2);
  await page.mouse.down();
  await page.mouse.move(card.x+60,card.y-60,{steps:8});
  await settled(node(page,'支路乙'));
  await expect(header(page).locator('.companion-visual')).toHaveCount(0);
  await page.mouse.up();
  await settled(header(page));
  await page.locator('.star-tools').getByRole('button',{name:'定位'}).click();
  await page.getByRole('dialog',{name:'定位节点'}).getByRole('button',{name:'同行',exact:true}).click();
  await settled(node(page,'同行'));
  await expect(canvas(node(page,'同行'))).toHaveAttribute('data-act','眨个眼');
  await page.getByRole('button',{name:'回放',exact:true}).click();
  const replay=page.getByRole('dialog',{name:'演化回放'});
  await replay.getByRole('button',{name:'暂停'}).click();
  const steps=replay.getByRole('list',{name:'全部步骤'}).getByRole('button');
  await steps.first().click();
  await expect(replay.locator('.react-flow__node.selected .companion-visual')).toHaveCount(1);
  await steps.last().click();
  await expect(replay.locator('.react-flow__node.selected .companion-visual')).toHaveCount(1);
  await expect(pet(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(replay).toHaveCount(0);
  await settled(node(page,'同行'));
});
