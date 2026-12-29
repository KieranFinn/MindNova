import assert from 'node:assert/strict';
import test from 'node:test';
import type { Body, FigureSpec, Frame, Model, Palette } from '../../src/features/interactive/contract.ts';
import { Player } from '../../src/features/interactive/player.ts';
import { Assembly } from '../../src/features/interactive/scene/model.ts';
import { definition, startingState, validateSpec, type FigureState } from '../../src/features/interactive/state.ts';
import { timelineFor } from '../../src/features/interactive/lessonPanel.ts';
import { lessonFor } from '../../src/features/interactive/lesson.ts';
import { advanceTour, direction, offsetStage, readStage, stageStarts } from '../../src/features/interactive/tour.ts';
import { canvasHelp } from '../../src/features/interactive/gesture.ts';

const shape: Body = {id:'beam',name:'标尺',type:'tube',opacity:1,count:1,color:'accent',radius:.02,
  pos:[0,0,0],rot:[0,0,0],size:[1,1,1],scale:[1,1,1],pivot:[0,0,0],curve:['u',0,0]};
const model: Model = {kind:'scene', title:'测量',goal:'测长度',guide:'移动游标',camera:[0,0],
  duration:4,controls:[{key:'speed',min:.2,max:2,step:.1,initial:1,label:'倍率'}],vars:{},
  programs:{u:['$u'],time:['$t'],span:['$u','$n','*'],count:['$t',1,'+'],sweep:['$u','$t','+',1,'+']},
  readings:[],cues:[],objects:[shape],lesson:[{text:'起点',at:0,focus:['beam']},{text:'终点',at:2,focus:[]}]};
const palette: Palette = {accent:'#123456',bg:'#abcdef',ink:'#123456',muted:'#567891',secondary:'#fedcba',
  warm:'#acabde',grid:'#123456',danger:'#fedabc',dark:false};
const flow: FigureSpec = {kind:'flow', nodes:['选取','校准','通过','复查'],edges:[[0,1],[1,2],[1,3]]};

test('改变实例数量时用新的 n 求几何，纯视角和主题重绘复用同一相位的网格',()=>{
  const geometry = new Assembly({...model,objects:[{...shape,count:'count',curve:['span',0,0]}]});
  const params = {speed:1};
  const first = geometry.frame(0,params,palette)[0].mesh.box.center[0];
  const second = geometry.frame(2,params,palette);
  assert.equal(second.length,3);
  assert.ok(Math.abs(second[0].mesh.box.center[0]-first*3)<.0001);
  assert.equal(second[0].mesh,second[2].mesh);
  const animated = new Assembly({...model,objects:[{...shape,curve:['sweep',0,0]}]});
  const mesh = animated.frame(1,params,palette)[0].mesh;
  const stamp = mesh.stamp;
  for (let i=0;i<15;i++) animated.frame(1,{...params},{...palette});
  assert.equal(mesh.stamp,stamp);
  animated.frame(2,params,palette);
  assert.equal(mesh.stamp,stamp+1);
});

test('先验收起止点与案例路径，再播放或切换对照，图表不接受节点索引冒充幕号',()=>{
  const reject=[{label:'无效',reason:'和已测长度不一致'}];
  const row={title:'测量',clue:'记录',result:'记录',why:'两次记录可以直接对比',reject};
  const walk={given:'有记录',aim:'确认测量结果',review:'已核对两次测量',changes:[],steps:[{...row,focus:[0]},{...row,focus:[1]}]};
  const chart={kind:'chart',values:[4,8],walk};
  assert.ok(validateSpec(chart));
  assert.equal(validateSpec({...chart,walk:{...walk,steps:[{...walk.steps[0],node:77},walk.steps[1]]}}),undefined);
  const choices=[{to:3,reason:'两次结果一致，无需复查'}];
  const steps=[{...row,node:0},{...row,node:1,reject:choices},{...row,node:2}];
  const valid=validateSpec({...flow,walk:{...walk,steps}});
  assert.ok(valid);
  assert.deepEqual(lessonFor(valid).route,[0,1,2]);
  assert.equal(validateSpec({...flow,walk:{...walk,steps:steps.slice(1)}}),undefined);
  assert.equal(validateSpec({...flow,walk:{...walk,steps:[steps[0],{...steps[1],reject:[...choices,{to:2,reason:'缺少结论'}]}]}}),undefined);
  const plan=lessonFor(flow), paused=advanceTour(plan,startingState(flow).tour,1000);
  assert.equal(direction(plan,paused).waiting,true);
  assert.deepEqual(paused.path,[0,1]);
});

