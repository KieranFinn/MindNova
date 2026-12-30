import type { StudyRecord } from '../../shared/api/study';
import type { FigureSpec, Params } from '../interactive/contract';
import { numeric, startingState, validateSpec } from '../interactive/state';
import type { JourneyFigure } from './sharePacket';

import { publicText } from './shareText';
export { publicText } from './shareText';

const symbol = (key: string) => /^[A-Za-z][A-Za-z0-9_]{0,27}$/.test(key) && !['constructor','prototype'].includes(key);
export function params(raw: unknown): Params | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const safe = Object.entries(raw).filter(([k,v]) => symbol(k) && publicText(k) === k && numeric(v)).slice(0, 20);
  return safe.length ? Object.fromEntries(safe) : undefined;
}
export function outputs(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return;
  const values: string[] = [];
  for (const row of raw.slice(0, 12)) {
    if (row && numeric(row.value)) values.push((publicText(row.label, 64) || '读数') + ' = ' + row.value + ' ' + publicText(row.unit, 24));
  }
  return values.length ? values : undefined;
}

const shape: Record<string, string> = {
  spec: 'kind title goal guide params values labels nodes edges lesson walk duration camera objects controls vars programs readings cues',
  controls: 'key label min max step initial unit hint',
  objects: 'id type parent name info color material opacity pos size rot pivot scale count path curve radius thickness closed smooth flow dots flowColor surface marker markerSize',
  readings: 'label value unit', cues: 'at text',
  lesson: 'title text focus at seconds camera zoom example choices next', choices: 'to label',
  walk: 'given aim review changes baseline decisions steps brief skipped',
  decisions: 'title options at',
  steps: 'node decision choice title focus at camera zoom clue why result reject',
  reject: 'to label reason focus',
};

/** 捕获的旧图可能含元数据。在逐项检查后重新构建结构，未知数据一律不复制。 */
function copy(raw: unknown, parent: string, depth = 0): unknown {
  if (depth > 12) throw Error();
  if (typeof raw === 'string') {
    if (raw.length > 2048 || publicText(raw) !== raw.trim()) throw Error();
    return raw;
  }
  if (typeof raw === 'boolean' || raw === null || numeric(raw)) return raw;
  if (Array.isArray(raw)) return raw.map(item => copy(item, parent, depth + 1));
  if (!raw || typeof raw !== 'object') throw Error();
  const keys = shape[parent]?.split(' ');
  const dynamic = ['vars','params','baseline','programs'].includes(parent);
  if (!keys && !dynamic) throw Error();
  return Object.fromEntries(Object.entries(raw).filter(([key]) => {
    if (dynamic) {
      if (key === '__proto__' || key === 'constructor' || publicText(key) !== key || parent !== 'programs' && !symbol(key)) throw Error();
      return true;
    }
    return keys?.includes(key);
  }).map(([key, item]) => [key, copy(item, dynamic ? 'scalar' : key, depth + 1)]));
}

function localNames(spec: FigureSpec) {
  if (spec.kind !== 'scene') return;
  const names = new Map(spec.objects.map((o, i) => [o.id, 'part' + (i+1)]));
  spec.objects.forEach(o => {
    o.id = names.get(o.id)!;
    if (o.parent) o.parent = names.get(o.parent);
  });
  const remap = (v: string | number) => typeof v === 'string' ? names.get(v) ?? v : v;
  spec.lesson?.forEach(s => { s.focus = s.focus.map(remap); });
  spec.walk?.steps.forEach(s => {
    if (s.focus) s.focus = s.focus.map(remap);
    s.reject.forEach(r => { if (r.focus) r.focus = r.focus.map(remap); });
  });
}

export function publicFigure(record: StudyRecord): JourneyFigure | undefined {
  const f = record.figure;
  if (!f || !Number.isSafeInteger(f.version) || f.version < 1) return;
  const engine = record.evidence.engine;
  if (engine && engine !== 'mn-scene/1') return;
  try {
    const spec = validateSpec(copy(f.spec, 'spec'));
    if (!spec) return;
    localNames(spec);
    if (!validateSpec(spec)) return;
    const state = startingState(spec, f.state);
    const focus = f.focus;
    if (focus !== undefined && Number.isInteger(focus) && focus >= 0 && focus < state.tour.path.length) {
      state.tour = { ...state.tour, index: focus, mode: 'guide', elapsed: 0 };
    }
    return { spec, state: startingState(spec, state), version: f.version };
  } catch { return; }
}
