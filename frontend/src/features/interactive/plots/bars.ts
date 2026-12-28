import type { FigureSpec, Frame, Scene } from '../contract.ts';
import { axisNumber, ticks } from './axes.ts';
import {
  clamp, clipping, fill, fmt, header, label, line, nearest, path, project, rect,
  visibleAnchor, type Hit, type Pen, type Point,
} from './paint.ts';

/** 先将数值除以量级，再换算为像素，避免亚正规数的倒数溢出。 */
export function barAxis(f: Frame, values: number[], zoom: number) {
  const { width, height } = f;
  const min = Math.min(0, ...values), max = Math.max(0, ...values);
  const peak = Math.max(-min, max);
  const unit = peak ? 10 ** Math.max(-323, Math.floor(Math.log10(peak))) : 1;
  const low = min / unit, high = max / unit;
  const top = 52, bottom = height - (min < 0 ? 53 : 42);
  const left = peak >= 100 || (peak > 0 && peak < 1) ? 64 : 42;
  const stride = (width - left - 8) / values.length;
  const scale = (bottom - top) / (high - low || 1);
  const zero = bottom + low * scale;
  const at = project(f, left, zero);
  const x = (i: number) => at.x + (i + .5) * stride * f.view.zoom;
  const step = scale * f.view.zoom * zoom;
  const y = (v: number) => at.y - v / unit * step;
  const divisions = Math.min(12, Math.round((bottom - top) / 40));
  const marks = ticks((at.y - bottom - 6) / step, (at.y - top + 6) / step, divisions);
  return { x, y, stride: stride * f.view.zoom, left, marks: [...new Set(marks.map(n => n * unit))] };
}

function chartSpace(c: Pen, f: Frame, values: number[], zoom: number) {
  const axis = barAxis(f, values, zoom);
  const { marks, left, y } = axis, { palette: p } = f;
  for (const n of marks) {
    line(c, left, y(n), f.width - 4, y(n), n === 0 ? p.muted : p.grid, n === 0 ? 1.4 : 1, .75);
    axisNumber(c, n, left - 7, y(n), p.muted);
  }
  return axis;
}

export function barScene(c: Pen, spec: FigureSpec): Scene {
  const values = spec.values!;
  const ids = values.map((_, index) => index);
  const hits: Hit[] = [];
  let anchor: Point | undefined;
  return {
    pick: (x, y) => nearest(hits, x, y),
    zoomAnchor: () => anchor,
    draw(f) {
      hits.length = 0;
      anchor = undefined;
      const { palette: p, width, height, step, params, view } = f;
      const selected = view.selected < ids.length ? view.selected : -1;
      const group = f.direction?.chapter.focus;
      const active = selected >= 0 ? selected : group?.[0] ?? (step > 0 ? step - 1 : -1);
      const current = ids.indexOf(active), title = (i: number) => spec.labels?.[i] || '第 ' + (i + 1) + ' 项';
      const chosen = current >= 0 ? title(active) + '　' + String(values[active]) : '';
      if (current < 0) header(c, f, ids.length + ' 个值', '最大值 ' + fmt(Math.max(...values)));
      else header(c, f, title(active), fmt(values[active]));
      const { x, y, left, stride } = chartSpace(c, f, values, params.scale);
      const bar = clamp(stride * .64, 1.5, 78 * view.zoom);
      const zero = y(0), tickEvery = Math.max(1, Math.ceil(26 / stride));
      clipping(c, left, 32, width - left, height - 61);
      ids.forEach((id, i) => {
        const value = values[id];
        const px = x(i);
        const py = y(value);
        if (px + bar / 2 < left || px - bar / 2 > width) return;
        const color = value < 0 ? p.danger : p.accent;
        const focus = id === active;
        const comparing = group?.includes(id) && !focus;
        const quiet = f.direction?.tour.mode === 'guide' && !comparing && !focus;
        const high = Math.min(py, zero), tall = Math.abs(py - zero);
        rect(c, px - bar / 2, high, bar, Math.max(tall, 2), Math.min(5, bar / 4));
        // 负值始终沿用提醒色，对照关系另用描边表达。
        fill(c, comparing && value>=0 ? p.secondary : color, focus ? 1 : quiet ? .32 : .78);
        if (comparing) path(c,p.secondary,1.3,.96);
        if (focus) {
          rect(c, px - bar / 2 - 2, high - 2, bar + 4, Math.max(tall, 2) + 4, 5);
          path(c, p.ink, 1.4);
        }
        const top = Math.max(32, high - 12), end = Math.min(height - 26, high + tall + 12);
        // 命中留白只给可见柱子，不能让已被裁切的值仍可选中。
        const visible = high <= height - 29 && high + Math.max(2,tall) >= 32;
        if (visible) hits.push({
          i: id, x: px, y: (top + end) / 2, rx: Math.max(14, stride / 2), ry: Math.max(20, (end - top) / 2),
        });
        if (id === selected && visible) {
          anchor = visibleAnchor(f, { x: px, y: (py + zero) / 2 }, left, 32, width, height - 29);
        }
        const number = fmt(value), pad = (number.length * 7 + 5) / 2;
        if (stride > 2 * pad && px >= left + pad && px <= width - pad) {
          const ny = py + (value < 0 ? 12 : -12);
          if (ny > 39 && ny < height - 36) label(c, number, px, ny, p.ink, 12, 'center', focus);
        }
      });
      c.restore();
      clipping(c, left, height - 31, width - left, 31);
      for (let i = 0; i < ids.length; i += tickEvery) {
        const id = ids[i], position = x(i);
        if (position < left || position > width - 3) continue;
        const name = spec.labels?.[id] && tickEvery === 1 ? title(id) : String(i + 1);
        // 标签只占本柱中心两侧可用的宽度，不能移到相邻柱下方。
        const slot = Math.min(stride * tickEvery - 4, 2 * (position - left), 2 * (width - 2 - position));
        if (slot < 15) continue;
        label(c, name, position, height - 12, id === active ? p.ink : p.muted, 12, 'center', id === active, slot);
      }
      c.restore();
      const sum = values.reduce((a, b) => a + b, 0);
      const text = '合计 ' + fmt(sum, 4) + '　·　平均 ' + fmt(sum / values.length, 4);
      return { text: chosen || text, detail: chosen ? text : '范围 ' + fmt(Math.min(...values)) + ' 至 ' + fmt(Math.max(...values)) };
    },
    dispose() { hits.length = 0; },
  };
}
