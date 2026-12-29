import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const question = '请演示梯度下降与学习率变化';
const answer = '对函数 x²/2 做梯度下降，初值为 4，每秒更新一次。每次把横坐标乘以 1−η，学习率 η 默认为 0.2。';
export { question as figureQuestion, answer as figureAnswer };
const exercise = {
  mode: '巩固', topic: '两步迭代后的横坐标', clue: '学习率为 0.2',
  prompt: '初值为 4，学习率为 0.2，每步乘以 1−η，两步后横坐标是多少？',
  answer: { text: '2.56', why: '每步乘以 0.8，两步后得到 4 × 0.8 × 0.8。' },
  others: [
    { text: '3.2', why: '只乘了一次，得到第一步的位置。' },
    { text: '0.16', why: '每步乘的是剩余比例，不能直接乘学习率。' },
  ],
};

// 与浏览器图解回归使用同一份模型输出。仅本机合成服务需要宿主的 Python 标准库。
let sample;
function gradient() {
  const source = fileURLToPath(new URL('../../backend/tests/graphics_examples.py', import.meta.url));
  return sample ??= JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-ISB', '-c', `
import json, runpy, sys
data = runpy.run_path(sys.argv[1])
print(json.dumps([data['description']('gradient'), data['explanation']('gradient')]))
`, source], { encoding: 'utf8' }));
}

export function figureReply(body, n) {
  const [system] = body.messages, last = body.messages.at(-1);
  if (n === 0 && last.content === question) return answer;
  const task = [null, 'DIAGRAM_JSON', 'PRACTICE_JSON', 'PRACTICE_PATHS_JSON'][n];
  if (!task || system.role !== 'system' || !system.content.startsWith(task + '\n')) throw Error('未预期的图解请求');
  const data = JSON.parse(last.content);
  if (data.target?.question !== question || data.target.answer !== answer || data.history.length) {
    throw Error('本次材料应只包含独立区域内的问答');
  }
  const [scene, lesson] = gradient();
  if (n === 1) return JSON.stringify({ ...scene, mel: lesson });
  const view = data.views?.[0];
  if (view?.title !== scene.title || !view.objects?.some(o => o.id === 'marker')) throw Error('缺少三维标记点');
  if (n === 2) return JSON.stringify({ title: '两步迭代', insufficient: true, items: [exercise] });
  const item = data.exercises?.[0];
  if (item?.question !== exercise.prompt || item.answer.text !== exercise.answer.text) throw Error('练习没有对应原题');
  return JSON.stringify({ routes: [{
    q: item.q, view: view.view, answer: exercise.answer.text, params: { rate: 0.2 },
    trace: [
      [[0, ['origin']], '初值为 4', '以原点为基准读取起点。', '起点为 4', '原点用于参照，标记点从 4 出发。'],
      [[1, ['marker']], exercise.clue, '剩余比例等于一减学习率。', '第一步为 3.2', '学习率给出减少的比例。'],
      [[2, ['marker']], '第一步为 3.2', '再乘一次剩余比例。', '2.56', '只算第一步会少乘一次。'],
    ],
  }] });
}

export async function androidFigure({ device, drawer, press, picture, send, soon }) {
  const { page } = device;
  await drawer('打开区域栏');
  await press('＋ 新建');
  await page.getByRole('textbox', { name: '区域名称' }).fill('三维迭代');
  await press('创建区域');
  await soon(page.locator('.breadcrumbs button.current')).toHaveText('三维迭代');
  await send(question);
  const reply = page.locator('.message.assistant[data-status="completed"]');
  await soon(reply).toContainText(answer);
  await press('图解');
  const figure = page.locator('figure[data-figure-id]');
  const body = figure.locator('.figure-body');
  const progress = figure.getByLabel('演示进度');
  const tool = async name => {
    const button = figure.getByRole('button', { name, exact: true });
    const more = figure.getByRole('button', { name: '更多', exact: true });
    if (!await button.isVisible() && await more.isVisible()) await more.click();
    await button.click();
  };
  await figure.scrollIntoViewIfNeeded();
  await soon(body).toHaveAttribute('data-ready', 'true');
  await soon(body).toHaveAttribute('data-kind', 'scene');
  await soon(body).toHaveAttribute('data-renderer', /^(WebGL2|Canvas 3D)$/);
  await soon(body.locator('.walk-aim')).toContainText('确定一秒内的位置变化');
  await tool('全屏查看');
  await soon(page.locator('dialog:modal')).toBeVisible();
  await tool('从头播放');
  await soon(body).toHaveAttribute('data-playing', 'true');
  await soon(progress).not.toHaveValue('0');
  await tool('暂停');
  await soon(body).toHaveAttribute('data-playing', 'false');
  await progress.fill('0');
  await tool('下一步');
  await soon(progress).toHaveValue('1000');
  await soon(body.locator('.walk-reason')).toContainText('将第一秒代入当前公式');
  await soon(body.locator('.figure-reading')).toContainText('3.2');
  await tool('放大');
  const follow = figure.getByRole('button', { name: '恢复跟随' });
  await soon(follow).toBeVisible();
  await tool('视角复位');
  await soon(follow).toBeHidden();
  await soon(body.locator('.figure-heading')).not.toContainText(/待保存|保存中/);
  await soon(body.locator('canvas[role=img]')).toBeInViewport();
  await picture('三维讲解');
  await device.back();
  await soon(page.locator('dialog:modal')).toHaveCount(0);
  await soon(progress).toHaveValue('1000');

  await press('生题');
  const card = page.locator('.practice-card');
  await soon(card.locator('.practice-stem')).toHaveText(exercise.prompt);
  // 本组只有一道固定题。用正式入口暂停补题，再验证解析和题目与图解的对应关系。
  await press('连续练习 · 暂停');
  await soon(card.getByRole('button', { name: '恢复连续练习' })).toBeVisible();
  await press('给点提示');
  await soon(card.locator('.practice-cue')).toHaveText(exercise.clue);
  await card.locator('.practice-option').filter({ hasText: exercise.answer.text }).click();
  await soon(card.locator('.practice-feedback .practice-result')).toContainText('答对了');
  await soon(card.locator('.practice-feedback .practice-why').first()).toHaveText(exercise.answer.why);
  await soon(card.locator('.practice-summary')).toBeVisible();
  await card.locator('.practice-feedback').scrollIntoViewIfNeeded();
  await soon(card.locator('.practice-feedback')).toBeInViewport({ ratio: 0.98 });
  await picture('练习解析');
  await press('看这题的图解');
  await soon(body.locator('.walk-given')).toContainText(exercise.prompt);
  await tool('回到原图');
  await soon(body.locator('.walk-aim')).toContainText('确定一秒内的位置变化');
  await soon(progress).toHaveValue('1000');
  await tool('移回对话');
  await soon(page.locator('.interaction-sheet')).toHaveCount(0);
}
