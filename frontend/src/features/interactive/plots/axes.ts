import type { Frame } from '../contract.ts';
import { clamp, fmt, font, label, line, project, tau, type Pen } from './paint.ts';

type Limits = [number, number];
export type Curve = (x: number) => number;
export type GraphSpace = ReturnType<typeof graphSpace>;

export function extent(fn: Curve): Limits {
  // 用中央分位估计常见取值，防止正切函数单个接近极点的样本把整幅图压平。
  const values: number[] = [];
  for (let i = -64; i <= 64; i++) {
    const y = fn(i / 64 * tau);
    if (Number.isFinite(y) && Math.abs(y) < 1e100) values.push(y);
  }
  if (!values.length) return [-1.5, 1.5];
  values.sort((a, b) => a - b);
  const high = values.length - 1, tail = Math.floor(values.length * .06);
  const a = values[tail], b = values[high - tail];
  const span = Math.max(.05, b - a);
  const low = Math.max(values[0], a - span * .35);
  const upper = Math.min(values[high], b + span * .35);
  const peak = Math.max(1.5, Math.abs(low) * 1.14, Math.abs(upper) * 1.14);
  if (low >= 0 && upper > 1.5) return [-.1 * peak, peak];
  if (upper <= 0 && low < -1.5) return [-peak, .1 * peak];
  return [-peak, peak];
}

export function ticks(lo: number, hi: number, divisions: number) {
  const ideal = (hi - lo) / Math.max(1, divisions);
  if (!Number.isFinite(ideal) || ideal <= 0) return [];
  const order = 10 ** Math.max(-323, Math.floor(Math.log10(ideal)));
  const norm = ideal / order;
  const step = order * (norm < 1.4 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10);
  const first = Math.ceil(lo / step - 1e-9);
  const result: number[] = [];
  for (let n = 0; n < 24; n++) {
    const x = (first + n) * step;
    if (x > hi + 1e-9 * step) break;
    result.push(Number(x.toPrecision(12)));
  }
  return result;
}

export function graphBounds(f: Frame, peak: number) {
  return { left: peak >= 100 || peak < 1 ? 64 : 42, top: 38, right: f.width - 16, bottom: f.height - 26 };
}

export function graphSpace(f: Frame, [x0, x1]: Limits, [y0, y1]: Limits) {
  const { view } = f;
  const { left, top, right, bottom } = graphBounds(f, Math.max(Math.abs(y1), Math.abs(y0)));
  const sx = (right - left) * view.zoom / (x1 - x0), sy = (bottom - top) * view.zoom / (y1 - y0);
  const middle = project(f, (left + right) / 2, (bottom + top) / 2);
  const cx = middle.x - (x1 + x0) / 2 * sx;
  const cy = middle.y + (y1 + y0) / 2 * sy;
  return {
    left, right, top, bottom,
    x: (x: number) => cx + x * sx, y: (y: number) => cy - y * sy,
    readX: (x: number) => (x - cx) / sx, readY: (y: number) => (cy - y) / sy,
    inside: (x: number, y: number) => x >= left && x <= right && y >= top && y <= bottom,
  };
}

/** 数字刻度不截尾，尤其不能将负号或科学记数法的指数裁掉。 */
export function axisNumber(c: Pen, value: number, x: number, y: number, color: string) {
  const text = fmt(value, 5);
  font(c, 12);
  c.fillStyle = color;
  c.textAlign = 'right';
  c.textBaseline = 'middle';
  c.fillText(text, x, y, Math.max(8, x - 2));
}

export function drawAxes(c: Pen, f: Frame, g: GraphSpace) {
  const { palette: p } = f, { left, right, top, bottom, x, y, readX, readY } = g;
  const pitch = clamp(Math.ceil((right - left) / 55), 4, 16);
  let end = -1;
  font(c, 12);
  for (const n of ticks(readX(left), readX(right), pitch)) {
    const at = x(n);
    line(c, at, top, at, bottom, n === 0 ? p.muted : p.grid, 1, n === 0 ? .6 : .75);
    const text = fmt(n, 4), half = c.measureText(text).width / 2;
    const center = clamp(at, half + 2, f.width - 3 - half);
    if (center - half <= end) continue;
    label(c, text, center, bottom + 14, p.muted);
    end = center + half + 7;
  }
  for (const n of ticks(readY(bottom), readY(top), Math.min(12, Math.round((bottom - top) / 44)))) {
    const at = y(n);
    line(c, left, at, right, at, n === 0 ? p.muted : p.grid, 1, n === 0 ? .6 : .75);
    axisNumber(c, n, left - 7, at, p.muted);
  }
}

/** 采样密度与画布宽度关联，缩放时重算。对大斜率补测中点，把跳变与真正的直线分开。 */
export function graphSamples(g: GraphSpace, fn: Curve): Float64Array {
  const width = g.right - g.left;
  const n = Math.ceil(clamp(width * 1.5, 192, 1800));
  const pixels = new Float64Array(n + 1);
  let previous = NaN;
  for (let i = 0; i <= n; i++) {
    const y = g.y(fn(g.readX(g.left + i * width / n)));
    let broken = !Number.isFinite(y);
    if (Number.isFinite(previous) && !broken && Math.abs(y - previous) > 6) {
      const m = g.y(fn(g.readX(g.left + (i - .5) * width / n)));
      // 间断点位于相邻采样之间时，中点通常越界或恰好落在一个分支上。
      broken = !Number.isFinite(m) || m <= Math.min(y, previous) || m >= Math.max(y, previous);
    }
    pixels[i] = broken ? NaN : clamp(y, -100000, 100000);
    previous = y;
  }
  return pixels;
}
