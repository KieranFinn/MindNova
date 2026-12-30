import { expect, test, type Locator, type Page } from '@playwright/test';
import { ideas, phrase, question, buttons, branch, nodes, fixture, checkPendingSelection, checkRenderedSelection } from './intentModel';
import { composer, createRegion, currentTitle, regionId, selectTreeNode, send } from './helpers';
import { androidChannel } from './androidChannel';

export async function checkPartialDirection(page:Page,first:Locator) {
  await first.click({button:'right',modifiers:['Shift']});
  await expect(nodes(page)).toHaveCount(1);
  await expect(buttons(page,'预览首问')).toHaveCount(0);
  await first.click({modifiers:['Shift']}); // 首问仍在生成，只能预览。
  await expect(page.locator('.intent-stream')).toHaveText(ideas[0].question.slice(0,3));
}

export function registerPhoneIntent() {
  test.use({ viewport: { width: 320, height: 658 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

  test('手机区分预测输出上限，只接收完整方向，不重试', async ({page}) => {
    await androidChannel(page);
    await fixture(page, async calls => {
      await createRegion(page, '室内光线');
      await send(page, question, '先看物体');
      await expect(page.getByRole('status').filter({hasText:'预测达到输出上限'})).toBeVisible();
      await expect(composer(page)).toHaveValue('');
      await branch(page).tap();
      const directions = page.locator('.intent-choices');
      const first = directions.getByRole('button', {name:ideas[0].title});
      await expect(composer(page)).toHaveAttribute('placeholder',phrase);
      await expect(first).toBeVisible();
      await expect(directions).not.toContainText('未完成方向');
      await first.tap();
      await expect(composer(page)).toHaveAttribute('placeholder',ideas[0].question);
      await expect(composer(page)).toHaveValue('');
      expect(calls.filter(c=>c.system.startsWith('INTENT_')).map(c=>[c.system,c.max]))
        .toEqual([['INTENT_CHAT_JSON',undefined],['INTENT_COMBINED_JSON',undefined]]);
    }, {limited:true});
  });

  test('手机打开费用说明不调用模型，转屏后选中方向、补全和改写草稿都能继续', async ({ page }) => {
    await androidChannel(page);
    await page.addInitScript(() => localStorage.setItem('mindnova.textSizes.v1', JSON.stringify({ chat: 140 })));
    await fixture(page, async calls => {
      await createRegion(page, '入门摄影');
      await send(page, question, '先看物体');
      const input = composer(page);
      const usage = page.locator('.phone-usage');
      await expect(usage.locator('summary')).toContainText('生题每批 1–2 次');
      await expect(usage.locator('summary')).toContainText('本机服务');
      await usage.locator('summary').tap();
      await expect(usage).toContainText('不发送作答记录');
      await expect(usage.locator('span').first()).toBeVisible();
      await usage.locator('summary').tap();
      await branch(page).tap();
      const last = ideas[ideas.length - 1];
      const choice = page.locator('.intent-choices').getByRole('button', { name: last.title });
      await choice.tap();
      await expect(input).toHaveAttribute('placeholder', last.question);
      for (const [width,height] of [[320,305],[740,166],[844,118],[692,80],[812,310]]) {
        await page.setViewportSize({ width, height });
        if (height === 118) {
          await expect.poll(() => page.locator('.intent-pad').evaluate(el => el.getBoundingClientRect().top)).toBe(0);
        }
        await expect(choice).toBeInViewport({ ratio: 1 });
        await expect(buttons(page,'取消分支')).toBeInViewport({ ratio: 1 });
        await expect(buttons(page,'补全')).toBeInViewport({ ratio: 1 });
        await expect(input).toBeInViewport({ ratio: 1 });
        await expect(input).toHaveValue('');
      }
      await buttons(page,'补全').tap();
      await expect(input).toHaveValue(last.question);
      const draft = last.question + '请再举例。';
      await input.fill(draft);
      await page.setViewportSize({ width: 320, height: 658 });
      await buttons(page, '原问题').tap();
      await choice.tap();
      await expect(input).toHaveValue(draft);
      await expect(page.locator('.message.user')).toHaveCount(1);
      expect(calls.filter(c => c.system === 'INTENT_COMBINED_JSON')).toHaveLength(1);
      expect(calls.filter(c => !c.system.startsWith('INTENT_'))).toHaveLength(1);
    });
  });

  test('触屏先填入新思路名称，单独确认后才准备首问', async ({ page }) => {
    await androidChannel(page);
    await fixture(page, async calls => {
      await createRegion(page,'构图与光影');
      await send(page,question,'先看物体');
      const menu = page.locator('.left-sidebar'), drawer = page.locator('.regions-button').first();
      await drawer.tap();
      await page.locator('.settings-button').tap();
      const modal = page.getByRole('dialog', { name:'设置', exact:true });
      await modal.locator('[data-page="intent"]').tap();
      await modal.getByText('高级设置',{ exact:true }).tap();
      await modal.getByLabel('新思路名称补全').selectOption('click');
      await modal.getByLabel('新思路首问补全').selectOption('auto');
      await buttons(page,'关闭设置').tap();
      await expect(modal).not.toBeVisible();
      if (!await menu.isVisible()) await drawer.tap();
      await menu.getByRole('button', { name:'新思路', exact:true }).tap();
      const input = page.getByRole('textbox', { name:'思路名称' });
      await expect(input).toHaveAttribute('placeholder','相机的曝光原理');
      await page.setViewportSize({ width:740, height:178 });
      const fill = buttons(page,'补全思路名称');
      await expect(fill).toBeInViewport({ ratio:1 });
      await fill.tap();
      await expect(input).toHaveValue('相机的曝光原理');
      expect(calls.some(c => c.system === 'INTENT_OPENING_JSON')).toBe(false);
      await input.fill('夜晚的城市');
      await page.setViewportSize({ width:320, height:330 });
      await buttons(page,'开始对话').tap();
      await page.setViewportSize({ width:320, height:658 });
      await expect(currentTitle(page)).toHaveText('夜晚的城市');
      await expect(composer(page)).toHaveAttribute('placeholder','拍摄夜景时怎样控制曝光？');
      await expect(page.locator('.message.user')).toHaveCount(0);
      expect(calls.filter(c => c.system === 'INTENT_NAME_JSON')).toHaveLength(1);
      expect(calls.filter(c => c.system === 'INTENT_OPENING_JSON')).toHaveLength(1);
    });
  });
}

export function registerSelectionCases() {
  test('流中改名建立分支，首问仍到达子节点，已忽略的建议和已采用的方向均不复活',
    async({page})=>checkPendingSelection(page));
  test('表格、列表、代码和长原文划词，来源不符时提示并允许重选，重启恢复草稿',async({page})=>checkRenderedSelection(page));

  test('候选方向叠加在整张星图上，保留父级和同级，换布局及取消不会写入候选',async({page})=>{
    await fixture(page,async()=>{
      const root='研究摄影';
      await createRegion(page,root);
      await send(page,question,'先看物体');
      const url='/api/v1/regions/'+await regionId(page,root)+'/nodes';
      const [parent]=await (await page.request.get(url)).json();
      for(const title of ['镜头','灯光']){
        await expect(await page.request.post('/api/v1/nodes/'+parent.id+'/children',{data:{title}})).toBeOK();
      }
      await page.reload();
      await selectTreeNode(page,'灯光');
      await send(page,question,'先看物体');
      await branch(page).click();
      const real=page.locator('.intent-map .graph-node[data-space-node]');
      for(const name of ['横向脉络','环形星轨']){
        await buttons(page,name).click();
        await expect(real).toHaveCount(3);
        for(const text of [root,'镜头','灯光'])await expect(real.filter({hasText:text})).toHaveCount(1);
        await expect(nodes(page)).toHaveCount(4);
        await expect(page.locator('.intent-map .react-flow__edge')).toHaveCount(6);
      }
      await nodes(page).filter({hasText:ideas[1].title}).click();
      await expect(composer(page)).toHaveAttribute('placeholder',ideas[1].question);
      await buttons(page,'取消分支').click();
      await expect(page.locator('.stellar .star-spot')).toHaveCount(3);
      await expect(currentTitle(page)).toHaveText('灯光');
      expect(await (await page.request.get(url)).json()).toHaveLength(3);
    });
  });
}
