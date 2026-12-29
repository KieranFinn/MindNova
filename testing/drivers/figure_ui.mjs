import assert from 'node:assert/strict';
import { createField } from './ui_regions.mjs';

export const examples = [
  ['function', '演示动态函数的参数变化'],
  ['solar', '看看三维太阳系的行星轨道'],
  ['gradient', '请演示梯度下降与学习率变化'],
  ['fourier', '用傅里叶变换叠加波形'],
  ['neural', '请可视化神经网络前向传播'],
  ['network', '给我一张知识关系网络'],
  ['algorithm', '请逐步演示冒泡排序算法'],
  ['flow', '请画出实验的流程图'],
  ['tree', '请画一张分类层级图'],
  ['chart', '画一张四个季度的柱状图'],
  ['custom', '自定义交互图示，画一张相位花环'],
];

export function ui({ page, button, expect }) {
  const answers = page.locator('.message.assistant[data-status="completed"]');
  const last = answers.last();
  const input = page.getByRole('textbox', { name: '输入消息', exact: true });
  const figure = last.locator('figure[data-figure-id]').first();
  const body = figure.locator('.figure-body').first();
  async function start(name) {
    const field = await createField(page);
    await field.fill(name);
    await button(page, '创建区域').click();
    await expect(page.locator('.breadcrumbs button.current')).toHaveText(name);
    await expect(answers).toHaveCount(0);
  }
  async function send(prompt) {
    const count = await answers.count();
    await input.fill(prompt);
    const result = page.waitForResponse(r => r.request().method() === 'POST' && r.url().includes('/messages?stream=v2'));
    const start = Date.now();
    await button(page, '发送').click();
    assert.equal((await result).status(), 200);
    await expect(answers.nth(count)).toBeVisible();
    await expect(page.locator('.streaming')).toHaveCount(0);
    return Date.now() - start;
  }
  async function ready(kind) {
    await expect(body).toHaveAttribute('data-kind', kind);
    await body.scrollIntoViewIfNeeded();
    await expect(body).toHaveAttribute('data-ready', 'true');
    await expect(button(figure, '播放')).toBeEnabled();
  }
  async function extras(target = body, touch = false) {
    if (await target.getAttribute('data-extras') !== 'true') {
      const more = target.locator('.figure-more');
      if (touch) await more.tap();
      else await more.click();
    }
    await expect(target).toHaveAttribute('data-extras', 'true');
  }
  return { answers, last, input, figure, body, start, send, ready, extras };
}

export function quantiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  assert.ok(sorted.length > 0 && sorted.every(Number.isFinite));
  return [.50, .95, .99, 1].map(p => Math.round(sorted[Math.ceil(p * sorted.length) - 1] * 100) / 100);
}
