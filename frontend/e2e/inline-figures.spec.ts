import { draw, test } from './graphics';
import { expect, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { answers, artifact, composer, createRegion, send } from './helpers';

const examples = [
  ['gradient', '请演示梯度下降与学习率变化', '学习率 η数值', '0.1', '把学习率调大十倍', '1'],
  ['solar', '看看三维太阳系的行星轨道', '地球质量数值', '2', '把地球质量增加十倍', '20'],
  ['fourier', '用傅里叶变换叠加波形', '谐波项数数值', '3', '把谐波项数改为 7', '7'],
  ['neural', '请可视化神经网络前向传播', '权重 w₁数值', '1', '把权重改为 -2', '-2'],
  ['network', '给我一张知识关系网络', '节点距离数值', '0.7', '把节点间距调整到 1.3', '1.3'],
  ['function', '演示动态函数的参数变化', 'a数值', '1.5', '把 a 改成 2', '2'],
  ['algorithm', '请逐步演示冒泡排序算法', '方向数值', '1', '把方向改成降序', '-1'],
  ['custom', '自定义交互图示，画一张相位花环', 'a数值', '3', '把 a 改成 6', '6'],
];
const button = (box: Locator, name: string) => box.getByRole('button', { name, exact: true });
const body = (box: Locator) => box.locator('.figure-body').first();
const figure = (page: Page) => answers(page).last().locator('[data-figure-id]');
async function ready(chart: Locator, kind: string) {
  await expect(chart).toHaveCount(1);
  await body(chart).scrollIntoViewIfNeeded();
  await expect(body(chart)).toHaveAttribute('data-kind', kind);
  await expect(body(chart)).toHaveAttribute('data-ready', 'true');
}

/** 朗读工具可直接激活重置按钮而不移动输入焦点。失焦时不能再写入重置前的草稿。 */
async function editing(box:Locator){
  const field=box.getByRole('spinbutton',{name:'学习率 η数值'});
  const slide=box.getByRole('slider',{name:'学习率 η',exact:true});
  await field.fill('0.817');
  await expect(slide).toHaveValue('0.82');
  await field.dispatchEvent('keydown',{key:'Enter',isComposing:true});
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('0.817');
  await field.press('Enter');
  await expect(field).toHaveValue('0.82');
  await field.fill('');await field.blur();
  await expect(field).toHaveValue('0.82');
  await field.fill('4');await field.blur();
  await expect(field).toHaveValue('2');
  for(const draft of ['1.05','4']){
    await field.fill(draft);
    await button(box,'重置').dispatchEvent('click');
    await expect(field).toBeFocused();
    await expect(slide).toHaveValue('0.2');
    await field.blur();
    await expect(field).toHaveValue('0.2');
    await expect(slide).toHaveValue('0.2');
  }
}

for (const [kind, question, name, start, follow, end] of examples) {
  test.describe(kind,()=>{
    test.use({ example:kind, reducedMotion:'reduce' });
    test('内嵌与独立单文件 · ' + kind, async ({ page, context }) => {
      const family=kind==='network'?'network':'scene';
      const next=family==='scene'?'下一帧':'下一步';
      const step=family==='scene'?1:1000;
      const faults: string[] = [], sent: { figure?: { id: string; revision: number } }[] = [];
      const links: string[] = [], modules:string[] = [];
      page.on('pageerror', e => faults.push(e.message));
      page.on('console', m => { if (m.type() === 'error') faults.push(m.text().slice(0, 180)); });
      page.on('request', req => {
        if (req.url().includes('/interactive/scene/index.')) modules.push(req.url());
        if (req.method() === 'POST' && /messages\?stream/.test(req.url())) sent.push(req.postDataJSON());
      });
      await page.goto('/');
      await createRegion(page, '试验 ' + kind);
      await draw(page, question);
      const chart = figure(page);
      await ready(chart, family);
      const frame = await body(chart).evaluate(el => {
        const { loadedMs, mountMs, submittedMs, firstMs, readyMs } = (el as HTMLElement).dataset;
        return { mount:Number(mountMs), loaded:Number(loadedMs), submitted:Number(submittedMs),
          first:Number(firstMs), ready:Number(readyMs) };
      });
      expect(frame.loaded).toBeGreaterThanOrEqual(frame.mount);
      expect(frame.submitted).toBeGreaterThanOrEqual(frame.loaded);
      expect(Math.min(frame.ready,frame.first)).toBeGreaterThanOrEqual(frame.submitted);
      console.log('图解首帧', kind, JSON.stringify({...frame,scenes:modules.length}));
      const id = await chart.getAttribute('data-figure-id');
      await expect(chart).toHaveAttribute('data-slot','16');
      await expect(answers(page).last().locator('.markdown').first()).toContainText(question);
      await expect(body(chart)).toHaveAttribute('data-walk','true');
      await expect(answers(page).last().locator('pre')).toHaveCount(0);
      await button(chart, '下一步').click();
      const position = chart.getByLabel('演示进度');
      await expect(position).toHaveValue('1000');
      await button(chart, '播放').click();
      await expect(button(chart, '暂停')).toBeVisible();
      await page.waitForTimeout(275);
      await button(chart, '暂停').click();
      await button(chart, '重置').click();
      await expect(position).toHaveValue('0');
      if(kind==='gradient') await editing(chart);
      await button(chart,'看全图').click();
      const field = chart.getByLabel(name, { exact: true });
      await field.fill(start); await field.blur();
      await expect(field).toHaveValue(start);
      const canvas = chart.locator('canvas[role="img"]');
      const description = family==='scene' ? /参考原点、标记点.*Page Up.*Home/ : /位置、位移、速度、方向.*Page Up.*Home/;
      await expect(canvas).toHaveAccessibleDescription(description);
      const box = (await canvas.boundingBox())!;
      await page.mouse.move(box.x + box.width * .45, box.y + box.height * .45);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * .54, box.y + box.height * .52, { steps: 5 });
      await page.mouse.up();
      await button(chart, '放大').click();
      await button(chart, next).click();
      await canvas.scrollIntoViewIfNeeded();
      await page.screenshot({ path: artifact(kind + '-01-内嵌.png') });
      await button(chart, '全屏查看').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel(name, { exact: true })).toHaveValue(start);
      await button(dialog, next).click();
      await page.screenshot({ path: artifact(kind + '-02-全屏.png') });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(position).toHaveValue(String(2*step));
      await button(chart, '保存版本').click();
      await expect(chart).toHaveAttribute('data-version', '2');
      await button(chart, '问这张图').click();
      await expect(composer(page)).toBeFocused();
      await expect(page.locator('.figure-attachment')).toContainText('仅本轮');
      await send(page, follow);
      expect(sent).toHaveLength(2);
      expect(sent[0].figure).toBeUndefined();
      expect(sent[1].figure?.id).toBe(id);
      await expect(page.locator('.figure-attachment')).toHaveCount(0);
      await ready(chart, family);
      await expect(chart).toHaveAttribute('data-figure-id', id!);
      await expect(chart).toHaveAttribute('data-version', '3');
      await expect(field).toHaveValue(end);
      await expect(position).toHaveValue(String(2*step));
      await page.screenshot({ path: artifact(kind + '-03-追问.png') });
      await page.reload();
      await ready(chart, family);
      await expect(field).toHaveValue(end);
      await button(chart, '版本对比').click();
      const history = chart.locator('.figure-history');
      await expect(history.locator('.figure-body')).toHaveAttribute('data-ready', 'true');
      await expect(history.getByLabel('选择历史版本')).toHaveValue('2');
      await expect(history.locator('td.changed')).toHaveText(end);
      await history.scrollIntoViewIfNeeded();
      await page.screenshot({ path: artifact(kind + '-04-版本.png') });
      await button(chart, '恢复这个版本').click();
      await expect(chart).toHaveAttribute('data-version', '4');
      await expect(field).toHaveValue(start);
      await expect(position).toHaveValue(String(2*step));
      const download = page.waitForEvent('download', { timeout: 8000 });
      await button(chart, '导出交互图').click();
      const file = artifact(kind + '-离线.html');
      await (await download).saveAs(file);
      const code = await readFile(file, 'utf8');
      expect(Buffer.byteLength(code)).toBeLessThan(120000);
      for (const part of [id!, question, 'api/v1', 'dmqBridge', 'messageHandlers', 'modelVersion', 'api_key']) {
        expect(code).not.toContain(part);
      }
      expect(sent).toHaveLength(2);
      const actual = JSON.parse(code.split('id="data">')[1].split('</script>')[0]);
      expect(actual.state.view.zoom).toBeCloseTo(1.25);
      expect(Math.abs(family === 'scene' ? actual.state.view.yaw : actual.state.view.x)).toBeGreaterThan(.02);

      await context.setOffline(true);
      page.on('request', req => { if (/^https?:/.test(req.url())) links.push(req.url()); });
      await page.goto(pathToFileURL(file).toString());
      const standalone = page.locator('main');
      await expect(standalone).toHaveAttribute('data-ready', 'true');
      await expect(standalone.locator('canvas[role="img"]')).toHaveAccessibleDescription(description);
      await expect(standalone.getByLabel(name, { exact: true })).toHaveValue(start);
      await expect(standalone.getByLabel('演示进度')).toHaveValue(String(2*step));
      await button(standalone, family==='scene'?'上一帧':'上一步').click();
      await expect(standalone.getByLabel('演示进度')).toHaveValue(String(step));
      await button(standalone, '播放').click();
      await page.waitForTimeout(210);
      await button(standalone, '暂停').click();
      await button(standalone, '重置').click();
      await expect(standalone.getByLabel('演示进度')).toHaveValue('0');
      if(kind==='gradient') await editing(standalone);
      await button(standalone, '返回导出时的状态').click();
      await expect(standalone.getByLabel('演示进度')).toHaveValue(String(2*step));
      await page.screenshot({ path: artifact(kind + '-05-离线.png') });
      expect(faults).toEqual([]);
      expect(links).toEqual([]);
      console.log(kind, Buffer.byteLength(code), '字节，离线交互、恢复通过');
    });
  });
}
