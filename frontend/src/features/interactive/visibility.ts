import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { FigureKind } from './contract';
import { loadScene } from './renderers';

const watchers = new WeakMap<Element, (near: boolean, visible: boolean) => void>();
const waiting = new Map<Element, () => void>();
let closer: IntersectionObserver | undefined;
let viewport: IntersectionObserver | undefined;
function observer(near: boolean) {
  return new IntersectionObserver(entries => {
    for (const entry of entries) watchers.get(entry.target)?.(near, entry.isIntersecting);
  }, { rootMargin: near ? '300px 0px' : '0px' });
}

const scrollAreas = new WeakMap<Element, IntersectionObserver>();
const panels = new WeakMap<Element, (entry: IntersectionObserverEntry) => void>();
const recent = new Map<Element, () => void>();

function areaObserver(root: Element) {
  const areas = scrollAreas;
  const existing = areas.get(root);
  if (existing) return existing;
  // 以实际滚动容器作为根，避免上层 overflow 裁掉可预加载的区域。
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) panels.get(entry.target)?.(entry);
  }, { root, rootMargin: '760px 0px' });
  areas.set(root, observer);
  return observer;
}

/** 很长的对话中，远处的图只占位。场景、版本和草稿保存在会话里，交互过的最近几张保留控件。 */
export function usePanel(virtual: boolean, pinned: boolean, kind: FigureKind) {
  const ref = useRef<HTMLElement>(null);
  const previous = useRef<number>();
  const [near, show] = useState(!virtual);
  const [retained, keep] = useState(false);
  const touch = () => {
    const element = ref.current;
    if (!virtual || !element) return;
    recent.delete(element);
    recent.set(element, () => { recent.delete(element); keep(false); });
    keep(true);
    if (recent.size > 4) recent.values().next().value?.();
  };
  useLayoutEffect(() => {
    const element = ref.current;
    const root = element?.closest('.message-scroll');
    if (!virtual || !element || !root || !window.IntersectionObserver) { show(true); return; }
    const listener = areaObserver(root);
    panels.set(element, entry => {
      if (entry.isIntersecting) void loadScene(kind);
      else if (entry.boundingClientRect.height && element.querySelector('.figure-body')) {
        previous.current = entry.boundingClientRect.height;
      }
      show(entry.isIntersecting);
    });
    listener.observe(element);
    return () => {
      listener.unobserve(element);
      panels.delete(element);
      recent.delete(element);
    };
  }, [virtual, kind]);
  return { ref, touch, present: !virtual || near || retained || pinned, prepaint: virtual && near, height: previous.current };
}

/** 刚离开屏幕的图短暂停留，折返滚动无需重建。快速滑过长列表时最多留四张。 */
export function useVisible(ref: RefObject<HTMLElement>, panel: RefObject<HTMLElement>, kind: FigureKind, immediate: boolean) {
  const [visible, setVisible] = useState(false);
  const [alive, setAlive] = useState(immediate);
  useLayoutEffect(() => {
    const element = ref.current, body = panel.current;
    if (!element || !body) return;
    if (!window.IntersectionObserver) { setVisible(true); setAlive(true); return; }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inPanel = immediate;
    const drop = () => {
      clearTimeout(timer);
      waiting.delete(element);
    };
    const release = () => { drop(); setAlive(false); };
    watchers.set(element, (near, shown) => {
      if (near) {
        if (shown) void loadScene(kind);
        return;
      }
      // 动画按画布暂停。只剩参数区可见时仍可调整，不能把输入框一起禁用。
      setVisible(shown);
    });
    watchers.set(body, (_, shown) => {
      if (inPanel === shown) return;
      inPanel = shown;
      drop();
      if (shown) { setAlive(true); return; }
      waiting.set(element, release);
      timer = setTimeout(release, kind === 'scene' ? 160 : 240);
      if (waiting.size > 4) waiting.values().next().value?.();
    });
    (closer ??= observer(true)).observe(element);
    (viewport ??= observer(false)).observe(element);
    viewport.observe(body);
    return () => {
      drop();
      watchers.delete(element);
      watchers.delete(body);
      viewport?.unobserve(body);
      closer?.unobserve(element);
      viewport?.unobserve(element);
    };
  }, [ref, panel, kind, immediate]);
  return { visible, alive };
}