const media = {matches:false};
function sandbox(spec:FigureSpec=model,lock=false) {
  media.matches=false;
  const page=Object.assign(new EventTarget(), {documentElement:{dataset:{}},hidden:false});
  const ctx = { save(){}, restore(){}, setTransform(){}, clearRect(){} };
  const points=new Set<number>();
  const canvas=Object.assign(new EventTarget(),{
    ownerDocument:page, getContext:()=>ctx,dataset:{},getBoundingClientRect:()=>({left:0,top:0,width:400,height:250}),
    setPointerCapture:(i:number)=>points.add(i),hasPointerCapture:(i:number)=>points.has(i),
    releasePointerCapture:(i:number)=>points.delete(i),
  }) as unknown as HTMLCanvasElement;
  const frames:Frame[]=[], changes:FigureState[]=[];
  const publications:FigureState[]=[];
  const requests=new Map<number,FrameRequestCallback>();
  let seq=0, disposed=0;
  class Observer {observe(){} disconnect(){}}
  Object.assign(globalThis,{
    window:Object.assign(new EventTarget(),{devicePixelRatio:1,matchMedia:()=>media}),matchMedia:()=>media,
    getComputedStyle:()=>({getPropertyValue:()=>''}),MutationObserver:Observer,ResizeObserver:Observer,
    requestAnimationFrame:(fn:FrameRequestCallback)=>{requests.set(++seq,fn);return seq;},
    cancelAnimationFrame:(i:number)=>requests.delete(i),
  });
  const player=new Player(spec,startingState(spec),canvas,{} as HTMLCanvasElement,()=>({
    draw:(frame)=>{frames.push(frame);return {text:''};},
    dispose:()=>{disposed++;},
  }),{display:value=>publications.push(value.state),change:value=>changes.push(value)},!lock);
  const frame=(ms:number)=>{const pending=[...requests.values()];requests.clear();pending.forEach(f=>f(ms));};
  const emit=(type:string,fields:Record<string,unknown>)=>{
    const event=Object.assign(new Event(type,{cancelable:true}),fields);
    canvas.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const key=(name:string,options={})=>emit('keydown',{key:name,...options});
  const point=(name:string,x:number,y:number,id=1)=>emit(name,{clientX:x,clientY:y,pointerId:id,button:0});
  return {player,frame,frames,publications,changes,key,emit,point,points,page,requests,dispose:()=>{
    player.dispose();player.dispose();assert.equal(disposed,1);assert.equal(requests.size,0);
  }};
}

test('全文定位沿真实分叉走，重读前文保留已选路线，锁定时不跳转',()=>{
  const {player,dispose}=sandbox(flow);
  player.read(3);
  assert.deepEqual(player.current().tour.path,[0,1,3]);
  assert.equal(player.direction().chapter.id,3);
  player.read(0);
  assert.deepEqual(player.current().tour.path,[0,1,3]);
  player.step();
  player.step();
  assert.equal(player.direction().chapter.id,3);
  player.read(2);
  assert.deepEqual(player.current().tour.path,[0,1,2]);
  const before=player.current();
  player.read(-1); player.read(100); player.read(NaN);
  player.interactive(false);
  player.read(0);
  assert.equal(player.current(),before);
  dispose();
});

test('三维讲解从全图回到指定时刻，保留播放设置、原参数和全图镜头',()=>{
  const {player,frame,dispose}=sandbox(model);
  player.mode('all');
  player.rate(2);
  player.labels();
  player.nudge(.1,-.1,true);
  const {view,params}=player.current();
  player.toggle();
  player.read(1);
  frame(1000);frame(1500);
  const s=player.current();
  assert.equal(s.tour.mode,'guide');
  assert.equal(s.time,2);
  assert.equal(s.tour.elapsed,0);
  assert.equal(s.view.rate,2);
  assert.equal(s.view.labels,view.labels);
  assert.equal(s.params,params);
  player.mode('all');
  assert.deepEqual(player.current().view,view);
  dispose();
});

test('连续动作归成一段讲解，跳转跟随幕号而非节点编号',()=>{
  const {tour,view}=startingState(flow);
  const plan=structuredClone(lessonFor(flow));
  plan.route=[1,3,2];
  const selected={...tour,path:plan.route,index:2,compare:0,manual:true};
  for(const id of [1,3]) plan.chapters[id].decision={group:0} as NonNullable<typeof plan.chapters[number]['decision']>;
  assert.deepEqual(stageStarts(plan.chapters,selected),[0,2]);
  const read=readStage(plan,selected,3,view)!;
  assert.equal(read.index,0);
  assert.equal(read.manual,false);
  assert.equal(read.compare,undefined);
  assert.equal(offsetStage(plan.chapters,read,1),2);
  assert.equal(offsetStage(plan.chapters,selected,-1),0);
  assert.equal(readStage(plan,selected,0,view),undefined);
});

test('播放器逐帧、变速、跨章和恢复共用进度，倍率不会回写过去',()=>{
  const spec={...model,duration:12};
  const {player,frame,dispose}=sandbox(spec);
  player.mode('all');
  for (const rate of [1,4]) {
    player.jump(0);
    player.step();
    const first=player.current();
    player.rate(rate);
    player.toggle();
    for(let i=0;i<=60;i++)frame(1000*rate+i*1000/60);
    player.pause();
    assert.equal(first.time,1/30);
    assert.equal(first.tour.elapsed,first.time);
    const current=player.current();
    assert.equal(current.step,rate*30+1);
    assert.equal(current.tour.index,rate===4 ? 1 : 0);
    const restored=startingState(spec,current);
    assert.equal(restored.time,current.time);
    assert.equal(restored.step,current.step);
  }
  player.jump(1e6);
  assert.equal(player.current().step,definition(spec).maxStep);
  player.jump(-1);
  assert.equal(player.current().step,0);
  dispose();
});

test('十次快进与直接拖至末端一致，普通路径一次重播，分叉等选择',()=>{
  for (const spec of [{...model,duration:12}, flow]) {
    const {player,dispose}=sandbox(spec);
    if (spec.kind==='scene') player.mode('all');
    const def=definition(spec);
    const clock=()=>timelineFor(spec,def,player.current());
    const path=player.current().tour.path;
    for (let i=0;i<10;i++) {
      assert.equal(clock().finished,false);
      player.forward();
    }
    const end=clock();
    assert.equal(end.value,end.max);
    assert.equal(end.finished,true);
    assert.equal(end.blocked,spec.kind==='flow');
    assert.deepEqual(player.current().tour.path,path);
    player.jump(0);
    player.jump(end.max);
    assert.deepEqual(clock(),end);
    player.toggle();
    if (end.blocked) {
      assert.deepEqual(clock(),end);
      player.go(3);
      assert.deepEqual(player.current().tour.path,[0,1,3]);
    } else assert.equal(clock().value,0);
    dispose();
  }
});

test('普通按键和输入法不夺取镜头，快捷键与按钮共享复位、暂停和单步语义',()=>{
  const {player,key,dispose}=sandbox();
  const start=player.current();
  assert.equal(key('Tab'),false);
  assert.equal(key('ArrowRight',{keyCode:229}),false);
  assert.equal(key('PageDown',{isComposing:true}),false);
  assert.equal(player.current(),start);
  assert.equal(key('ArrowRight'),true);
  assert.equal(player.current().tour.manual,true);
  assert.equal(key('Home'),true);
  assert.equal(player.current().tour.manual,false);
  assert.equal(key('PageDown'),true);
  assert.equal(player.current().time,2);
  assert.equal(key('PageUp'),true);
  assert.equal(player.current().time,0);
  assert.equal(key(']'),true);
  assert.equal(player.current().view.selected,0);
  dispose();
});

test('进度随可见帧前进，不逐帧刷新说明或持久化，暂停和释放时停止',()=>{
  const {player,frame,changes,publications,dispose}=sandbox();
  const ticks:number[]=[];
  player.position=p=>ticks.push(p);
  const base=performance.now();
  player.toggle();
  for (let i=0;i<=60;i++) frame(base+i*1000/60);
  assert.equal(ticks.length,61);
  assert.ok(ticks.slice(1).every((p,i)=>p>ticks[i]));
  assert.ok(publications.length<20);
  assert.equal(changes.length,0);
  player.pause();
  frame(base+1250);
  assert.equal(changes.length,1);
  assert.equal(ticks.length,61);
  player.mode('all');
  player.toggle();
  frame(base+1300); frame(base+1350);
  assert.equal(ticks.at(-1),player.current().step);
  dispose();
  assert.equal(player.position,undefined);
});

test('给键盘与朗读界面的说明取当前图的名称、标签和数值',()=>{
  assert.equal(canvasHelp(flow).description,'选取、校准、通过、复查');
  assert.equal(canvasHelp(model).description,'标尺');
  assert.match(canvasHelp(model).instructions,/Shift.*Page Up.*Home/);
  assert.equal(canvasHelp({kind:'chart',labels:['前','后'],values:[-.05,10]}).description,'前 -0.05，后 10');
});

test('滚轮按帧提交，隐藏和卸载都会落下最后的手势，锁定后无法继续拖动',()=>{
  const {player,emit,point,points,frame,changes,dispose}=sandbox(flow);
  assert.equal(emit('wheel',{deltaY:100,clientX:100,clientY:100}),false);
  for (let i=0;i<24;i++) assert.equal(emit('wheel',{ctrlKey:true,deltaY:-2,clientX:200,clientY:125}),true);
  assert.equal(changes.length,0);
  frame(performance.now()+16);
  assert.equal(changes.length,1);
  assert.ok(Math.abs(changes[0].view.zoom-Math.exp(.24))<1e-8);
  point('pointerdown',10,20);point('pointermove',50,20);
  player.interactive(false);
  assert.equal(changes.at(-1)?.view.x,.1);
  assert.equal(points.size,0);
  const frozen=player.current();
  player.zoom(2);player.parameter('spacing',1.2);player.home();player.labels();player.reset();
  assert.equal(player.current(),frozen);
  player.interactive(true);
  emit('wheel',{ctrlKey:true,deltaY:-2,clientX:200,clientY:125});
  player.show(false);
  assert.equal(changes.at(-1),player.current());
  dispose();
});

test('快速连按按目标累计，拖动从已显示位置接管，开启减少动态效果立即到位',()=>{
  const {player,frame,frames,point,dispose}=sandbox(flow);
  const t=performance.now();
  player.zoom(1.25);player.zoom(1.25);
  assert.equal(player.current().view.zoom,1.5625);
  frame(t+45);
  const actual=frames.at(-1)!.view.zoom;
  assert.ok(actual>1 && actual<1.5625);
  point('pointerdown',100,100);point('pointermove',130,100);point('pointerup',130,100);
  assert.equal(player.current().view.zoom,actual);
  frame(t+500);
  assert.equal(frames.at(-1)?.view.x,.075);
  media.matches=true;
  player.zoom(1.25);frame(t+520);
  assert.equal(frames.at(-1)?.view.zoom,player.current().view.zoom);
  dispose();
});

test('播放期间暂停、拖动进度、隐藏再恢复都不补跑已过去的时间',()=>{
  const {player,frame,page,frames,dispose}=sandbox();
  const t=performance.now();
  player.toggle();frame(t+10);frame(t+60);
  player.pause();const saved=player.current();
  frame(t+9000);assert.equal(player.current(),saved);
  player.toggle();frame(t+9100);frame(t+9140);
  assert.ok(Math.abs(player.current().time-saved.time-.04)<1e-7);
  page.hidden=true;page.dispatchEvent(new Event('visibilitychange'));
  const parked=player.current();
  frame(t+32000);
  page.hidden=false;page.dispatchEvent(new Event('visibilitychange'));
  frame(t+34000);assert.equal(player.current(),parked);
  player.jump(1250);frame(t+34100);
  assert.equal(player.current().time,2.5);
  assert.equal(frames.at(-1)?.playing,false);
  dispose();
});

test('中键与 Option 左键只平移，普通左键旋转',()=>{
  const {player,emit,dispose}=sandbox(model);
  function drag(button:number,altKey:boolean){
    const event={pointerId:1,clientX:50,clientY:50,button,altKey};
    emit('pointerdown',event);
    emit('pointermove',{...event,clientX:70,clientY:80});
    emit('pointerup',{...event,clientX:70,clientY:80});
  }
  drag(1,false);
  const a=player.current().view;
  assert.ok(a.x>0 && a.y>0 && a.yaw===0);
  drag(0,true);
  const b=player.current().view;
  assert.ok(b.x>a.x && b.yaw===0);
  drag(0,false);
  const c=player.current().view;
  assert.ok(c.x===b.x && c.yaw!==0);
  dispose();
});
