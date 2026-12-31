import { limit, Pose, random } from './pose';
import { DROP } from './route';
import { isComposingKey, isSubmitKey } from '../../shared/keyboard';

const {cos,sin,hypot,atan2,tanh,abs,round,PI}=Math;
const TAU=2*PI;
/** 指针离画布中心多近才会被注意到，屏幕像素。再远就不理会，不满屏追着看。 */
const REACH=130;
const DOZE=180_000;
/** 卫星最多离身子这么远，画布正好装得下。 */
const LEASH=5.4;
const point=()=>({x:0,y:0,vx:0,vy:0});
function follow(p:ReturnType<typeof point>, x:number, y:number, spin:number, friction:number, dt:number) {
  p.vx+=(spin*spin*(x-p.x)-2*friction*spin*p.vx)*dt;
  p.vy+=(spin*spin*(y-p.y)-2*friction*spin*p.vy)*dt;
  p.x+=p.vx*dt;
  p.y+=p.vy*dt;
}

/** 主体、轨道与卫星使用各自的弹簧，按 120Hz 子步进。交互坐标和绘制坐标共用同一相机。 */
export class Creature {
  center=point();
  orbit=point();
  satellite={...point(),x:1.6,y:.9,z:-.4,vz:0};
  tilt=0;
  ripple=0;
  squashAngle=0;
  squash=0;
  private squeezeSpeed=0;
  private slosh=0;
  private phase=-.255;
  private turn=0;
  private speed=0;
  private release=1;
  private offset=point();
  private gaze={x:0,y:0,until:-1};
  private pointer?:{x:number;y:number};
  private stirred=performance.now();
  private last?:{x:number;y:number};
  private heading={x:0,y:0};
  /** 对身边的东西有多专注，0 到 1。 */
  near=0;
  /** 指针正压在它身上。 */
  over=false;
  private drag?:{part:'sat'|'body'|'ring'; id:number; start:number; x:number; y:number; angle:number; moved:boolean};
  private stroke=0;
  private lastPoke=-10;
  private pokes=0;
  unit=.01;
  extent=3;
  /** 整体大小。标志长成桌宠时从小变大。 */
  size=1;
  /** 可以拎到窗口任何地方。悬浮窗本来就是整个画面，仍留在里面。 */
  free=false;
  /** 还是标志，没有醒。 */
  dormant=false;
  get offsetY() { return -.45*this.pose.jump; }

  constructor(readonly pose:Pose) {}

  private get roll() { return .57-this.pose.body.t/10-this.turn; }
  private get pitch() { return .403+this.pose.body.p/10; }

  basis() {
    const a=this.roll, b=this.pitch, c=this.pose.body.n/10;
    const rotate=(x:number,y:number,z:number)=>{
      const side=x*cos(c)+z*sin(c);
      return [side*cos(a)-y*sin(a),side*sin(a)+y*cos(a),z*cos(c)-x*sin(c)];
    };
    return [...rotate(1,0,0), ...rotate(0,cos(b),sin(b)), ...rotate(0,-sin(b),cos(b))];
  }

  private moveSatellite(dt:number) {
    const {satellite:sat,phase,orbit}=this;
    const b=this.pose.body, basis=this.basis(), zoom=b.z/10*this.size;
    const radius=1.89*b.c*b.d/100;
    const tx=cos(phase)*radius, tz=sin(phase)*radius, ty=b.u/10+b.b/10*cos(2*phase);
    const reach=limit(b.f/10);
    const target=(axis:number,hand:number)=>{
      const at=basis[axis]*tx+basis[axis+3]*ty+basis[axis+6]*tz;
      return (at+(hand-at)*reach)*zoom;
    };
    this.release=limit(this.release+dt/1.5);
    if (this.drag?.part==='sat') follow(sat,this.gaze.x,this.gaze.y,34,.8,dt);
    else {
      follow(sat,orbit.x+target(0,b.i/10),orbit.y+target(1,b.j/10),
        6+36*this.release*this.release,.3+.6*this.release,dt);
      if (!this.dormant) this.phase=(phase+b.o/10*dt)%TAU;
    }
    const z=this.drag?.part==='sat' ? 1.3 : target(2,1.15);
    sat.vz+=(324*(z-sat.z)-32.4*sat.vz)*dt;
    sat.z+=sat.vz*dt;
    // 有根看不见的线牵着，再快也不会离开身子太远。
    this.leash(sat,LEASH);
  }

