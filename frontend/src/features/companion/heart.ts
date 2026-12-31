import { moods } from './moves.ts';

/** 每种情绪一个字，顺序同动作谱。「喜5奇-2」表示开心加半格、好奇减两成。 */
const KEYS = '静奇思喜兴爱傲羞惊哀怒困';
/** 低于这个就不算有情绪。 */
const FAINT = .16;

/** 十二份心情此消彼长，随时间淡去，最高的那份说了算，都淡了便是平静。 */
export class Heart {
  readonly energy = moods.map(()=>0);
  mood = 0;

  feel(change:string) {
    for (const [,key,amount] of change.matchAll(/([^\d-])(-?\d+)/g)) {
      const mood = KEYS.indexOf(key);
      this.energy[mood] = Math.min(1,Math.max(0,this.energy[mood]+Number(amount)/10));
    }
    this.settle();
  }
  /** 听到新的话，先前的心情退到一边。 */
  ease() { this.energy.forEach((value,mood)=>{ this.energy[mood] = value*.15; }); }
  /** 气消得快些，其余十几秒淡去。 */
  fade(dt:number) {
    this.energy.forEach((value,mood)=>{ this.energy[mood] = value*Math.exp(-dt/(mood===10 ? 9 : 15)); });
    this.settle();
  }
  private settle() {
    const {energy,mood} = this, best = energy.indexOf(Math.max(...energy));
    if (energy[best] < FAINT) this.mood = 0;
    // 两种心情相差不多时不来回切换。
    else if (energy[best] > energy[mood]+(energy[mood] > FAINT ? .12 : 0)) this.mood = best;
  }
}
