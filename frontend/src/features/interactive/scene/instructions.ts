import type { Scalar } from '../contract.ts';
import { clamp, mix, smoothStep } from '../scalar.ts';

type Operation = (a: number, b: number, c: number) => number;
type Instruction = [number, Operation];
const ops = new Map<string, Instruction>([
  ['+', [2, (a,b) => a+b]], ['-', [2, (a,b) => a-b]], ['*', [2, (a,b) => a*b]],
  ['/', [2, (a,b) => a/b]], ['%', [2, (a,b) => a%b]], ['pow', [2, Math.pow]], ['neg', [1, a => -a]],
  ['min', [2,(a,b) => Math.min(a,b)]], ['max', [2,(a,b) => Math.max(a,b)]], ['atan2', [2, Math.atan2]],
  ['sin',[1, Math.sin]], ['cos',[1, Math.cos]], ['tan',[1, Math.tan]], ['abs',[1, Math.abs]],
  ['asin',[1, Math.asin]], ['acos',[1, Math.acos]], ['atan',[1, Math.atan]], ['sqrt',[1, Math.sqrt]],
  ['floor',[1, Math.floor]], ['ceil',[1, Math.ceil]], ['round',[1, Math.round]], ['exp',[1, Math.exp]],
  ['log',[1, Math.log]], ['tanh',[1, Math.tanh]], ['fract',[1, a => a - Math.floor(a)]], ['step',[2, (a,b) => +(b>=a)]],
  ['clamp',[3,clamp]], ['mix',[3,mix]], ['smoothstep',[3,(a,b,c) => smoothStep((c-a)/(b-a))]],
  ['select',[3,(a,b,c) => a ? b : c]], ['lt',[2,(a,b) => +(a<b)]], ['gt',[2,(a,b) => +(a>b)]],
  ['ge',[2,(a,b) => +(a>=b)]], ['le',[2,(a,b) => +(a<=b)]], ['eq',[2,(a,b) => +(a===b)]], ['ne',[2,(a,b) => +(a!==b)]],
]);

export const invalid = () => { throw new Error('图解公式不完整'); };
export const special = ['t','p','u','v','i','n'];
const reserved = new Set(['pi','PI','tau','TAU','constructor','prototype','toString','valueOf','hasOwnProperty', ...ops.keys()]);
export const name = (x: string) => typeof x==='string' && /^[A-Za-z][A-Za-z0-9_]{0,27}$/.test(x) && !reserved.has(x);
export type Value = () => number;

// 与服务端逐步计算一致。不能让无定义的中间结果经倒数、幂或条件分支变回正常数字。
export function bounded(value:number|undefined) {
  if (value===undefined || !Number.isFinite(value) || Math.abs(value)>1e12) throw Error('此时的参数超出公式定义域');
  return value;
}

/** 只连接本机预先实现的算术函数。模型写的字符串不交给浏览器解释。 */
export function bind(code: Scalar[], slots: Map<string, number>, values: Float64Array, series?:()=>number[]) {
  const stack: Value[] = [];
  if (!Array.isArray(code) || !code.length || code.length > 80) return invalid();
  for (const token of code) {
    if (typeof token === 'number' && Number.isFinite(token) && Math.abs(token) <= 1e10) {
      stack.push(() => token);
    } else if (typeof token !== 'string') return invalid();
    else if (token==='at' && series && stack.length) {
      const index=stack.pop()!;
      stack.push(()=>{
        const i=index(), data=series();
        if(!Number.isInteger(i) || i<0 || i>=data.length) throw Error('数列索引超出范围');
        return bounded(data[i]);
      });
    }
    else if (token.startsWith('$')) {
      const index = slots.get(token.slice(1));
      if (index === undefined) return invalid();
      stack.push(() => values[index]);
    } else {
      const op = ops.get(token);
      if (!op || stack.length < op[0]) return invalid();
      const [count, fn] = op;
      const [a,b,c] = stack.splice(-count);
      stack.push(count === 1 ? () => bounded(fn(a(),0,0)) : count === 2 ? () => bounded(fn(a(),b(),0)) : () => bounded(fn(a(),b(),c())));
    }
  }
  if (stack.length !== 1) return invalid();
  return stack[0];
}
