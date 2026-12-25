import type { Point } from '../graph/layout';

export interface Body { at: Point; speed: Point }

/** 手感：跟得紧，停得稳。临界阻尼，不会冲过头再晃回来。 */
const STIFFNESS = 900;
const DAMPING = 60;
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

export const resting = (body: Body, target: Point) =>
  Math.hypot(target.x - body.at.x, target.y - body.at.y) < 0.8 && Math.hypot(body.speed.x, body.speed.y) < 14;
