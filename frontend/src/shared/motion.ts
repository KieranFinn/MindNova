/**
 * 动效的公共部分。时长和曲线的定义在 styles/tokens.css，这里是脚本里要用到的那几个。
 * 每一处该用哪种，见 DESIGN.md 的「动效」一节。
 */

/** 系统里关掉了动画的人，一律直接到位。 */
export const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const EASE_OUT = 'cubic-bezier(.22, 1, .36, 1)';
export const EASE_SPRING = 'cubic-bezier(.34, 1.45, .5, 1)';

/** 在一个元素上放一段动画。放完就没了，不改元素本来的样子，被打断也不会停在半路。 */
export function play(element: Element | null | undefined, frames: Keyframe[], options: KeyframeAnimationOptions): Animation | undefined {
  if (!element || calm()) return undefined;
  return element.animate(frames, { easing: EASE_OUT, ...options });
}
