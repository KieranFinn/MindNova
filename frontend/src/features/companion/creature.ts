import { limit, Pose, random } from './pose';
import { DROP } from './route';
import { follow, point, Shake } from './spring';
import { isComposingKey, isSubmitKey } from '../../shared/keyboard';

const {cos,sin,hypot,atan2,tanh,abs,round,PI}=Math;
const TAU=2*PI;
/** 指针离画布中心多近才会被注意到，屏幕像素。再远就不理会，不满屏追着看。 */
const REACH=260;
const DOZE=180_000;
/** 卫星最多离身子这么远，画布正好装得下。 */
const LEASH=5.4;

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
  private pointer?:{x:number;y:number;at:number};
  /** 指针在窗口里的速度，屏幕像素每秒。 */
  private rush=0;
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
  private petted=-1;
  private shake=new Shake();
  /** 卫星被攥着不放多久了，或者刚被抛出去。 */
  private teased=0;
  private flung=false;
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
    if (this.flung && this.release>.55) {
      this.flung=false;
      this.pose.react('喜4',3,7);
    }
    if (this.drag?.part==='sat' && (this.teased+=dt)>3) {
      this.teased=1.2;
      this.pose.heart.feel('哀3');
      if (this.pose.heart.mood===9) this.pose.play(9,0);
    }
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

  /** 连着戳：注意到、笑、痒、兴奋、够了。同一下在不同心情里意思不同。 */
  private poke(x:number,y:number) {
    const {pose}=this, {heart}=pose;
    this.pokes=pose.time-this.lastPoke<1.3 ? this.pokes+1 : 1;
    this.lastPoke=pose.time;
    this.squashAngle=atan2(y,x);
    this.squeezeSpeed-=8;
    pose.velocity.x-=24*x;
    pose.velocity.y-=16*y;
    pose.velocity.r-=20*x;
    pose.velocity.b+=random(-50,50);
    pose.velocity.u+=28;
    const {pokes}=this;
    if (pose.mood===11) pose.react('困-9',11,9);
    else if (heart.mood===10) pose.react(pokes>2 ? '怒3' : '怒-2',10,pokes>2 ? undefined : 1);
    else if (heart.mood===9) pose.react('哀-4爱3');
    else if (heart.mood===5 && pokes<5) pose.react('爱1羞3',pokes>2 ? 7 : 5);
    else if (pokes===3) pose.react('喜4',3,3);
    else pose.react(['奇4','喜5奇-2','','兴7喜-5','兴3','怒6喜-6兴-6','怒5'][Math.min(pokes,7)-1]);
  }

  /** 只记下指针在哪，每帧用一次。画布挂在哪里都能感到有人靠近。 */
  sense(canvas:HTMLCanvasElement) {
    const abort=new AbortController(), options={signal:abort.signal,capture:true,passive:true};
    const see=(event:PointerEvent)=>{
      this.stirred=performance.now();
      if (!event.isPrimary) return;
      const {clientX:x,clientY:y,timeStamp:at}=event, last=this.pointer;
      this.rush=last ? hypot(x-last.x,y-last.y)*1000/Math.max(4,at-last.at) : 0;
      this.pointer={x,y,at};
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
    // 悬浮窗感觉不到主窗口里的操作，灯有变化就说明用户还在忙，先不睡。
    window.addEventListener('mindnova:companion',stir,options);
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
    // 上一次事件的位置单独记，gaze 每帧都会被改写。
    let last=0, vx=0, vy=0, lx=0, ly=0;
    const position=(event:PointerEvent)=>{
      const box=seat.getBoundingClientRect();
      const x=(event.clientX-box.left-box.width/2)*this.unit;
      const y=(box.height/2-event.clientY+box.top)*this.unit-this.offsetY;
      const dx=x-lx, dy=y-ly;
      [lx,ly]=[x,y];
      Object.assign(this.gaze,{x,y});
      return {x,y,dx,dy};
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
      if (!part) return this.pose.react('奇4困-9',1,abs(x)>1.5 ? 6 : 1);
      // 指针捕获只负责接收后续移动。抓住时也要阻止 WebKit 从标题栏开始拖选正文。
      event.preventDefault();
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      cursor('grabbing');
      this.drag={part,id:event.pointerId,start:this.pose.time,x,y,moved:false,angle:atan2(y-this.orbit.y,x-this.orbit.x)};
      this.stroke=vx=vy=this.teased=0;
      this.shake.reset();
      last=event.timeStamp;
    });
    on('pointermove',event=>{
      if (!event.isPrimary) return;
      const {drag,pose}=this;
      const {x,y,dx,dy}=position(event);
      const dt=Math.max(4,event.timeStamp-last)/1000;
      last=event.timeStamp;
      if (hypot(dx,dy)/dt<90) [vx,vy]=[vx+.4*(dx/dt-vx),vy+.4*(dy/dt-vy)];
      if (!drag) cursor(this.hit(x,y)?'grab':'default');
      if (drag?.part==='ring') {
        const angle=atan2(y-this.orbit.y,x-this.orbit.x);
        let delta=angle-drag.angle;
        delta-=round(delta/TAU)*TAU;
        drag.angle=angle;
        this.turn-=delta;
        this.speed+=.35*(-delta/dt-this.speed);
        pose.velocity.r-=9*delta;
      } else if (drag?.moved) {
        if (this.shake.swing(dx,dy,dx/dt/this.unit,pose.time)) pose.react('惊9喜-5',8,9);
      } else if (drag?.part==='body' && hypot(x-this.center.x,y-this.center.y)>1.2) {
        drag.moved=true;
        pose.heart.feel('惊2困-9');
      } else if (!drag && event.pointerType==='mouse' && this.rush>1400 && !this.over && this.hit(x,y)==='body'
        && pose.heart.energy[8]<.1 && pose.heart.mood!==5) {
        // 指针猛地冲过来会吓到它，刚吓过或正被宠着时除外。
        pose.react('惊3',8,0);
      } else if (!drag?.moved && this.hit(x,y)==='body' && hypot(dx,dy)<.6) {
        this.stroke=Math.min(4,this.stroke+hypot(dx,dy));
        if (this.stroke>1.3 && pose.time-this.petted>.6) {
          this.petted=pose.time;
          pose.heart.feel('爱2怒-3哀-3惊-3羞-1困-2');
          if (pose.heart.mood===5 && !(pose.acting && pose.mood===5)) pose.play(5,this.stroke>2.6 ? 3 : 2);
        }
      }
    });
    const cancel=()=>{ this.drag=undefined; cursor(''); };
    on('pointerup',event=>{
      const {drag,pose}=this;
      if (!drag || event.pointerId!==drag.id) return;
      cancel();
      const duration=pose.time-drag.start;
      if (drag.part==='ring') {
        const quick=duration<.25, fast=abs(this.speed);
        this.speed=quick ? 13*Math.sign(drag.x||1) : limit(this.speed,-26,26);
        pose.react(quick ? '奇3' : fast>13 ? '兴6' : '傲4');
      } else if (drag.part==='sat') {
        if (duration<.25) {
          pose.velocity.o+=260;
          pose.react('奇3喜1',1,4);
        } else {
          const scale=limit(15/(hypot(vx,vy)||1));
          this.satellite.vx=vx*scale;
          this.satellite.vy=vy*scale;
          this.release=0;
          this.flung=hypot(vx,vy)/this.unit>350;
          pose.heart.feel(this.flung ? '兴4哀-9' : '喜3哀-9');
        }
      } else if (drag.moved) {
        if (!this.shake.dizzy) pose.react(hypot(vx,vy)/this.unit>620 ? '兴6' : '喜4');
      }
      else if (duration<.3) this.poke(drag.x-this.center.x,drag.y-this.center.y);
      else if (this.stroke<.6) {
        pose.heart.feel(duration>.88 ? '兴6' : '喜4');
        pose.bounce(.35+limit(duration/1.1));
        if (pose.heart.mood===4) pose.play(4,8); else pose.play(3,7);
      }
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
