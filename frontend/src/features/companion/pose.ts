import { Heart } from './heart.ts';
import { moods } from './moves.ts';
import type { Stage } from '../intent/lights';

const TAU = Math.PI * 2;
export const limit = (value:number, low=0, high=1) => Math.min(high, Math.max(low,value));
export const random = (low:number,high:number) => low+Math.random()*(high-low);

// 表情与动作只由灯的语义决定，颜色由用户当前的光效决定。
export const cues:Record<Stage, [number, number, number?]> = {
  idle:[0,0], working:[2,7], ready:[2,9], failed:[2,8], answering:[2,5],
  first:[1,1], second:[1,5], left:[1,0,-1], right:[1,0,1],
};
// 闲着时每种情绪被抽中的份数。安静的最多，低落和发火只偶尔有。困倦留给睡着以后。
const lots = [6,3,3,3,2,2,2,2,1,1,1,0].flatMap((count,mood)=>Array<number>(count).fill(mood));
const pick = (count:number) => Math.floor(Math.random()*count);
export type Expression = { mood:number; move?:number };
type Wave = { value:number; amplitude:number; frequency:number; cosine:boolean };
const rest:Record<string,number> = { e:10,g:10,c:10,d:10,z:10,o:3.5 };
const springs: [string,number,number][] = [
  ['xy',13,.58], ['s',21,.3], ['rz',12,.52], ['hv',17,.74], ['elamgw',26,.85],
  ['tpnucb',10,.42], ['fijd',13,.6], ['oq%$&@',7,1],
];
const command = /#(.)(\d)|([a-z%$&@^])(-?[\d.]*)(?:([~'])(-?[\d.]+):([\d.]+))?/gi;
type Steps = { at:number; time:number; remaining:string[]; rate:number };

export class Pose {
  body:Record<string,number> = {};
  velocity:Record<string,number> = {};
  mood = 0;
  blink = 0;
  eyes = 0;
  time = 0;
  jump = 0;
  direction = 1;
  private flight = 0;
  private base:Record<string,Wave> = {};
  private target:Record<string,Wave> = {};
  private nextBlink = 2;
  private nextAction = 3;
  private steps?:Steps;
  private stage?:Stage;
  private watching = false;
  private still = false;
  private dozing = false;
  /** 此刻的心情。灯没有事要说时，神情由它决定。 */
  readonly heart = new Heart();
  /** 由戳按或功能触发，不是闲着时自己动的。 */
  manual = false;
  /** 闲着时自己找的事，有人靠近就放下。 */
  whim = false;
  private recent:number[] = [];

  private readonly changed:(e:Expression)=>void;
  private readonly particles:(key:string,count:number)=>void;

  constructor(changed:(e:Expression)=>void, particles:(key:string,count:number)=>void) {
    this.changed=changed;
    this.particles=particles;
    for (const [keys] of springs) for (const key of keys) {
      this.velocity[key]=0;
      this.body[key]=rest[key] ?? 0;
    }
  }

  private read(text:string, dest:Record<string,Wave>) {
    for (const [,icon,count,key,num,osc,amplitude,freq] of text.matchAll(command)) {
      const sign = key && 'xrhnwi'.includes(key.toLowerCase()) ? this.direction : 1;
      if (icon) this.particles(icon,Number(count));
      else if (key==='^') this.bounce(Number(num)/10);
      else if (key==='k') {
        if (this.eyes !== +num) this.blink = 1;
        this.eyes = +num;
      } else if (key>='A' && key<='Z') this.velocity[key.toLowerCase()] += Number(num)*sign*10;
      else dest[key] = {
        value:num==='' ? dest[key]?.value ?? rest[key] ?? 0 : Number(num)*sign,
        amplitude:Number(amplitude || 0)*sign, frequency:Number(freq || 0)*TAU, cosine:osc==="'",
      };
    }
  }

  bounce(height:number) { this.flight=Math.sqrt(48*Math.max(0,height)); }
  get acting() { return !!this.steps; }
  private begin(mood:number, move?:number, direction=1, rate?:number) {
    for (const key of 'rhnt') this.body[key] -= Math.round(this.body[key]/10/TAU)*TAU*10;
    this.direction=1;
    this.mood=mood;
    this.base={};
    this.read(moods[mood].base,this.base);
    this.target={...this.base};
    this.direction=direction;
    this.eyes=0;
    this.steps=move===undefined ? undefined : {
      time:0,at:0,remaining:moods[mood].moves[move].steps.split('/'),rate:rate ?? moods[mood].tempo,
    };
    this.nextAction=this.time+this.pause();
    this.changed({mood,move});
  }

