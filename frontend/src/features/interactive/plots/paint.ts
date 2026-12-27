import type { Frame, Params, Control } from '../contract.ts';

export type Pen = CanvasRenderingContext2D;
export interface Point { x: number; y: number }
export interface Hit extends Point { i: number; rx: number; ry: number }
export type Target = (x: number, y: number) => number;
export const tau = 2 * Math.PI;
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function resolve(controls: Control[], params: Params): Params {
  const next: Params = {};
  for (const { key, min, max, initial } of controls) {
    next[key] = Number.isFinite(params[key]) ? clamp(params[key], min, max) : initial;
  }
  return next;
}

export function fraction(frame: Frame, rate: number) {
  const f = clamp(frame.time * rate - frame.step, 0, 1);
  return f * f * (3 - 2 * f);
}

export function fmt(n: number, places = 3): string {
  if (!Number.isFinite(n)) return '无定义';
  if (n === 0) return '0';
  if (Math.abs(n) >= 1e5 || Math.abs(n) < 10 ** -places) {
    return n.toExponential(2).replace(/\.?0+e/, 'e').replace('e+', 'e');
  }
  return String(Number(n.toFixed(places)));
}

export function nearest(hits: Hit[], x: number, y: number) {
  let score = Infinity, best = -1;
  for (const hit of hits) {
    const dx = Math.abs(x - hit.x), dy = Math.abs(y - hit.y);
    if (dx > hit.rx || dy > hit.ry) continue;
    const distance = (dx / hit.rx) ** 2 + (dy / hit.ry) ** 2;
    if (distance < score) {
      score = distance;
      best = hit.i;
    }
  }
  return best;
}

/** 仅在锚点仍可见时供缩放按钮和快捷键使用。触摸与滚轮始终以指针位置为准。 */
export function visibleAnchor(
  f: Frame, at: Point | undefined, left = 0, top = 31, right = f.width, bottom = f.height,
) {
  if (at && at.x >= left && at.x <= right && at.y >= top && at.y <= bottom) {
    return { x: at.x / f.width, y: at.y / f.height };
  }
}

export function project(frame: Frame, x: number, y: number): Point {
  const { view, width, height } = frame;
  return {
    x: (x - width / 2) * view.zoom + width * (.5 + view.x),
    y: (y - height / 2) * view.zoom + height * (.5 + view.y),
  };
}

export function rect(c: Pen, x: number, y: number, w: number, h: number, r: number) {
  r = Math.max(0, Math.min(w / 2, h / 2, r));
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

export function clipping(c: Pen, x: number, y: number, w: number, h: number) {
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
}

export function path(c: Pen, color: string, weight: number, opacity = 1) {
  const alpha = c.globalAlpha;
  c.globalAlpha = alpha * opacity;
  c.lineWidth = weight;
  c.strokeStyle = color;
  c.stroke();
  c.globalAlpha = alpha;
}

export function line(c: Pen, x1: number, y1: number, x2: number, y2: number, color: string, weight = 1, opacity = 1) {
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(x2, y2);
  path(c, color, weight, opacity);
}

export function fill(c: Pen, color: string | CanvasGradient, opacity = 1) {
  const alpha = c.globalAlpha;
  c.globalAlpha = alpha * opacity;
  c.fillStyle = color;
  c.fill();
  c.globalAlpha = alpha;
}

export function disc(c: Pen, x: number, y: number, radius: number, color: string, opacity = 1) {
  c.beginPath();
  c.arc(x, y, Math.max(.1, radius), 0, tau);
  fill(c, color, opacity);
}

export function marker(c: Pen, x: number, y: number, color: string, bg: string) {
  disc(c, x, y, 11, color, .14);
  disc(c, x, y, 6.5, bg);
  disc(c, x, y, 4.5, color);
}

export function arrow(c: Pen, x: number, y: number, angle: number, color: string, size = 6) {
  const dx = Math.cos(angle) * size, dy = Math.sin(angle) * size;
  c.beginPath();
  c.moveTo(x - dx - dy * .58, y - dy + dx * .58);
  c.lineTo(x, y);
  c.lineTo(x - dx + dy * .58, y - dy - dx * .58);
  path(c, color, 1.7);
}

const family = 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

export function font(c: Pen, size: number, bold = false) {
  c.font = (bold ? '600 ' : '400 ') + size + 'px ' + family;
}

export function fit(c: Pen, text: string, available: number) {
  if (available <= 0) return '';
  if (c.measureText(text).width <= available) return text;
  const chars = Array.from(text);
  let lo = 0, hi = chars.length;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (c.measureText(chars.slice(0, mid).join('') + '…').width <= available) lo = mid;
    else hi = mid;
  }
  return lo > 0 ? chars.slice(0, lo).join('') + '…' : '…';
}

export function label(
  c: Pen, text: string, x: number, y: number, color: string, size = 12,
  align: CanvasTextAlign = 'center', bold = false, width?: number,
) {
  font(c, size, bold);
  c.fillStyle = color;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillText(width === undefined ? text : fit(c, text, width), x, y);
}

/** 每列独立截断，缩窄时不让两段文字相互覆盖。 */
export function header(c: Pen, f: Frame, left: string, right: string, tone = f.palette.accent) {
  const size = f.width > 640 ? 15 : f.width > 320 ? 13 : 12;
  font(c, size, true);
  const rightW = Math.min(f.width * .56, c.measureText(right).width + 1);
  label(c, left, 12, 16, f.palette.ink, size, 'left', true, f.width - 36 - rightW);
  label(c, right, f.width - 12, 16, tone, size, 'right', true, rightW);
}
