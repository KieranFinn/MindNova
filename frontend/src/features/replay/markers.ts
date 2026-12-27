import { toneOf, type Frame, type StepTone } from './frames.ts';

/** 长记录的结构变化仍然很多时，刻度之间留出空隙，优先画出删除和收获。滑块始终能停在任意一步。 */
const CROWDED = 240;
const MIN_GAP = 5;
const priority: Record<StepTone, number> = { minor: 0, talk: 0, grow: 1, gain: 2, cut: 3 };

export function markers(frames: Pick<Frame, 'step'>[], width: number) {
  const gap = frames.length > CROWDED ? MIN_GAP * (frames.length - 1) / Math.max(width, 1) : 0;
  const result: Array<{ seq: number; position: number; tone: StepTone }> = [];
  frames.forEach(({ step }, position) => {
    const tone = toneOf(step);
    if (gap && !priority[tone]) return;
    const earlier = result[result.length - 1];
    if (earlier && position - earlier.position < gap) {
      if (priority[tone] <= priority[earlier.tone]) return;
      result.pop();
    }
    result.push({ seq: step.seq, position, tone });
  });
  return result;
}
