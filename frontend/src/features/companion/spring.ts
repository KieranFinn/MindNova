const {abs}=Math;
export const point=()=>({x:0,y:0,vx:0,vy:0});
export function follow(p:ReturnType<typeof point>, x:number, y:number, spin:number, friction:number, dt:number) {
  p.vx+=(spin*spin*(x-p.x)-2*friction*spin*p.vx)*dt;
  p.vy+=(spin*spin*(y-p.y)-2*friction*spin*p.vy)*dt;
  p.x+=p.vx*dt;
  p.y+=p.vy*dt;
}

/** 拎着左右来回甩，连着换五次方向就晕了。停一秒重新数。 */
export class Shake {
  private count=0;
  private side=0;
  private last=0;
  get dizzy() { return this.count>=5; }
  reset() { this.count=this.side=0; }
  /** 返回这一下是不是刚好甩晕。speed 是横向的屏幕像素每秒。 */
  swing(dx:number, dy:number, speed:number, time:number) {
    const side=Math.sign(dx);
    if (!side || side===this.side || abs(dx)<=abs(dy) || abs(speed)<440) return false;
    this.count=time-this.last>1 ? 1 : this.count+1;
    this.side=side;
    this.last=time;
    return this.count===5;
  }
}
