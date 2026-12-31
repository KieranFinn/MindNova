export const figureQuestion = '请用三维小球演示梯度下降与学习率变化';
export const figureAnswer = '对函数 x²/2 做梯度下降，初值为 4，每秒更新一次。每次把横坐标乘以 1−η，学习率 η 默认为 0.2。';
export const sortQuestion = '请用末尾元素作基准，演示 [3, 1, 2] 的快速排序。';
export const sortAnswer = '先以 2 为基准，3 比它大，1 比它小。把小的放在左边，大的放在右边，得到 [1, 2, 3]。';
const exercise = {
  mode: '巩固', topic: '两步迭代后的横坐标', clue: '学习率为 0.2',
  prompt: '初值为 4，学习率为 0.2，每步乘以 1−η，两步后横坐标是多少？',
  answer: { text: '2.56', why: '每步乘以 0.8，两步后得到 4 × 0.8 × 0.8。' },
  others: [
    { text: '3.2', why: '只乘了一次，得到第一步的位置。' },
    { text: '0.16', why: '每步乘的是剩余比例，不能直接乘学习率。' },
  ],
};

// 只模拟模型返回的页面。Three.js、标准播放器、讲解通信和快排算法由安装包提供。
const gradient = `<!doctype html><html><body><script>
let ball;
Studio.scene({
  intro:{look:'小球会走到哪里？',why:'从右边出发，每一步缩短与原点的距离。'},
  chapters:['第一步','第二步'],span:6,minHeight:4,shots:[[0,0,0,0,1,-.2,.2],[2,0,0,0,1.2,0,.3]],
  init(s){s.rod([-2,0,0],[2,0,0],.04,0x708080);ball=s.ball(2,0,0,.2,0x38a58d)},
  update(t,s){
    const x=4*Math.pow(.8,t);
    ball.position.x=x-2;
    s.label('原点',[-2,0,0],[0,26]);
    s.label(x.toFixed(2),[x-2,0,0],[0,-28]);
    return {look:t<2?'小球靠近原点':'两步走到 2.56',why:'每次只剩上次距离的八成。',at:[x-2,0,0]}
  }
});
</script></body></html>`;
const sort = '<!doctype html><html><body><script>Studio.quickSort({values:[3,1,2],pivot:"last"})</script></body></html>';

export function figureReply(body, n) {
  const [system] = body.messages, last = body.messages.at(-1);
  const [question, answer] = n < 3 ? [figureQuestion, figureAnswer] : [sortQuestion, sortAnswer];
  if ((n === 0 || n === 3) && last.content === question) return answer;
  const data = JSON.parse(last.content);
  if (system.role !== 'system' || data.target?.question !== question || data.target.answer !== answer || data.history.length) {
    throw Error('本次材料应只包含独立区域内的问答');
  }
  if (n === 2 && system.content.startsWith('PRACTICE_JSON\n') && !data.views && data.avoid?.length === 0) {
    return JSON.stringify({ title: '两步迭代', insufficient: true, items: [exercise] });
  }
  if ((n === 1 || n === 4) && data.summary?.replace(/。\s+/g, '。') === answer && system.content.includes('MindNova Studio')
    && system.content.includes(n === 1 ? 'Studio.scene' : 'Studio.quickSort')) return n === 1 ? gradient : sort;
  throw Error('未预期的图解请求');
}

const button = (context, name) => context.getByRole('button', { name, exact: true });