  private leash(p:ReturnType<typeof point>, most:number) {
    const dx=p.x-this.center.x, dy=p.y-this.center.y, far=hypot(dx,dy);
    if (far<=most) return;
    p.x=this.center.x+dx*most/far;
    p.y=this.center.y+dy*most/far;
  }

  /** 离原位多远。飞出去的时候画面要跟到标题栏外面。 */
  get away() { return hypot(this.offset.x,this.offset.y); }
  get resting() { return !this.drag && this.away<.06 && hypot(this.offset.vx,this.offset.vy)<.4; }

  tick(dt:number) {
    const {center, pose, satellite, gaze, drag}=this;
    const b=pose.body;
    const focus=drag||pose.time<gaze.until ? 1 : this.near;
    const tracking=drag?.part==='sat'||this.release<1 ? 1 : limit(b['@']/10);
    const gazeX=focus*6.5*tanh((gaze.x-center.x)/2)*(1-tracking)+7*tanh((satellite.x-center.x)/1.3)*tracking;
    const gazeY=focus*5*tanh((gaze.y-center.y)/1.6)*(1-tracking)+5.5*tanh((satellite.y-center.y)/1.2)*tracking;
    this.stroke=Math.max(0,this.stroke-dt);
    const held=drag?.part==='body';
    const squeeze=held && !drag.moved ? limit((pose.time-drag.start-.14)/.9-this.stroke) : 0;
    pose.tick(dt,gazeX,gazeY,limit(this.stroke/1.8),squeeze,drag?.part==='sat');
    if (held && drag.moved) {
      const dx=gaze.x-drag.x, dy=gaze.y-drag.y;
      const distance=hypot(dx,dy)||1, scale=this.free ? 1 : 1.9*tanh(distance/1.9)/distance;
      follow(this.offset,dx*scale,dy*scale,24,.8,dt);
    } else if (this.free && drag?.part==='sat') {
      // 拽着卫星走远了，身子也会被带过去。
      const distance=hypot(gaze.x,gaze.y), pull=Math.max(0,1-3.6/(distance||1));
      follow(this.offset,gaze.x*pull,gaze.y*pull,22,.8,dt);
    } else if (this.away>3) follow(this.offset,0,0,7,.62,dt);
    else follow(this.offset,0,0,10,.3,dt);

    const x=limit(b.x/10*limit(this.extent/3,.5,1.35),-this.extent,this.extent)+this.offset.x+sin(71*pose.time)*b.q*.0055;
    const y=b.y/10+pose.jump+this.offset.y+sin(83*pose.time+1)*b.q*.004;
    const old=center.vx;
    center.vx=(x-center.x)/dt;
    center.vy=(y-center.y)/dt;
    center.x=x;
    center.y=y;
    follow(this.orbit,x,y,27,.55,dt);
    this.leash(this.orbit,1.1);
    this.squeezeSpeed+=(420*(-.4*squeeze-this.squash)-11*this.squeezeSpeed)*dt;
    this.squash=limit(this.squash+this.squeezeSpeed*dt,-.5,.4);
    if (drag?.part!=='ring') {
      this.speed*=Math.exp(-1.1*dt);
      if (abs(this.speed)<2.4) this.speed+=(-22*(this.turn-round(this.turn/TAU)*TAU)-5*this.speed)*dt;
      this.turn=(this.turn+this.speed*dt)%TAU;
    }
    this.moveSatellite(dt);
    const acceleration=pose.time>.3 ? limit((center.vx-old)/dt,-90,90) : 0;
    this.slosh+=(-.22*acceleration-78*this.tilt-2.1*this.slosh)*dt;
    this.tilt=limit(this.tilt+this.slosh*dt,-.75,.75);
    this.ripple+=(limit(.12*abs(this.slosh)+.12*b.q)-this.ripple)*3*dt;
  }

  private hit(x:number,y:number) {
    const zoom=this.pose.body.z/10*this.size;
    if (hypot(x-this.satellite.x,y-this.satellite.y)<.46*zoom) return 'sat';
    if (hypot(x-this.center.x,y-this.center.y)<1.04*zoom) return 'body';
    const dx=(x-this.orbit.x)/zoom, dy=(y-this.orbit.y)/zoom;
    const angle=this.roll, ratio=Math.max(.25,abs(sin(this.pitch)));
    const radius=hypot(dx*cos(angle)+dy*sin(angle),(dy*cos(angle)-dx*sin(angle))/ratio);
    if (abs(radius-1.89*this.pose.body.c/10)<.34/(.5+ratio)) return 'ring';
  }

