import type { FigureSpec, View } from './contract.ts';
import { sceneOriginY } from './cameraMotion.ts';
import { clamp } from './scalar.ts';
import { isComposingKey } from '../../shared/keyboard.ts';
import type { Player } from './player.ts';
import type { FigureState } from './state.ts';

type Point = { x: number; y: number };
export function nextObject(spec:FigureSpec,{view,tour,series}:FigureState,delta:number) {
  const count=spec.kind==='scene' ? spec.objects.length : series?.length ?? (spec.nodes ?? spec.values!).length;
  const id=spec.nodes && view.selected<0 ? tour.path[tour.index] : view.selected;
  return id<0 || id>=count ? (delta<0 ? count-1 : 0) : (id+delta+count)%count;
}

export const canvasKeys = 'Space PageUp PageDown Home F ArrowLeft ArrowRight ArrowUp ArrowDown [ ] + -';
export function canvasHelp(spec:FigureSpec) {
  const drag = spec.kind==='scene' ? '拖动旋转，中键或按住 Option / Shift 拖动平移，双击聚焦或复位，F 聚焦所选部件'
    : spec.nodes && spec.walk ? '点选节点查看案例步骤或对照理由，拖动平移'
    : spec.nodes ? '点选节点切换讲解路径，拖动平移' : '拖动平移，点选查看数值';
  const description = spec.kind==='scene' ? spec.objects.filter(o=>o.name).map(o=>o.name).join('、')
    : spec.nodes ? spec.nodes.join('、')
    : spec.values?.map((v,i)=>(spec.labels?.[i] ?? '第 '+(i+1)+' 项')+' '+v).join('，');
  const instructions = drag + '。双指捏合或按住 ⌘ / Ctrl 滚动缩放。聚焦图示后，空格播放或暂停，'
    + 'Page Up / Page Down 单步，方向键移动，+ / − 缩放，Home 复位，[ / ] 依次选取对象。';
  return { description, instructions };
}

type Target = {
  view: () => View;
  player: Player;
  move: (view: View, wheel?: boolean) => void;
  pick: (x: number, y: number) => void;
  finish: () => void;
};

function nudge(v: number, delta: number) { return clamp(v + delta, -10, 10); }
export function pan(view: View, x: number, y: number, rotate: boolean) {
  if (rotate) return {
    ...view, yaw: (view.yaw + x * 5) % (Math.PI * 2),
    pitch: clamp(view.pitch + y * 3, -Math.PI / 2, Math.PI / 2),
  };
  return { ...view, x: nudge(view.x, x), y: nudge(view.y, y) };
}

export function zoom(view: View, factor: number, anchorX = .5, anchorY = .5, spatial = false) {
  const z = clamp(view.zoom * factor, .25, 10);
  const relative = 1 - z / view.zoom;
  return {
    ...view, zoom: z,
    x: nudge(view.x, (anchorX - .5 - view.x) * relative),
    y: nudge(view.y, (anchorY - (spatial ? sceneOriginY : .5) - view.y) * relative),
  };
}

/** 普通滚轮永远留给对话。触摸竖滑滚动，捏合和全屏拖动在画布上进行。 */
export function gestures(canvas: HTMLCanvasElement, rotate: boolean, target: Target) {
  const points = new Map<number, Point>();
  let start: Point | undefined;
  let dragged = false, translating = false;
  let size: DOMRect;
  const point = (e: PointerEvent) => ({ x: e.clientX - size.left, y: e.clientY - size.top });
  const down = (event: PointerEvent) => {
    if (![0,1].includes(event.button) || points.size >= 2) return;
    if(event.button===1)event.preventDefault();
    size = canvas.getBoundingClientRect();
    if (!size.width || !size.height) return;
    const p = point(event);
    if (!points.size) {
      start = p; dragged = false; translating=event.button===1||event.altKey||event.shiftKey;
    } else { dragged = true; }
    points.set(event.pointerId, p);
    canvas.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    const before = points.get(event.pointerId);
    if (!before) return;
    const p = point(event);
    if (!dragged && start && Math.hypot(p.x - start.x, p.y - start.y) < 3) return;
    dragged = true;
    points.set(event.pointerId, p);
    if (points.size === 2) {
      const other = [...points.values()].find(value => value !== p)!;
      const distance = (a: Point) => Math.max(2, Math.hypot(a.x - other.x, a.y - other.y));
      target.move(zoom(target.view(), distance(p) / distance(before), other.x / size.width, other.y / size.height, rotate));
    } else target.move(pan(target.view(), (p.x - before.x) / size.width,
      (p.y - before.y) / size.height, rotate && !translating && !event.altKey && !event.shiftKey));
  };
  const up = (event: PointerEvent) => {
    if (!points.delete(event.pointerId)) return;
    if (!dragged && !translating && event.type === 'pointerup') {
      const p = point(event);
      target.pick(p.x, p.y);
    }
    if (!points.size) target.finish();
  };
  const focus = (event:MouseEvent) => {
    if(!rotate||event.button!==0||event.altKey||event.shiftKey)return;
    const rect=canvas.getBoundingClientRect();
    target.player.focusPoint(event.clientX-rect.left,event.clientY-rect.top);
  };
  const wheel = (event: WheelEvent) => {
    if (!(event.ctrlKey || event.metaKey || event.altKey || canvas.closest?.('.expanded,.dock-figure'))) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 2 ? rect.height : event.deltaMode ? 16 : 1);
    if (!delta) return;
    target.move(zoom(target.view(), Math.exp(clamp(-delta * .005, -.5, .5)),
      (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height, rotate), true);
  };
  const key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || isComposingKey(event)) return;
    const { key } = event, { player } = target;
    const x = key==='ArrowLeft' ? -1 : key==='ArrowRight' ? 1 : 0;
    const y = key==='ArrowUp' ? -1 : key==='ArrowDown' ? 1 : 0;
    // 只有明确的视角操作才能接管自动镜头。焦点跳转、选字和其他按键原样交给宿主。
    if (x || y) player.nudge(x*.05,y*.05,rotate && !event.shiftKey);
    else if (key==='+' || key==='=' || key==='-') player.zoom(key==='-' ? 1/1.2 : 1.2);
    else if (rotate && key.toLowerCase()==='f') player.focusPoint();
    else if (key==='Home') player.home();
    else if (event.shiftKey) return;
    else if (key===' ') { if (!event.repeat) player.toggle(); }
    else if (key==='PageDown' || key==='PageUp') player.step(key==='PageDown' ? 1 : -1);
    else if (key==='[' || key===']') player.cycle(key==='[' ? -1 : 1);
    else return;
    event.preventDefault();
  };
  canvas.addEventListener('dblclick',focus);
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(event, up);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('keydown', key);
  return () => {
    canvas.removeEventListener('dblclick',focus);
    canvas.removeEventListener('pointerdown', down);
    canvas.removeEventListener('pointermove', move);
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.removeEventListener(event, up);
    canvas.removeEventListener('wheel', wheel);
    canvas.removeEventListener('keydown', key);
    for (const id of points.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    points.clear();
  };
}
