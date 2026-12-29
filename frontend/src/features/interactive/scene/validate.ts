import type { Model, Scalar, Triple } from '../contract.ts';
import { Equations } from './math.ts';

const within = (v: unknown, min = -1e10, max = 1e10): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const color = (s: string) => typeof s === 'string' && /^(?:#[0-9a-fA-F]{6}|auto|accent|secondary|warm|muted|ink)$/.test(s);
const label = (s: unknown, n: number) => typeof s === 'string' && s.length <= n*2 && [...s].length <= n
  && !/(?:\w+:\/\/|javascript:|data:|<[\/!a-z][^>]*>|[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069])/i.test(s);
const kinds = new Set(['group','sphere','box','cone','cylinder','torus','surface','tube','arrow']);
const object = (x: unknown) => typeof x === 'object' && x !== null && !Array.isArray(x);
const sceneKeys = new Set(['kind','title','goal','guide','duration','camera','controls','vars','programs','objects',
  'readings','cues','lesson','walk','logic','narration']);
const bodyKeys = new Set(['id','parent','name','info','type','color','opacity','material','count','pos','rot','size',
  'scale','pivot','path','curve','surface','radius','thickness','smooth','closed','flow','dots','flowColor','marker','markerSize']);
function valid(m: Model) {
  if (!Object.keys(m).every(k=>sceneKeys.has(k)) || !label(m.title,80) || !label(m.goal,160) || !label(m.guide,200) || !within(m.duration,1,180)
    || !Array.isArray(m.camera) || m.camera.length !== 2 || !m.camera.every(n => within(n,-360,360))) return false;
  if (!Array.isArray(m.controls) || (!m.controls.length && !m.logic?.series) || m.controls.length > 6 || m.controls.some(c =>
    c.options && (!Array.isArray(c.options)||c.options.length>16||c.options.some(x=>!label(x,32))) || !label(c.key,28) || !label(c.label,32) || !within(c.min) || !within(c.max) || !within(c.step,1e-10,c.max-c.min)
    || !within(c.initial,c.min,c.max) || (c.unit != null && !label(c.unit,20)))) return false;
  if (!object(m.vars) || !object(m.programs) || Object.keys(m.programs).length > 360
      || !Array.isArray(m.objects) || !m.objects.length || m.objects.length > 72) return false;
  const symbols = new Set<string>();
  const scalar = (x: Scalar) => within(x) || (typeof x === 'string' && Object.prototype.hasOwnProperty.call(m.programs,x));
  const vec = (x: Triple) => Array.isArray(x) && x.length === 3 && x.every(scalar);
  if (!Object.values(m.vars).every(scalar)) return false;
  for (const obj of m.objects) {
    if (!Object.keys(obj).every(k=>bodyKeys.has(k)) || !label(obj.id,28) || symbols.has(obj.id) || !kinds.has(obj.type) || !color(obj.color)
      || (obj.name != null && !label(obj.name,36)) || (obj.info != null && !label(obj.info,168))
      || (obj.parent != null && !symbols.has(obj.parent)) || !scalar(obj.count) || !scalar(obj.opacity)
      || ![obj.pos,obj.rot,obj.size,obj.scale,obj.pivot].every(vec)) return false;
    symbols.add(obj.id);
    if (obj.type === 'torus' && !within(obj.thickness,.005,.98)) return false;
    if (obj.type === 'surface' && (!obj.surface || !vec(obj.surface))) return false;
    if (obj.type === 'tube' || obj.type === 'arrow') {
      if ((!obj.curve || !vec(obj.curve)) && (!Array.isArray(obj.path) || obj.path.length < 2
        || obj.path.length > 48 || !obj.path.every(vec))) return false;
      if (obj.radius === undefined || !scalar(obj.radius)) return false;
      if (obj.flow !== undefined && (!scalar(obj.flow) || !within(obj.dots,1,48)
        || !Number.isInteger(obj.dots) || !color(obj.flowColor!)
        || (obj.marker && !['sphere','box','cylinder','cone'].includes(obj.marker))
        || (obj.markerSize && !vec(obj.markerSize)))) return false;
    }
  }
  if (!Array.isArray(m.readings) || m.readings.length > 5 || !m.readings.every(r => label(r.label,32)
    && label(r.unit,20) && scalar(r.value)) || !Array.isArray(m.cues) || m.cues.length > 12
    || !m.cues.every(c => within(c.at,0,m.duration) && label(c.text,128))) return false;
  new Equations(m);
  return true;
}
export function validateScene(raw: unknown): Model | undefined {
  try {
    const m = raw as Model;
    if (m.kind === 'scene' && valid(m)) return m;
  } catch { /* 一幅损坏的图不能耽误整段历史的读取。 */ }
}
