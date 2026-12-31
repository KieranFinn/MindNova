import { glow } from './breath';
import { Creature } from './creature';
import { createGlass } from './glass';
import { Pose } from './pose';
import type { Lamp } from './signals';
import type { Stage } from '../intent/lights';
import { effects, type Feeling } from './feelings';
import { acts, type Act } from './route';
import { moods } from './moves';

export type Mind = { finish:number; lamp?:Lamp; /** 没有灯时也在忙的事。 */ stage?:Stage; look?:string };
const parseColor = (value:string) => {
  const s=value.trim();
  if (s.startsWith('#')) return [1,3,5].map(i=>parseInt(s.slice(i,i+2),16)/255);
  const channels=(s.match(/[\d.]+/g) || []).slice(0,3).map(Number);
  return channels.length===3 ? channels.map(n=>s.startsWith('color(')?n:n/255) : [0,0,0];
};

/** 一张画布一个身子。换位置只是换了个父元素，动作、液面和视线都接着来。 */
export function createPlayer(canvas:HTMLCanvasElement) {
  const page=canvas.ownerDocument, data=canvas.dataset;
  const media=matchMedia('(prefers-reduced-motion: reduce)');
  const phone=page.documentElement.dataset.shell==='android';
  let awaken=phone;
  let mind:Mind={finish:0}, visible=false, hands=false, frame=0, last=0, opened=-1e4, began=0;
  // 醒之前随点击一级级长出体积。tint 是标志的主题色，醒来后慢慢换成心情的颜色。
  let grown=1, growing=1, tint=0;
  // 液体此刻的颜色，慢慢追上心情，换情绪时不会突然跳色。
  let tone:number[]|undefined;
  let loose=false, bound:HTMLElement|null=null;
  let glass:ReturnType<typeof createGlass>;
  let colors:ReturnType<typeof palette>;
  let unbind:(()=>void)|undefined, unsense:(()=>void)|undefined;
  const stopped=()=>media.matches;
  const shown=()=>(visible || loose) && canvas.isConnected && !page.hidden;
  const seat=()=>canvas.parentElement!;
  const blend=(a:number[],b:number[],t:number)=>a.map((n,i)=>n+(b[i]-n)*t);
  const pet=new Creature(new Pose(({mood,move})=>{
    data.act=move===undefined ? moods[mood].name : moods[mood].moves[move].name;
  },emit));

  function palette() {
    const style=getComputedStyle(canvas.parentElement!);
    const get=(name:string)=>parseColor(style.getPropertyValue('--'+name));
    return {
      paper:get('card'),ink:get('ink'),accent:get('accent'),dark:style.colorScheme==='dark',
      gem:get('pet-gem-'+mind.finish),shine:get('pet-shine-'+mind.finish),
      moods:moods.map((_,i)=>get('pet-mood-'+i)),lamp:parseColor(style.color),
    };
  }

  const sparks=new Set<Animation>();
  // 被戳到、替用户高兴或自己玩时才冒星星，灯引起的动作不往页面上撒东西。
  function emit(symbol:string,count:number) {
    const host=canvas.parentElement;
    if (!host || stopped() || !(pet.pose.manual || pet.pose.whim)) return;
    const {pose,unit,center,offsetY}=pet;
    const scale=pose.body.z/10/unit;
    for (let i=0;i<count;i++) {
      const el=page.createElement('span');
      el.className='companion-spark';
      const signs:Record<string,string>={s:'✦',h:'♥',c:'●',d:'♦',n:'♪',z:'Z'};
      el.textContent=signs[symbol] ?? symbol;
      el.setAttribute('aria-hidden','true');
      el.style.color='var(--pet-mood-'+(symbol==='h'?5:symbol==='d'?9:pose.mood)+')';
      host.append(el);
      const a=i/count*Math.PI*2+.6;
      const dx=symbol==='s'?Math.cos(a):((i%2)*2-1)*.65;
      const dy=symbol==='s'?Math.sin(a):symbol==='d'?-1:1;
      const transform=(r:number,k:number)=>'translate('+(center.x/unit+dx*r*scale)+'px,'+
        (-(center.y+offsetY)/unit-dy*r*scale)+'px) scale('+k+')';
      const animation=el.animate([{transform:transform(.6,0)},{transform:transform(1.25,1),offset:.28},
        {transform:transform(2,.7),opacity:0}], {duration:1100,delay:i*(symbol==='s'?12:130),easing:'ease-out',fill:'both'});
      sparks.add(animation);
      animation.onfinish=animation.oncancel=()=>{ sparks.delete(animation); el.remove(); };
    }
  }

  function draw() {
    if (!glass || !canvas.width) return;
    const {pose,center,orbit,satellite,tilt,ripple,squashAngle,squash,offsetY}=pet;
    const {body,time,blink,eyes,acting,mood}=pose;
    const {lamp}=mind;
    const {moods:tones,lamp:hue,...surface}=colors;
    // 灯亮一分，液面涨一分，卫星也亮一分。
    const light=lamp ? stopped() ? lamp.strength/200 : glow(lamp,performance.now()-began) : 0;
    const share=lamp ? lamp.strength/100*(.4+.6*light) : 0;
    const liquid=blend(blend(stopped() || !tone ? tones[mood] : tone,hue,share),surface.accent,tint);
    const calmGlow=.3+.16*Math.sin(time*(1+moods[mood].tempo));
    const energy=pet.dormant ? .3*grown : stopped() ? .3+light : Math.min(1.6,(lamp ? .2+1.1*light : calmGlow)+body['%']/10);
    const face=pet.dormant ? 0 : stopped() ? 1 : Math.min(1,Math.max(0,(performance.now()-opened)/260));
    const camera=place(offsetY);
    const gem=blend(surface.accent,surface.gem,grown), shine=blend(blend(surface.accent,[1,1,1],.45),surface.shine,grown);
    const ground=hands || pet.dormant ? Math.max(0,1-pet.away/1.5)*grown : 0;
    glass.draw({...surface,gem,shine,body:{...body,'&':body['&']+1.3*light,z:(body.z+.3*light)*pet.size},center,orbit,satellite,
      basis:pet.basis(),camera,tilt,ripple,squashAngle,squash,pixel:pet.unit*canvas.clientWidth/canvas.width,
      time,blink,eyes,acting,energy,liquid,face,ground,lining:hands || pet.dormant ? 0 : .9,reduced:stopped()});
  }

  /** 画布跟着身子走，身子始终在画布中间，挪到哪里都不会被切掉。返回画布中心对着的世界坐标。 */
  function place(offsetY:number) {
    const {center,unit}=pet;
    if (seat().dataset.place==='desk') return {x:0,y:-offsetY};
    const dense=window.devicePixelRatio||1, snap=(n:number)=>Math.round(n*dense)/dense;
    const x=snap(center.x/unit), y=snap(-(center.y+offsetY)/unit);
    canvas.style.transform='translate('+x+'px,'+y+'px)';
    if (loose) {
      const box=seat().getBoundingClientRect();
      canvas.style.left=snap(box.left+box.width/2)+'px';
      canvas.style.top=snap(box.top+box.height/2)+'px';
    }
    return {x:x*unit,y:-y*unit-offsetY};
  }
  /** 被拎出标题栏时升到最上层，侧栏和正文都挡不住它。回到原位再放下来。 */
  function lift(on:boolean) {
    if (on===loose || (on && !canvas.showPopover)) return;
    loose=on;
    if (on) {
      canvas.popover='manual';
      canvas.showPopover();
    } else {
      canvas.removeAttribute('popover');
      canvas.style.left=canvas.style.top='';
    }
  }
  // 标志里的球比桌宠小一圈，长大的过程先慢后快再慢。
  const size=()=>.7125+.2875*grown*grown*(3-2*grown);

  function animate(now:number) {
    frame=0;
    if (!shown() || !glass || stopped()) return;
    frame=requestAnimationFrame(animate);
    const elapsed=last ? now-last : 16;
    if (last && elapsed<32) return;
    last=now;
    // 手机上冷启动、回到前台或打开抽屉，等实际露面再变身。只重演动作，不给心情重复加分。
    if (awaken && pet.free && !pet.dormant) {
      awaken=false;
      grown=0;
      tint=1;
      opened=performance.now()+240;
      const [mood,move]=acts.hatch;
      pet.pose.play(mood,move);
    }
    pet.attend(seat(),mind.look);
    const watching=pet.near>.2 ? '' : undefined;
    if (data.watching!==watching) { if (watching===undefined) delete data.watching; else data.watching=watching; }
    const dt=Math.min(.05,elapsed/1000);
    const steps=Math.ceil(120*dt);
    grown+=(growing-grown)*Math.min(1,dt*(growing>grown ? 9 : 2.6));
    if (!pet.dormant) tint=Math.max(0,tint-dt*.8);
    pet.size=size();
    for (let i=0;i<steps;i++) pet.tick(dt/steps);
    const mood=colors.moods[pet.pose.mood];
    tone=blend(tone ?? mood,mood,Math.min(1,dt*4));
    if (pet.free) lift(!pet.resting);
    canvas.style.pointerEvents=loose && pet.over ? 'auto' : '';
    draw();
  }

  function stop() {
    cancelAnimationFrame(frame);
    last=frame=0;
    for (const spark of sparks) spark.cancel();
  }
  function announce(ok:boolean) {
    data.renderer=ok ? 'webgl' : 'none';
    const active=ok && hands && !stopped();
    const host=canvas.parentElement;
    canvas.setAttribute('aria-hidden','true');
    if (active && host) {
      host.tabIndex=0;
      host.setAttribute('role','button');
      host.setAttribute('aria-label','戳一戳桌宠，方向键引导目光');
    } else for (const name of ['role','tabindex','aria-label']) host?.removeAttribute(name);
  }
  function refresh() {
    stop();
    if (!shown()) return;
    glass ??= createGlass(canvas);
    announce(!!glass);
    if (!glass) return;
    const w=canvas.clientWidth, h=canvas.clientHeight;
    if (!w || !h) return;
    // 节点随星图缩放，按屏幕上的实际大小取清晰度。量外层，淡入时自己正缩着。
    const host=seat(), outer=host.parentElement!, wide=host.clientWidth||w;
    const zoom=outer.getBoundingClientRect().width/(outer.clientWidth||1) || 1;
    const ratio=Math.min(3,(window.devicePixelRatio||1)*zoom,Math.sqrt(600000/(w*h)));
    const width=Math.max(1,Math.round(w*ratio)), height=Math.max(1,Math.round(h*ratio));
    if (canvas.width!==width) canvas.width=width;
    if (canvas.height!==height) canvas.height=height;
    pet.unit=Math.max(3.5/(host.clientHeight||h),4.5/wide);
    pet.extent=wide*pet.unit/2;
    pet.free=hands && host.dataset.place==='home';
    pet.size=size();
    colors=palette();
    draw();
    if (!stopped()) frame=requestAnimationFrame(animate);
  }

  const seen=new Set<string>();
  function signal() {
    const {lamp,stage}=mind;
    const key=lamp && lamp.stage+lamp.id;
    const fresh=!!key && !seen.has(key);
    if (fresh) {
      seen.add(key);
      if (seen.size>32) seen.delete(seen.values().next().value!);
    }
    pet.pose.signal(stage ?? lamp?.stage,!stopped() && (!!stage || fresh),lamp?.ms);
  }
  function rest() {
    unbind?.();
    unsense?.();
    unbind=unsense=undefined;
    if (stopped()) {
      awaken=false;
      for (let i=0;i<60;i++) pet.tick(1/120);
    } else {
      unsense=pet.sense(canvas);
      if (hands && canvas.parentElement) unbind=pet.interact(canvas.parentElement,canvas);
    }
    refresh();
  }
  const lost=(event:Event)=>{ event.preventDefault(); stop(); glass=null; announce(false); };
  const resize=new ResizeObserver(refresh);
  const intersection=new IntersectionObserver(([entry])=>{ visible=entry.isIntersecting; refresh(); });
  const theme=new MutationObserver(()=>{ if (shown() && glass) { colors=palette(); draw(); } });
  theme.observe(canvas.closest('[data-theme]') ?? page.documentElement,{attributes:true,attributeFilter:['data-theme','data-shifting']});
  resize.observe(canvas);
  intersection.observe(canvas);
  const visibility=()=>{
    if (phone && page.hidden && pet.free && !stopped()) awaken=true;
    refresh();
  };
  page.addEventListener('visibilitychange',visibility);
  media.addEventListener('change',rest);
  canvas.addEventListener('webglcontextlost',lost);
  canvas.addEventListener('webglcontextrestored',refresh);
  opened=performance.now();
  signal();
  rest();

  return {
    /** 接到新的位置。只有原位和悬浮窗能上手摸，别处的点按留给节点和按钮。 */
    settle(touchable:boolean, fresh:boolean) {
      // 换对话时标题栏重建，座位是新的，手势要重新绑上去。
      const changed=hands!==touchable || bound!==canvas.parentElement;
      hands=touchable;
      bound=canvas.parentElement;
      if (phone && changed && hands && bound?.closest('.drawer-open')) awaken=true;
      lift(false);
      if (fresh) pet.land();
      if (changed) rest(); else refresh();
    },
    think(next:Mind) {
      const prev=mind;
      mind=next;
      const {lamp}=next;
      if (prev.lamp?.id!==lamp?.id) began=lamp?.at ?? performance.now();
      if (prev.lamp?.id!==lamp?.id || prev.lamp?.stage!==lamp?.stage || prev.stage!==next.stage) {
        signal();
        if (stopped()) for (let i=0;i<60;i++) pet.tick(1/120);
      }
      if (prev.finish!==next.finish) pet.pose.velocity['%']+=90;
      if (shown() && glass) { colors=palette(); draw(); }
    },
    /** 标志长出几分体积，满了就是醒来。 */
    grow(depth:number) {
      if (depth<1) {
        awaken=false;
        if (!pet.dormant) { pet.dormant=true; pet.pose.hush(true); grown=growing=0; tint=1; }
        if (depth>growing) pet.nudge(depth);
        growing=depth;
      } else if (pet.dormant) {
        pet.dormant=false;
        pet.pose.hush(false);
        growing=1;
      }
      if (!stopped()) return;
      grown=growing;
      if (!pet.dormant) tint=0;
      refresh();
    },
    /** 用户的话里带着心情，它跟着有反应。 */
    feel(feeling:Feeling, level:1|2|3) {
      if (stopped() || pet.dormant) return;
      awaken=false;
      pet.pose.heart.ease();
      pet.pose.react(effects[feeling][level-1]);
    },
    act(name:Act) {
      awaken=false;
      if (stopped()) return;
      // 从标志里出来时先是一颗空玻璃球，随后睁眼。
      if (name==='hatch') opened=performance.now()+240;
      const [mood,move,change]=acts[name];
      pet.pose.react(change,mood,move);
    },
    dispose() {
      stop();
      unbind?.();
      unsense?.();
      resize.disconnect();
      intersection.disconnect();
      theme.disconnect();
      media.removeEventListener('change',rest);
      page.removeEventListener('visibilitychange',visibility);
      canvas.removeEventListener('webglcontextlost',lost);
      canvas.removeEventListener('webglcontextrestored',refresh);
      glass?.dispose();
    },
  };
}
export type Player = ReturnType<typeof createPlayer>;
