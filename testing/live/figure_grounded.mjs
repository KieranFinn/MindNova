// 使用完全相同的八步实测，再独立检查页面上可见的解释。保留旧脚本及其录制指纹。
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { readFile, rename, writeFile } from 'node:fs/promises';

const scenario = process.argv[2];
assert.equal(scenario, 'figure-grounded');
process.argv[2] = 'figure-focus';
await import('./figure_focus.mjs');
const folder = process.env.LIVE_RECORD;
await rename(join(folder, 'figure-focus.webm'), join(folder, scenario + '.webm'));
const read = async name => JSON.parse(await readFile(join(folder, name + '.json'), 'utf8'));
const tour = await read('tour');
const turns = await read('focus');
tour.scenario = scenario;
if (!process.exitCode) {
  const clean = text => text.replace(/[\s$*{}\\]/g, '').replace(/[−－]/g, '-');
  const descent = clean(turns[1].answer);
  const orbit = clean(turns[7].answer);
  // 界面已核对 η=1.5、κ=2、地球质量 10、初速 1.1，因此 x 的倍率 -2，地日质量比约 3e-5。
  const checks = {
    factor: /-2(?![0-9.])/.test(descent),
    diverges: /发散|翻倍|放大|增长|增大|不收敛/.test(descent) && !/不会[振震]荡|单调衰减/.test(descent),
    combined: /日地|太阳|总质量|质量和|引力参数/.test(orbit),
    magnitude: !/三百万分之一|300万分之一|3000000分之一|1\/300万|1\/3000000/.test(orbit)
      && /0\.00[023]|(?:3(?:\.\d+)?(?:e-0?[56]|×10\^?-[56]|万))|33万|三十[三四]万|三万|百万分之[三3]|十万分之[三3]/i.test(orbit),
  };
  tour.verified = checks;
  tour.localCorrections = [descent, orbit].filter(s => s.includes('按本机核算')).length;
  console.log('学习率 1.5，曲率 2，当前倍率 −2。可见解释为', turns[1].answer);
  console.log('相同初速下比较质量，日地总质量变化约 +0.00270%。可见解释为', turns[7].answer);
  console.log('本机替换模型矛盾数字', tour.localCorrections, '次');
  for (const [rule, ok] of Object.entries(checks)) {
    console.log(ok ? '✓' : '×', rule);
    if (!ok) { tour.errors.push(rule); process.exitCode = 1; }
  }
}
await writeFile(join(folder, 'tour.json'), JSON.stringify(tour, null, 2));