  /** 每批只响应一次。短提示结束时回到仍在亮的灯，不重放“已有建议”。 */
  signal(stage?:Stage, animate=true, duration=0) {
    this.manual=this.dozing=this.whim=false;
    this.stage=stage;
    if (this.still) return;
    // 心情还没过去时先顾着心情，「已有建议」亮起的那一下照样提醒。
    if (this.open && this.heart.mood && !(animate && stage==='ready')) return this.begin(this.heart.mood);
    if (!stage) return this.begin(0);
    const [mood,move,direction=1]=cues[stage];
    const side=stage==='left'||stage==='right';
    this.begin(mood,animate ? move : undefined,direction,side && duration ? 1200/duration : undefined);
    if (stage==='ready') this.read('e13 m6 b1.6 u.7',this.base);
    if (stage==='failed') this.read('e9 l2 r2 b-2 v-1',this.base);
    if (stage==='working') this.read('o14 h0 v1 p2',this.base);
    if (stage==='answering') this.read('o9 v-2 n~3:.35',this.base);
    // read 统一应用左右方向，静态姿态和动作使用同一套坐标。
    if (side) this.read('h7 r1.5',this.base);
    this.target={...this.base};
  }

  play(mood:number,move?:number) {
    this.manual=true;
    this.dozing=this.whim=false;
    this.begin(mood,move);
  }

  /** 心情随之起落，再按此刻的强弱做一个动作。也可以指定这一下做什么。 */
  react(change:string, mood?:number, move?:number) {
    this.heart.feel(change);
    const next=mood ?? this.heart.mood;
    this.play(next,move ?? this.choose(next));
  }
  /** 越强烈，越靠近那一列的最后一个动作。近来做过的先不重复。 */
  private choose(mood:number) {
    const strength=mood ? this.heart.energy[mood] : Math.random(), most=mood===11 ? 8 : 9;
    let move=limit(Math.round(strength*9+random(-2.6,1.6)),0,most);
    while (this.recent.includes(mood*10+move)) move=(move+1)%(most+1);
    this.remember(mood,move);
    return move;
  }
  private remember(mood:number, move:number) { this.recent=[mood*10+move,...this.recent].slice(0,5); }

  /** 还没醒时保持标志的姿态，只留弹性，不眨眼也不做动作。 */
  hush(on:boolean) {
    this.still=on;
    if (!on) return this.signal(this.stage,false);
    this.steps=undefined;
    this.base=this.target={};
    this.mood=this.eyes=this.blink=0;
  }

  private get idle() { return !this.stage || this.stage==='idle'; }
  /** 建议会一直亮到用户处理，期间照样过自己的。其余的灯在提醒事情，先顾着灯。 */
  private get open() { return this.idle || this.stage==='ready'; }
  /** 手上没事时该有的神情。 */
  private get home() { return this.open && this.heart.mood || (this.stage ? cues[this.stage][0] : 0); }
  /** 有心情时动得勤一些。 */
  private pause() { return this.manual ? random(1,2) : this.open && this.heart.mood && !this.dozing ? random(2,5) : random(6,14); }
  /** 有人靠近时专心看着，先放下闲着的小动作。灯和用户引起的动作照常做完。 */
  attend(on:boolean) {
    if (on && !this.watching && this.steps && !this.manual && (this.idle || this.whim)) this.relax();
    if (!on && this.watching) this.nextAction=Math.max(this.nextAction,this.time+random(2,5));
    this.watching=on;
  }
  /** 很久没人理就犯困，一有动静便惊醒。正忙着的时候不睡。 */
  doze(on:boolean) {
    if (on===this.dozing || (on && (this.acting || !this.idle))) return;
    if (!on) return this.play(11,9);
    this.manual=this.whim=false;
    this.dozing=true;
    this.begin(11,1);
  }

