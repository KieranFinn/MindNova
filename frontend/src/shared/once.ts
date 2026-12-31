/** 一次付费请求最后怎么样了。 */
export type Outcome = 'running' | 'committed' | 'failed' | 'cancelled' | 'unknown';
export class UnconfirmedReceipt extends Error {}

const ENDINGS = {
  failed: '这一次没有做成，请重新点一次',
  cancelled: '已停止',
  unknown: '做到一半程序退出了，不知道模型有没有收费。要再来一次，请重新点',
};
/** 引擎意外退出后会自己重开。查不通就再等等，连着这么多次都不通才算了。 */
const PATIENCE = 12;

interface Attempt<T> {
  send: () => Promise<T>;
  /** 已经做成的，怎么把结果取回来。 */
  again: () => Promise<T>;
  /** 查那一次做到了哪一步；引擎没有它的记录就是 null。 */
  look: () => Promise<Outcome | null>;
  /** 是断了线，不是引擎给了答复。 */
  isLost: (error: unknown) => boolean;
  pause: () => Promise<void>;
}

/** 会花钱的请求只发一次。断了线就去问那一次做成没有，绝不悄悄再发。 */
export async function once<T>({ send, again, look, isLost, pause }: Attempt<T>): Promise<T> {
  try {
    return await send();
  } catch (lost) {
    if (!isLost(lost)) throw lost;
    for (let silent = 0; ; await pause()) {
      let outcome: Outcome | null;
      try {
        outcome = await look();
      } catch (error) {
        if (!isLost(error) || ++silent > PATIENCE) throw error;
        continue;
      }
      silent = 0;
      if (outcome === null) throw lost; // 根本没送到
      if (outcome === 'committed') return again();
      if (outcome === 'unknown') throw new UnconfirmedReceipt(ENDINGS.unknown);
      if (outcome !== 'running') throw new Error(ENDINGS[outcome]);
    }
  }
}
