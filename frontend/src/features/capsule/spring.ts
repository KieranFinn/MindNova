import type { Point } from '../graph/layout';

export interface Body { at: Point; speed: Point }

/** 手感：跟得紧，又带一点点惯性。阻尼比约 0.8，停下来时只轻轻晃一下。 */
const STIFFNESS = 520;
const DAMPING = 36;
/** 一步太长会算飞，掉帧时拆成几小步。 */
const STEP = 1 / 120;

/** 被弹簧拉着，往 target 走 seconds 秒。 */
export function pull({ at, speed }: Body, target: Point, seconds: number): Body {
  let [x, y, vx, vy] = [at.x, at.y, speed.x, speed.y];
  for (let rest = Math.min(seconds, 0.1); rest > 0; rest -= STEP) {
    const dt = Math.min(rest, STEP);
    vx += ((target.x - x) * STIFFNESS - vx * DAMPING) * dt;
    vy += ((target.y - y) * STIFFNESS - vy * DAMPING) * dt;
    x += vx * dt;
    y += vy * dt;
  }
  return { at: { x, y }, speed: { x: vx, y: vy } };
}

/** 横着甩得越快，歪得越多，最多这么多度。 */
export const tilt = (body: Body) => Math.max(-9, Math.min(9, body.speed.x * 0.007));

export const resting = (body: Body, target: Point) =>
  Math.hypot(target.x - body.at.x, target.y - body.at.y) < 0.8 && Math.hypot(body.speed.x, body.speed.y) < 14;
