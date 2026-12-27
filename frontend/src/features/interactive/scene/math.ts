import type { Model, Params, Scalar, Triple } from '../contract.ts';

export type Vec = [number, number, number];
type Operation = (a: number, b: number, c: number) => number;
type Instruction = [number, Operation];
const ops = new Map<string, Instruction>([
  ['+', [2, (a,b) => a+b]], ['-', [2, (a,b) => a-b]], ['*', [2, (a,b) => a*b]],
  ['/', [2, (a,b) => a/b]], ['%', [2, (a,b) => a%b]], ['pow', [2, Math.pow]], ['neg', [1, a => -a]],
  ['min', [2,(a,b) => Math.min(a,b)]], ['max', [2,(a,b) => Math.max(a,b)]], ['atan2', [2, Math.atan2]],
  ['sin',[1, Math.sin]], ['cos',[1, Math.cos]], ['tan',[1, Math.tan]], ['abs',[1, Math.abs]],
  ['asin',[1, Math.asin]], ['acos',[1, Math.acos]], ['atan',[1, Math.atan]], ['sqrt',[1, Math.sqrt]],
  ['floor',[1, Math.floor]], ['ceil',[1, Math.ceil]], ['round',[1, Math.round]], ['exp',[1, Math.exp]],
  ['log',[1, Math.log]], ['fract',[1, a => a - Math.floor(a)]], ['step',[2, (a,b) => +(b>=a)]],
  ['clamp',[3, (a,b,c) => Math.min(c,Math.max(b,a))]], ['mix',[3,(a,b,c) => a+(b-a)*c]],
  ['smoothstep',[3, (a,b,c) => { const x = Math.min(1,Math.max(0,(c-a)/(b-a))); return x*x*(3-2*x); }]],
  ['select',[3,(a,b,c) => a ? b : c]], ['lt',[2,(a,b) => +(a<b)]], ['gt',[2,(a,b) => +(a>b)]],
  ['ge',[2,(a,b) => +(a>=b)]], ['le',[2,(a,b) => +(a<=b)]], ['eq',[2,(a,b) => +(a===b)]], ['ne',[2,(a,b) => +(a!==b)]],
]);

const invalid = () => { throw new Error('图解公式不完整'); };
const special = ['t','p','u','v','i','n'];
const name = (x: string) => /^[A-Za-z][A-Za-z0-9_]{0,27}$/.test(x) && !['constructor','prototype','toString','valueOf','hasOwnProperty'].includes(x);
type Value = () => number;

/** 只连接本机预先实现的算术函数。模型写的字符串不交给浏览器解释。 */
function bind(code: Scalar[], slots: Map<string, number>, values: Float64Array) {
  const stack: Value[] = [];
  if (!Array.isArray(code) || !code.length || code.length > 80) return invalid();
  for (const token of code) {
    if (typeof token === 'number' && Number.isFinite(token) && Math.abs(token) <= 1e10) {
      stack.push(() => token);
    } else if (typeof token !== 'string') return invalid();
    else if (token.startsWith('$')) {
      const index = slots.get(token.slice(1));
      if (index === undefined) return invalid();
      stack.push(() => values[index]);
    } else {
      const op = ops.get(token);
      if (!op || stack.length < op[0]) return invalid();
      const [count, fn] = op;
      const [a,b,c] = stack.splice(-count);
      stack.push(count === 1 ? () => fn(a(),0,0) : count === 2 ? () => fn(a(),b(),0) : () => fn(a(),b(),c()));
    }
  }
  if (stack.length !== 1) return invalid();
  return stack[0];
}

export class Equations {
  private programs = new Map<string, Value>();
  private values: Float64Array;
  private fields: string[];
  private vars: Scalar[];
  private duration: number;
  constructor(spec: Model) {
    this.fields = spec.controls.map(c => c.key);
    this.duration = spec.duration;
    this.vars = Object.values(spec.vars);
    const keys = [...special, ...this.fields, ...Object.keys(spec.vars)];
    const slots = new Map(keys.map((k,i) => [k,i]));
    if (keys.length !== slots.size || !keys.every(name) || keys.length > 50) invalid();
    this.values = new Float64Array(slots.size);
    let total = 0;
    for (const [key, tokens] of Object.entries(spec.programs)) {
      total += tokens.length;
      if (key.length > 192 || total > 4800) invalid();
      this.programs.set(key, bind(tokens, slots, this.values));
    }
  }
  begin(t: number, params: Params) {
    this.values.fill(0);
    this.values[0] = t;
    this.values[1] = t / this.duration;
    let offset = special.length;
    for (const key of this.fields) this.values[offset++] = params[key];
    for (const v of this.vars) this.values[offset++] = this.value(v);
  }
  sample(u: number, v = 0) { this.values[2] = u; this.values[3] = v; }
  instance(i: number, n: number) { this.values[4] = i; this.values[5] = n; }
  value(x: Scalar): number {
    const result = typeof x === 'number' ? x : this.programs.get(x)?.();
    if (result === undefined || !Number.isFinite(result) || Math.abs(result) > 1e12) {
      throw Error('此时的参数超出公式定义域');
    }
    return result;
  }
  vec(x: Triple): Vec { return [this.value(x[0]),this.value(x[1]),this.value(x[2])]; }
}
