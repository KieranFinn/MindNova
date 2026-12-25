import assert from 'node:assert/strict';
import test from 'node:test';
import { once, type Outcome } from '../../src/shared/once.ts';

const LOST = new Error('断了');

/** 引擎那头：依次给出查到的状态。null 是查不到这一次。 */
function engine(states: Array<Outcome | null | Error>, first: () => Promise<string>) {
  const log: string[] = [];
  return {
    log,
    run: () => once({
      send: async () => { log.push('发'); return first(); },
      again: async () => { log.push('取'); return '结果'; },
      look: async () => {
        log.push('查');
        const next = states.shift();
        if (next instanceof Error) throw next;
        return next ?? null;
      },
      isLost: (error) => error === LOST,
      pause: async () => { log.push('等'); },
    }),
  };
}
const lose = () => Promise.reject(LOST);

test('没断线：发一次就完，出了别的错照样报，都不去查', async () => {
  const fine = engine([], async () => '结果');
  assert.equal(await fine.run(), '结果');
  const refused = engine([], () => Promise.reject(new Error('模型没有返回内容')));
  await assert.rejects(refused.run(), /模型没有返回内容/);
  assert.deepEqual([fine.log, refused.log], [['发'], ['发']]);
});

test('断了线：等那一次做完，把结果取回来，不再发第二次', async () => {
  const { log, run } = engine(['running', 'running', 'committed'], lose);
  assert.equal(await run(), '结果');
  assert.deepEqual(log, ['发', '查', '等', '查', '等', '查', '取']);
});

test('断了线、又没做成：如实说，由人决定要不要再来', async () => {
  for (const [state, words] of [['failed', /没有做成/], ['cancelled', /已停止/], ['unknown', /收费/]] as const) {
    const { log, run } = engine([state], lose);
    await assert.rejects(run(), words);
    assert.deepEqual(log, ['发', '查'], state);
  }
});

test('根本没送到：说原来的错误，可以放心重试', async () => {
  const { log, run } = engine([null], lose);
  await assert.rejects(run(), LOST);
  assert.deepEqual(log, ['发', '查']);
});

test('引擎正在重启：查不通就等一等再查，一直查不通才放弃', async () => {
  const back = engine([LOST, LOST, 'committed'], lose);
  assert.equal(await back.run(), '结果');
  const gone = engine(Array.from({ length: 50 }, () => LOST), lose);
  await assert.rejects(gone.run(), LOST);
  assert.ok(gone.log.length < 40);
});