async function create({ device, drawer, press, send, soon }, title, question, answer) {
  const { page } = device;
  await drawer('打开区域栏');
  await press('＋ 新建');
  await page.getByRole('textbox', { name: '区域名称' }).fill(title);
  await press('创建区域');
  await soon(page.locator('.breadcrumbs button.current')).toHaveText(title);
  await send(question);
  const reply = page.locator('.message.assistant[data-status="completed"]');
  await soon(reply).toContainText(answer);
  await press('图解');
  const panel = reply.locator('.studio-page');
  await panel.scrollIntoViewIfNeeded();
  const frame = panel.locator('iframe');
  await soon(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  const child = frame.contentFrame();
  return { panel, child, lesson: panel.locator('.studio-lesson'), progress: child.getByLabel('演示进度') };
}

async function scenePractice(context) {
  const { device, press, picture, soon } = context;
  const { page } = device;
  const { panel, child, lesson, progress } = await create(context, '三维迭代', figureQuestion, figureAnswer);
  await soon(child.locator('#world')).toBeVisible();
  await soon(child.locator('.mn-guide')).toContainText('小球会走到哪里');
  await button(panel, '全屏').click();
  await soon(page.locator('dialog:modal')).toBeVisible();
  await button(child, '播放').click();
  await soon(progress).not.toHaveValue('0');
  await button(child, '暂停').click();
  await progress.fill('0');
  await button(child, '下一步').click();
  await soon(progress).toHaveValue('1');
  await button(child, '放大').click();
  await soon(child.locator('#follow')).toHaveAttribute('aria-pressed', 'false');
  await button(child, '复位').click();
  await button(child, '跟随').click();
  await soon(child.locator('#follow')).toHaveAttribute('aria-pressed', 'true');
  await picture('三维讲解');
  device.rotate(1);
  await soon.poll(() => page.evaluate(() => innerWidth > innerHeight)).toBe(true);
  const study = page.locator('dialog:modal .studio-study-toggle');
  await soon(study).toBeVisible();
  await soon.poll(async () => {
    const plot = await child.locator('#viewport').boundingBox();
    const text = await child.locator('.mn-guide').boundingBox();
    const controls = await child.locator('.mn-transport').boundingBox();
    const area = await panel.locator('iframe').boundingBox();
    return !!(plot && text && controls && area && text.x >= plot.x + plot.width - 1 &&
      controls.y + controls.height <= area.y + area.height + 2 && plot.height >= 145);
  }).toBe(true);
  await soon(progress).toHaveValue('1');
  await soon(panel.locator('.html-notice')).toHaveCount(0);
  await picture('横屏图解');
  await study.click();
  await soon(lesson).toBeVisible();
  await study.click();
  await soon(lesson).toBeHidden();
  device.rotate(0);
  await soon.poll(() => page.evaluate(() => innerWidth < innerHeight)).toBe(true);
  await soon(progress).toHaveValue('1');
  await soon(panel.locator('.html-notice')).toHaveCount(0);
  await device.back();
  await soon(page.locator('dialog:modal')).toHaveCount(0);
  await soon(progress).toHaveValue('1');

  await press('生题');
  const card = page.locator('.practice-card');
  await soon(card.locator('.practice-stem')).toHaveText(exercise.prompt);
  await press('连续练习 · 暂停');
  await soon(button(card, '恢复连续练习')).toBeVisible();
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
  await soon(lesson).toContainText(exercise.prompt);
  await button(child, '下一步').click();
  await soon(child.locator('.mn-guide')).toContainText('两步走到 2.56');
  await button(lesson, '关联当前步骤').click();
  await soon(button(lesson, '重播关联步骤')).toBeVisible();
  await button(lesson, '回到练习').click();
  await button(child, '上一步').click();
  await soon(progress).toHaveValue('1');
  await press('看这题的图解');
  await soon(progress).toHaveValue('2');
  await button(lesson, '回到练习').click();
}

async function sortLesson(context) {
  const { device: { page }, soon, picture } = context;
  const { panel, child, lesson, progress } = await create(context, '快速排序', sortQuestion, sortAnswer);
  const values = child.getByLabel('初始数列');
  const notes = lesson.locator('summary');
  await soon(values).toHaveValue('3, 1, 2');
  await button(lesson, '先猜一下').click();
  await soon(lesson).toContainText('接下来检查的 3');
  await button(lesson, '右组').click();
  await soon(lesson.getByRole('status')).toContainText('猜对了。3 大于基准');
  await soon(notes).toHaveText('复看 · 1');
  await button(lesson, '播放验证').click();
  await soon(progress).not.toHaveValue('0');
  await button(child, '暂停').click();
  await progress.fill('1');
  await soon(child.locator('.mn-guide')).toContainText('3 比 2 大');
  await button(lesson, '记住这步').click();
  await soon(notes).toHaveText('复看 · 2');
  await values.fill('2，3，1');
  await values.blur();
  await button(child, '重排演示').click();
  await soon(progress).toHaveValue('0');
  await soon(child.locator('.mn-guide')).toContainText('最右边的 1');
  await notes.click();
  const checkpoint = lesson.locator('details > div').filter({ hasText: '3 比 2 大' });
  await button(checkpoint, '对照').click();
  await soon(lesson).toContainText('当前 · 第 1 步');
  await button(lesson, '切换对照').click();
  await soon(values).toHaveValue('3, 1, 2');
  await soon(progress).toHaveValue('1');
  await button(lesson, '切换对照').click();
  await soon(values).toHaveValue('2，3，1');
  await button(lesson, '结束对照').click();

  // 重开隔离页会清空页面输入。宿主重新读出已保存的步骤，复看时恢复对应参数。
  await button(panel, '重新开始').click();
  await soon(lesson.locator('details')).not.toHaveAttribute('open', '');
  await soon(notes).toHaveText('复看 · 2');
  await notes.click();
  await checkpoint.getByRole('button', { name: /第 2 步/ }).click();
  await soon(progress).toHaveValue('1');
  await picture('快排复看');
  await button(lesson, '问这一步').click();
  const draft = page.getByRole('textbox', { name: '输入消息' });
  await soon(draft).toHaveValue(/图解第 2 步.*3 比 2 大.*3, 1, 2/);
  await soon(page.locator('.message.user')).toHaveCount(1);
  await draft.fill('');
  await draft.blur();
}

export async function androidFigure(context) {
  await scenePractice(context);
  await sortLesson(context);
}
