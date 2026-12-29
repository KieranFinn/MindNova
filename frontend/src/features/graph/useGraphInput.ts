import { useEffect, useId, useState, type KeyboardEvent, type RefObject } from 'react';
import { useStoreApi } from '@xyflow/react';
import { isComposingKey, isSubmitKey } from '../../shared/keyboard';
import { useEvent } from '../../shared/useEvent';
import { NODE_SIZE, type Point, type Size } from './layout';
import { neighbor, reveal, zoomAt } from './navigation';
import { isInView, type Viewport } from './viewport';
import type { Camera } from './useCamera';

interface Inputs {
  dots?: boolean;
  box: RefObject<HTMLDivElement>;
  places: Map<string, Point>;
  active: string | null;
  open: Size;
  camera: Camera;
  remember: (viewport: Viewport) => void;
  select: (id: string) => void;
  menu?: (id: string, at: Point) => void;
}

const arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageDown', 'PageUp'];

export function useGraphInput({ box, places, active, open, camera, remember, select, menu, dots }: Inputs) {
  const prefix = useId();
  const [cursor, move] = useState<{ id: string; active: string | null }>();
  const id = cursor && cursor.active === active && places.has(cursor.id) ? cursor.id
    : active && places.has(active) ? active : places.keys().next().value;
  const see = (key: string) => {
    const at = places.get(key)!;
    const before = camera.current();
    if(dots) {
      const x=(at.x+NODE_SIZE.width/2)*before.zoom+before.x;
      const y=(at.y+NODE_SIZE.height/2)*before.zoom+before.y;
      if(x>=10&&x<=open.width-10&&y>=10&&y<=open.height-10)return;
    }
    if (isInView(at, before, open)) return;
    const next = reveal(at, before, open);
    camera.move(next, 0);
    remember(next);
  };
  const keydown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.defaultPrevented || !id || event.metaKey || event.ctrlKey
      || event.altKey || isComposingKey(event.nativeEvent)) return;
    if (menu && ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu')) {
      event.preventDefault();
      if (event.repeat) return;
      see(id);
      const at = places.get(id)!;
      const { x, y, zoom } = camera.current();
      const bounds = event.currentTarget.getBoundingClientRect();
      menu(id, { x: bounds.left + x + (at.x + NODE_SIZE.width / 2) * zoom,
        y: bounds.top + y + (at.y + NODE_SIZE.height / 2) * zoom });
      return;
    }
    if (event.shiftKey) return;
    if (arrows.includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      const next = neighbor(places, id, event.key);
      if (next) { see(next); move({ id: next, active }); }
    } else if (isSubmitKey(event.nativeEvent) || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) select(id);
    }
  };

  const store = useStoreApi();
  const scale = useEvent((event: MouseEvent, factor: number) => {
    const el = box.current;
    if (!el || !(factor > 0)) return;
    const bounds = el.getBoundingClientRect();
    const center = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    const { minZoom, maxZoom } = store.getState();
    const next = zoomAt(camera.interrupt(true) ?? camera.current(), center, factor, minZoom, maxZoom);
    camera.move(next, 0);
    remember(next);
  });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // 触摸和触控板的 Ctrl+wheel 交给 React Flow。补上 ⌘+wheel 及桌面 WebKit 的原生手势。
    const controller = new AbortController();
    const options = { passive: false, capture: true, signal: controller.signal };
    let previous = 0;
    el.addEventListener('wheel', event => {
      if (!event.metaKey && !previous) return;
      event.preventDefault();
      event.stopPropagation();
      if (!previous) scale(event, 2 ** (-event.deltaY * (event.deltaMode === 1 ? .05 : event.deltaMode ? 1 : .002)));
    }, options);
    const gesture = (event: Event) => {
      event.preventDefault();
      if (event.type === 'gestureend') { previous = 0; return; }
      const step = event as MouseEvent & { scale: number };
      if (!(step.scale > 0)) return;
      if (event.type === 'gesturechange' && previous) scale(step, step.scale / previous);
      previous = step.scale;
    };
    window.addEventListener('blur', () => { previous = 0; }, options);
    for (const name of ['gesturestart', 'gesturechange', 'gestureend']) el.addEventListener(name, gesture, options);
    return () => controller.abort();
  }, [box, scale]);

  return {
    id, prefix,
    props: {
      role: 'listbox', tabIndex: id ? 0 : -1, 'aria-label': '图谱节点',
      'aria-activedescendant': id ? prefix + id : undefined,
      'aria-keyshortcuts': 'ArrowUp ArrowDown ArrowLeft ArrowRight Enter' + (menu ? ' Shift+F10' : ''),
      onKeyDown: keydown,
      onFocus: (event: React.FocusEvent<HTMLDivElement>) => {
        if (id && event.target === event.currentTarget && (!dots||event.currentTarget.matches(':focus-visible'))) see(id);
      },
    },
  };
}
