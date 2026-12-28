/**
 * 动效的公共部分。时长和曲线的定义在 styles/tokens.css，这里是脚本里要用到的。
 * 每一处该用哪种，见 DESIGN.md 的「动效」一节。
 */

export const timing = { press: 80, quick: 140, move: 240, travel: 360 } as const;
export const ease = 'cubic-bezier(.2, .78, .2, 1)';

/** 合并一帧内的连续输入。结束拖动时立即落到最后一点，取消或卸载时丢弃。 */
export function perFrame<T>(apply: (latest: T) => void) {
  let latest: T, frame: number | undefined;
  const paint = () => { frame = undefined; apply(latest); };
  function schedule(value: T) {
    latest = value;
    frame ??= requestAnimationFrame(paint);
  }
  function cancel() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }
  return Object.assign(schedule, { cancel, flush() { if (frame !== undefined) { cancel(); paint(); } } });
}

let media: MediaQueryList | undefined;
/** 只申请一次，仍跟随用户后来改变的系统偏好。 */
const preference = () => typeof window !== 'undefined' && window.matchMedia
  ? media ??= window.matchMedia('(prefers-reduced-motion: reduce)') : undefined;
export const calm = () => preference()?.matches ?? true;

/** WebKit 会冻结不可见窗口的时间轴。返回时落在当前布局，不重播离开前的过场。 */
export function watchMotion(page: Document) {
  const settle = () => {
    for (const motion of page.getAnimations()) {
      if (motion.playState === 'running' && motion.playbackRate > 0 &&
          Number.isFinite(motion.effect?.getComputedTiming().endTime)) motion.finish();
    }
  };
  page.addEventListener('visibilitychange', settle);
  preference()?.addEventListener('change', event => { if (event.matches) settle(); });

  // WebKit 中退场的正文仍可响应 Tab。只解锁本次锁住的内容，保留原有的禁用状态。
  const folded = new WeakSet<HTMLElement>();
  page.addEventListener('toggle', event => {
    const details = event.target;
    if (!(details instanceof HTMLDetailsElement)) return;
    for (const item of details.children) {
      if (!(item instanceof HTMLElement) || item.tagName === 'SUMMARY') continue;
      if (details.open) {
        if (folded.delete(item)) item.inert = false;
      } else if (!item.inert) {
        folded.add(item);
        item.inert = true;
      }
    }
  }, true);
}

/** 在一个元素上放一段动画。放完就没了，不改元素本来的样子，被打断也不会停在半路。 */
export function play(element: Element | null | undefined, frames: Keyframe[], options: KeyframeAnimationOptions): Animation | undefined {
  if (!element?.animate) return;
  const id = options.id ?? 'motion';
  element.getAnimations().find(animation => animation.id === id)?.cancel();
  if (calm() || element.ownerDocument.hidden) return;
  return element.animate(frames, { easing: ease, ...options, id });
}