  private poke(x:number,y:number) {
    const {pose}=this;
    this.pokes=pose.time-this.lastPoke<1.3 ? this.pokes+1 : 1;
    this.lastPoke=pose.time;
    this.squashAngle=atan2(y,x);
    this.squeezeSpeed-=8;
    pose.velocity.x-=24*x;
    pose.velocity.y-=16*y;
    pose.velocity.r-=20*x;
    pose.velocity.b+=random(-50,50);
    pose.velocity.u+=28;
    if (pose.mood===11) pose.play(11,9);
    else if (this.pokes>=6) pose.play(10,1);
    else if (this.pokes>=4) pose.play(4,0);
    else if (this.pokes===3) pose.play(3,3);
    else if (this.pokes===2) pose.play(3,0);
    else pose.play(1,1);
  }

  /** 只记下指针在哪，每帧用一次。画布挂在哪里都能感到有人靠近。 */
  sense(canvas:HTMLCanvasElement) {
    const abort=new AbortController(), options={signal:abort.signal,capture:true,passive:true};
    const see=(event:PointerEvent)=>{
      this.stirred=performance.now();
      if (event.isPrimary) this.pointer={x:event.clientX,y:event.clientY};
    };
    const lose=()=>{ this.pointer=undefined; };
    const lift=(event:PointerEvent)=>{ if (event.pointerType!=='mouse') lose(); };
    const stir=()=>{ this.stirred=performance.now(); };
    window.addEventListener('pointermove',see,options);
    window.addEventListener('pointerdown',see,options);
    window.addEventListener('pointerup',lift,options);
    window.addEventListener('pointercancel',lift,options);
    window.addEventListener('keydown',stir,options);
    window.addEventListener('wheel',stir,options);
    window.addEventListener('blur',lose,{signal:abort.signal});
    canvas.ownerDocument.documentElement.addEventListener('pointerleave',lose,{signal:abort.signal});
    return ()=>{ lose(); abort.abort(); };
  }

  /** 被点名的节点或落点优先，其次是身边的指针。两者都没有就看自己的。 */
  attend(seat:HTMLElement, look?:string) {
    const now=performance.now(), {pointer,gaze,heading,last,center}=this;
    const box=seat.getBoundingClientRect();
    const x=box.left+box.width/2, y=box.top+box.height/2;
    const scale=this.unit*seat.clientWidth/(box.width||1);
    let near=0;
    const see=(dx:number,dy:number,strength:number)=>{
      gaze.x=dx*scale;
      gaze.y=-dy*scale-this.offsetY;
      near=strength;
    };
    this.over=false;
    if (!this.drag && !this.dormant) {
      const page=seat.ownerDocument;
      const target=look===DROP ? page.querySelector('.react-flow__node.drop-target .graph-node, [data-receive]')
        : look && seat.closest('.graph-section, dialog')?.querySelector('.graph-node[data-space-node="'+CSS.escape(look)+'"]');
      if (target) {
        const at=target.getBoundingClientRect();
        see(at.left+at.width/2-x,at.top+at.height/2-y,1);
      } else if (look===DROP) {
        // 还没到落点时朝着被带去的方向看。
        heading.x+=.25*((last ? x-last.x : 0)-heading.x);
        heading.y+=.25*((last ? y-last.y : 0)-heading.y);
        see(heading.x*20,heading.y*20,limit(hypot(heading.x,heading.y)/2));
      } else if (pointer) {
        const dx=pointer.x-x, dy=pointer.y-y;
        // 从它此刻所在的地方量，不是从座位量。
        const gx=dx*scale, gy=-dy*scale-this.offsetY;
        const strength=limit((REACH-hypot(gx-center.x,gy-center.y)/scale)/(REACH*.3));
        if (strength) see(dx,dy,strength);
        this.over=!!this.hit(gx,gy);
      }
    }
    this.last={x,y};
    this.near=near;
    if (this.dormant) return;
    this.pose.attend(near>.2);
    this.pose.doze(now-this.stirred>DOZE);
  }

  /** 刚到一个新地方，圆环和液面跟着晃一下。 */
  land() {
    const {velocity}=this.pose;
    velocity.s+=26;
    velocity.b+=40;
    velocity['%']+=90;
    this.last=undefined;
  }

  /** 还没醒时每点一下的回弹，越立体弹得越明显。 */
  nudge(depth:number) {
    const {velocity}=this.pose;
    this.squashAngle=PI/2;
    this.squeezeSpeed-=2+5*depth;
    velocity.p+=22*depth;
    velocity.b+=60*depth;
    velocity['%']+=30*depth;
    this.slosh+=1.6*depth;
  }

