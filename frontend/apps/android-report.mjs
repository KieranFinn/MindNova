import { expect } from '@playwright/test';
import { exampleKey, modelName, questions, startModel, verify } from './android-model.mjs';
import { androidHtml } from './android-html.mjs';
import { androidFigure } from './android-figure.mjs';

/** 只替换模型服务。提问、检查、生成、跟踪出处与回读均经 应用内自己的界面和引擎。 */
export async function appReport({ probe, device, step, drawer, press, picture, send, soon, phone }) {
  const { page } = device;
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  const status = dialog.locator('form [role=status]');
  const section = async name => {
    const back = dialog.getByRole('button', { name: '返回设置', exact: true });
    if (await back.isVisible()) await back.click();
    await dialog.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name, exact: true }).click();
  };
  const openSettings = async () => {
    await drawer('打开区域栏');
    await page.locator('.settings-button').click();
    await soon(dialog).toBeVisible();
    await section('模型');
    const tabs = dialog.getByRole('group', { name: '模型设置', exact: true });
    await soon(tabs.getByRole('button', { name: '模型管理', exact: true })).toHaveAttribute('aria-pressed', 'true');
  };
  const model = probe ?? await startModel();
  try {
    await step('本机合成服务拒绝错误密钥，正确配置可测试和保存', async () => {
      await openSettings();
      if (!phone) await dialog.getByText('接入真正的模型', { exact: true }).click();
      const address = dialog.getByLabel('接口地址');
      const key = dialog.getByLabel('API 密钥');
      await address.fill(model.address);
      await dialog.getByLabel('模型名称').fill(modelName);
      await key.fill('incorrect-example');
      // 确认预设供应商已经被本次本机地址替换，再按测试或保存。
      await soon(address).toHaveValue(model.address);
      await press('测试连接');
      await soon(status).toContainText('密钥无效');
      await soon(status).not.toContainText('incorrect-example');
      await key.fill(exampleKey);
      await soon(address).toHaveValue(model.address);
      await press('测试连接');
      await soon(status).toContainText('连接正常');
      await soon(address).toHaveValue(model.address);
      await press('保存模型设置');
      await soon(status).toContainText('已保存');
      await soon(key).toHaveValue('');
      await press('关闭设置');
      await soon(page.locator('.settings-model')).toHaveText(modelName);
      await drawer('关闭区域栏');
    });
    await step('单条证据不提示，第二条可核对后主动生成一次 Big Bang', async () => {
      await drawer('打开区域栏');
      await press('＋ 新建');
      await page.getByRole('textbox', { name: '区域名称' }).fill('电路对照');
      await press('创建区域');
      await soon(page.locator('.breadcrumbs button.current')).toHaveText('电路对照');
      const answer = page.locator('.message.assistant[data-status="completed"]');
      const offer = page.locator('.insight-offer');
      await send(questions[0][0]);
      await soon(answer.last()).toContainText(questions[0][1]);
      await drawer('打开探索工具');
      await soon(page.locator('.react-flow__node')).toHaveCount(1);
      // 给本机检查与候选的静候窗口留出时间。此时没有第二处证据。
      await page.waitForTimeout(2850);
      await soon(offer).toHaveCount(0);
      await soon(page.locator('.tool-tabs [data-panel="report"]')).toHaveCount(0);
      await drawer('关闭探索工具');
      await send(questions[1][0]);
      await soon(answer.last()).toContainText(questions[1][1]);
      await drawer('打开探索工具');
      await soon(offer).toBeVisible();
      await soon(offer).toContainText('本机模型');
      await offer.locator('summary').click();
      for (const [question, response] of questions) {
        await soon(offer).toContainText(question);
        await soon(offer).toContainText(response);
      }
      await soon.poll(() => model.predictions.size).toBe(2);
      expect(model.counts).toEqual({ denied: 1, accepted: 3, unexpected: 0 });
      await offer.locator('summary').click();
      await press('✦ 生成 Big Bang');
      const report = page.getByTestId('bigbang-report');
      await soon(report).toBeVisible();
      await soon(report.locator('.insight-sides .citation')).toHaveText(['电路对照 #2 ↗', '电路对照 #4 ↗']);
      await soon(report).toContainText(verify);
      await picture('报告');
      await press('关闭 Big Bang');
      await drawer('打开探索工具');
      await press('Big Bang');
      await soon(report).toContainText(verify);
      await press('关闭 Big Bang');
      expect(model.counts).toEqual({ denied: 1, accepted: 4, unexpected: 0 });
    });
    await step('隔离 HTML 练习在停靠、全屏和返回后保留作答与草稿', async () => {
      await androidHtml({ phone, device, drawer, press, picture, send, soon });
      expect(model.counts).toEqual({ denied: 1, accepted: 5, unexpected: 0 });
    });
    await step('Studio 三维讲解、练习关联和快排预测复看', async () => {
      await androidFigure({ device, drawer, press, picture, send, soon });
      await soon.poll(() => model.predictions.size).toBe(5);
      expect(model.counts).toEqual({ denied: 1, accepted: 10, unexpected: 0 });
    });
    await step('核对模型模式、主题和备份入口', async () => {
      await openSettings();
      const demo = dialog.getByText('离线演示', { exact: true });
      if (phone) await soon(demo).toHaveCount(0);
      else {
        await demo.click();
        await press('保存模型设置');
        await soon(status).toContainText('已切换到离线演示');
      }
      await section('外观与提示');
      await dialog.getByText('工坊', { exact: true }).click();
      await soon(page.locator('html')).toHaveAttribute('data-theme', 'workshop');
      await picture('设置');
      await dialog.getByText('明亮', { exact: true }).click();
      await soon(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await section('数据与版本');
      if (phone) await soon(dialog).toContainText('卸载或清除应用数据会删除本机资料');
      await soon(dialog.getByRole('button', { name: '导出完整备份' })).toBeVisible();
    });
  } finally {
    if (!probe) await model.close();
  }
}