  /** 自己找的事做完或被打断，回到平静或仍亮着的灯。睡着时接着睡。 */
  private relax() {
    if (this.dozing) this.settle();
    else this.signal(this.stage,false);
  }
  /** 没人动它时随机找点事做，有心情就顺着心情。睡着时只在困倦里挑，不含最后的惊醒。 */
  private wander() {
    let mood=this.dozing ? 11 : this.heart.mood, move:number;
    if (mood && !this.dozing) move=this.choose(mood);
    else {
      do {
        if (!this.dozing) mood=lots[pick(lots.length)];
        move=pick(this.dozing ? 9 : 10);
      } while (this.recent.includes(mood*10+move));
      this.remember(mood,move);
    }
    this.whim=true;
    this.begin(mood,move,Math.random()<.5 ? -1 : 1);
  }

  private settle() {
    this.steps=undefined;
    this.target={...this.base};
    this.eyes=0;
    this.changed({ mood:this.mood });
    this.nextAction=this.time+this.pause();
    for (const key of 'rhnt') this.body[key] -= Math.round(this.body[key]/10/TAU)*TAU*10;
  }

  private advance(dt:number) {
    const action=this.steps;
    if (!action) {
      // 心情淡了或换了，神情随之改变，不必等到下一个动作。
      if (!this.manual && !this.dozing && this.mood!==this.home) return this.signal(this.stage,false);
      if (this.time < this.nextAction) return;
      if (this.manual) return this.signal(this.stage,false);
      if (this.stage==='working' || this.stage==='answering') this.signal(this.stage,true);
      else if (this.open && !this.watching) this.wander();
      return;
    }
    action.time+=dt*action.rate;
    while (action.time>=action.at) {
      const part=action.remaining.shift();
      if (!part) {
        if (this.stage && this.manual) return this.signal(this.stage,false);
        return this.whim ? this.relax() : this.settle();
      }
      action.at+=parseFloat(part)/10;
      this.read(part.replace(/^[\d.]+/,''),this.target);
    }
  }

  tick(dt:number, gazeX:number, gazeY:number, stroke:number, squeeze:number, held:boolean) {
    this.time+=dt;
    if (!this.still) {
      this.heart.fade(dt);
      this.advance(dt);
    }
    const body=this.body, v=this.velocity;
    // 做动作时只用余光，有人在身边时才多分些注意力。
    const glance=this.watching ? .6 : .15;
    const tempo=this.steps?.rate ?? moods[this.mood].tempo;
    if (!this.still && this.time>this.nextBlink) {
      this.blink ||= 1;
      this.nextBlink=this.time+random(1.6,6)/tempo;
    }
    this.blink=Math.max(0,this.blink-6.5*dt);
    for (const [keys,speed,damping] of springs) {
      const omega=speed*(.6+.4*tempo);
      for (const key of keys) {
        const wave=this.target[key];
        const scripted=wave!==this.base[key];
        const time=scripted && this.steps ? this.steps.time : this.time;
        let value=wave ? wave.value+wave.amplitude*(wave.cosine?Math.cos:Math.sin)(wave.frequency*time) : rest[key] ?? 0;
        if (key==='h') value+=gazeX*(scripted ? glance : 1);
        if (key==='v') value+=gazeY*(scripted ? glance : 1);
        if (key==='r') value+=gazeX*stroke*.45;
        if (key==='e') value*=(1-.9*stroke)*(squeeze>.25 ? .1 : 1);
        if (key==='m') value+=8*stroke;
        if (key==='$') value+=7*stroke;
        if (key==='q') value+=squeeze*squeeze*2.2;
        if (key==='c') value-=2*squeeze;
        if (key==='b') value+=(held?4:0)-3*squeeze;
        if (key==='t') value+=body.r+.02*v.r;
        v[key]+=(omega*omega*(value-body[key])-2*damping*omega*v[key])*dt;
        body[key]+=v[key]*dt;
      }
    }
    if (this.flight || this.jump>0) {
      this.flight-=24*dt;
      this.jump+=this.flight*dt;
      if (this.jump<=0) {
        this.jump=0;
        v.s+=13*this.flight;
        v.b+=12*this.flight;
        v.u+=8*this.flight;
        this.flight=this.flight < -3.2 ? -.26*this.flight : 0;
      }
    }
  }
}