  /** 在座位上和飞在外面时都能抓住它。手势绑在两处，指针捕获后不再跟丢。 */
  interact(seat:HTMLElement, canvas:HTMLCanvasElement) {
    const abort=new AbortController(), options={signal:abort.signal};
    let last=0, vx=0, vy=0;
    const position=(event:PointerEvent)=>{
      const box=seat.getBoundingClientRect();
      const x=(event.clientX-box.left-box.width/2)*this.unit;
      const y=(box.height/2-event.clientY+box.top)*this.unit-this.offsetY;
      Object.assign(this.gaze,{x,y});
      return {x,y};
    };
    const on=<K extends keyof HTMLElementEventMap>(type:K,use:(event:HTMLElementEventMap[K])=>void)=>{
      for (const el of new Set<HTMLElement>([seat,canvas])) el.addEventListener(type,event=>{
        // 画布在座位里面，同一次事件只处理一回。
        if (el===seat && event.target===canvas) return;
        use(event);
      },options);
    };
    const cursor=(value:string)=>{ seat.style.cursor=canvas.style.cursor=value; };
    on('pointerdown',event=>{
      if (!event.isPrimary || event.button!==0) return;
      const {x,y}=position(event), part=this.hit(x,y);
      if (!part) return this.pose.play(1,6);
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      cursor('grabbing');
      this.drag={part,id:event.pointerId,start:this.pose.time,x,y,moved:false,angle:atan2(y-this.orbit.y,x-this.orbit.x)};
      this.stroke=vx=vy=0;
      last=event.timeStamp;
    });
    on('pointermove',event=>{
      if (!event.isPrimary) return;
      const {drag,gaze,pose}=this;
      const {x,y}=position(event);
      const dx=x-gaze.x,dy=y-gaze.y;
      const dt=Math.max(4,event.timeStamp-last)/1000;
      last=event.timeStamp;
      if (hypot(dx,dy)/dt<90) {
        vx+=.4*(dx/dt-vx);
        vy+=.4*(dy/dt-vy);
      }
      if (!drag) cursor(this.hit(x,y)?'grab':'default');
      if (drag?.part==='ring') {
        const angle=atan2(y-this.orbit.y,x-this.orbit.x);
        let delta=angle-drag.angle;
        delta-=round(delta/TAU)*TAU;
        drag.angle=angle;
        this.turn-=delta;
        this.speed+=.35*(-delta/dt-this.speed);
        pose.velocity.r-=9*delta;
      } else if (drag?.part==='body' && hypot(x-this.center.x,y-this.center.y)>1.2) {
        drag.moved=true;
      } else if (!drag?.moved && this.hit(x,y)==='body' && hypot(dx,dy)<.6) {
        this.stroke=Math.min(4,this.stroke+hypot(dx,dy));
        if (this.stroke>1.3 && pose.mood!==5) pose.play(5,2);
      }
    });
    const cancel=()=>{ this.drag=undefined; cursor(''); };
    on('pointerup',event=>{
      const {drag,pose}=this;
      if (!drag || event.pointerId!==drag.id) return;
      cancel();
      const duration=pose.time-drag.start;
      if (drag.part==='ring') {
        this.speed=duration<.25 ? 13*Math.sign(drag.x||1) : limit(this.speed,-26,26);
        pose.play(1,4);
      } else if (drag.part==='sat') {
        if (duration<.25) pose.velocity.o+=260;
        else {
          const scale=limit(15/(hypot(vx,vy)||1));
          this.satellite.vx=vx*scale;
          this.satellite.vy=vy*scale;
          this.release=0;
        }
        pose.play(1,4);
      } else if (drag.moved) pose.play(3,0);
      else if (duration<.3) this.poke(drag.x-this.center.x,drag.y-this.center.y);
      else if (this.stroke<.6) { pose.bounce(.35+limit(duration)); pose.play(3,7); }
    });
    on('lostpointercapture',cancel);
    on('pointercancel',cancel);
    window.addEventListener('blur',cancel,options);
    on('keydown',event=>{
      if (isComposingKey(event)) return;
      const arrows:Record<string,number[]>={ArrowLeft:[-3,0],ArrowRight:[3,0],ArrowUp:[0,2],ArrowDown:[0,-2]};
      if (event.key in arrows) {
        const [x,y]=arrows[event.key];
        this.gaze={x,y,until:this.pose.time+3};
      } else if (isSubmitKey(event) || event.key===' ') {
        if (!event.repeat) this.poke(random(-.7,.7),.4);
      } else return;
      event.preventDefault();
    });
    return ()=>{ cancel(); abort.abort(); };
  }
}
