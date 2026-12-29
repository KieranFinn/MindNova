import test from 'node:test';
import assert from 'node:assert/strict';
import { questionTitle, words } from '../../src/shared/words.ts';
import { changedTokens } from '../../src/features/interactive/textChange.ts';
import { startingState, visibleControls } from '../../src/features/interactive/state.ts';
import { findQuote } from '../../src/features/conversation/locate.ts';
import { path } from '../graphics.ts';

test('中英混排可无损拼回，连字符、短词和表情保留，缓存不受调用方修改影响',()=>{
  const text='标准差约为 1.22，Pre-LN 和 Post-LN\n🌙 实验';
  const parts=words(text);
  assert.equal(parts.join(''),text);
  assert.ok(parts.includes('标准差') && parts.includes('Pre-LN') && parts.includes('Post-LN'));
  parts.pop();
  assert.equal(words(text).join(''),text);
});

test('首问优先采用完整句意，长问题保留末尾条件，超长单词按码点截断',()=>{
  assert.equal(questionTitle('  初速度为何变化？\n再举个例子。'),'初速度为何变化');
  assert.equal(questionTitle('保持水平距离相同，灯升高后，影子为什么变短？请用数字举例。'),'灯升高后，影子为什么变短');
  assert.equal(questionTitle('Tell us what you already know, if so, why not?',16),'if so, why not');
  assert.equal(questionTitle('x'.repeat(55)), 'x'.repeat(20));
  assert.equal(questionTitle('🌈'.repeat(21)), '🌈'.repeat(20));
  assert.equal(questionTitle(' Hi! '),'Hi');
  assert.equal(questionTitle('  '),'');
});

test('对照合并短间隔，保留足够长的共同上下文，不切碎原文',()=>{
  for (const pair of [
    ['幅度为 0、均值为 1','幅度为 5、方差为 1'],
    ['A是B','C是D'],
    ['A通过B','C通过D'],
    ['X '+('大气运动 '.repeat(2200))+'🌱','X '+('大气运动 '.repeat(2200))+'🌍'],
  ] as [string,string][]) {
    const runs=changedTokens(pair);
    for (const [index,row] of runs.entries()) {
      assert.equal(row.map(c=>c.text).join(''),pair[index]);
      assert.equal(row.filter(c=>c.changed).length,1);
    }
  }
  assert.deepEqual(changedTokens(['幅度为 0、均值为 1','幅度为 5、方差为 1'])[1].map(t=>t.text),
    ['幅度为 ','5、方差','为 1']);
  assert.equal(changedTokens(['x same words y','p same words q'])[1].filter(c=>c.changed).length,2);
});

test('旧版层级与流程图保留已保存的间距，界面和对比隐藏布局项，网络距离仍可调',()=>{
  for (const kind of ['flow','tree'] as const) {
    const spec={...path,kind};
    assert.equal(startingState(spec,{params:{spacing:1.2}}).params.spacing,1.2);
    assert.ok(visibleControls(spec).every(item=>item.key!=='spacing'));
  }
  assert.deepEqual(visibleControls({...path,kind:'network'}).map(c=>c.key),['distance']);
});

test('搜索定位包含标点的原词，不能落到另一个拼写相似的词或半个表情上',()=>{
  const original='ab 然后 a-b 🌙%_';
  for (const quote of ['a-b','🌙%_']) {
    const start=Array.from(original.slice(0,original.indexOf(quote))).length;
    const result=findQuote(original,quote,{original,start,end:start+Array.from(quote).length});
    assert.equal(original.slice(...result!),quote);
  }
});
