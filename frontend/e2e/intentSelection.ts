import { expect, test } from '@playwright/test';
import { ideas, question, buttons, branch, nodes, fixture, checkPendingSelection, checkRenderedSelection } from './intentModel';
import { composer, createRegion, currentTitle, regionId, selectTreeNode, send } from './helpers';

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
