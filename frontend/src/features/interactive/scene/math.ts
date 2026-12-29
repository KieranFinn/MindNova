import type { Model, Params, Scalar, Triple } from '../contract.ts';
import {bind, bounded, special, name, invalid, type Value} from './instructions.ts';
import {sampleTrace,signals} from '../machine.ts';

export type Vec = [number, number, number];
export class Equations {
  private programs = new Map<string, Value>();
  private values: Float64Array;
  private fields: string[];
  private vars: Scalar[];
  private duration: number;
  private logic?: Model['logic'];
  private extra: string[];
  private data: number[]=[];
  constructor(spec: Model) {
    this.logic=spec.logic;
    this.extra=spec.logic?signals(spec.logic):[];
    this.fields = spec.controls.map(c => c.key);
    this.duration = spec.duration;
    this.vars = Object.values(spec.vars);
    const keys = [...special, ...this.fields,...this.extra, ...Object.keys(spec.vars)];
    const slots = new Map(keys.map((k,i) => [k,i]));
    if (keys.length !== slots.size || !keys.every(name) || keys.length > (this.logic?92:50)) invalid();
    this.values = new Float64Array(slots.size);
    let total = 0;
    for (const [key, tokens] of Object.entries(spec.programs)) {
      total += tokens.length;
      if (key.length > 192 || total > 4800) invalid();
      this.programs.set(key, bind(tokens, slots, this.values, this.logic?.series?()=>this.data:undefined));
    }
    // 变量按后端拓扑顺序写入。恢复时拒绝前向引用，避免读取本帧尚未求值的零。
    const available = new Set(['t','p',...this.fields,...this.extra]);
    for (const [key,source] of Object.entries(spec.vars)) {
      if (typeof source==='string' && !spec.programs[source]?.every(token=>
        typeof token!=='string' || !token.startsWith('$') || available.has(token.slice(1)))) invalid();
      available.add(key);
    }
  }
  begin(t: number, params: Params) {
    this.values.fill(0);
    this.values[0] = t;
    this.values[1] = t / this.duration;
    let offset = special.length;
    for (const key of this.fields) this.values[offset++] = bounded(Object.getOwnPropertyDescriptor(params,key)?.value);
    if(this.logic) {
      const sample=sampleTrace(this.logic,params,t/this.duration);
      this.data=sample.series;
      for(const key of this.extra)this.values[offset++]=bounded(sample.value(key));
    }
    for (const v of this.vars) this.values[offset++] = this.value(v);
  }
  sample(u: number, v = 0) { this.values[2] = u; this.values[3] = v; }
  instance(i: number, n: number) { this.values[4] = i; this.values[5] = n; }
  value(x: Scalar): number {
    return bounded(typeof x === 'number' ? x : this.programs.get(x)?.());
  }
  vec(x: Triple): Vec { return [this.value(x[0]),this.value(x[1]),this.value(x[2])]; }
}
