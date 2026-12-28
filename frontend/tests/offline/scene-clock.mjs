/** 在 frontend 执行 node tests/offline/scene-clock.mjs。只使用内存中的图与本机浏览器。 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const {outputFiles}=await build({
  bundle:true,write:false,target:'es2020',format:'iife',globalName:'clockTest',
  stdin:{resolveDir:process.cwd(),contents:`
    export { Player } from './src/features/interactive/player.ts';
    export { startingState } from './src/features/interactive/state.ts';
    export { bindTimeline } from './src/features/interactive/timeline.ts';
    export { bindLesson } from './src/features/interactive/lessonPanel.ts';
    export { createPlot } from './src/features/interactive/plots/index.ts';
  `},
});
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
try {
  const context=await browser.newContext({offline:true,reducedMotion:'no-preference'});
  const errors=[];
  await context.route('**/*',r=>{errors.push('unexpected request');return r.abort();});
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  await page.setContent('<canvas style="width:600px;height:300px"></canvas><canvas hidden></canvas><header></header><aside></aside><footer></footer>');
  await page.addScriptTag({content:outputFiles[0].text});
  const result=await page.evaluate(async()=>{
    const {Player,startingState,bindTimeline,bindLesson,createPlot}=window.clockTest;
    const [canvas,gpu]=document.querySelectorAll('canvas');
    const head=document.querySelector('header'),notes=document.querySelector('aside'),line=document.querySelector('footer');
    const spec={kind:'flow',nodes:['读取','分析','核对','归档'],edges:[[0,1],[1,2],[2,3]]};
    const other={...spec,lesson:spec.nodes.map((name,i)=>({focus:[i],text:'第二例 '+name,seconds:3}))};
    const wait=async(n=3)=>{while(n-->0)await new Promise(resolve=>requestAnimationFrame(resolve));};
    let player,plot,frames=0,latest;
    const timeline=bindTimeline(line,()=>player,()=>{});
    const slider=line.querySelector('input');
    const bind=source=>bindLesson(head,notes,source,()=>player);
    let lesson=bind(spec);
    player=new Player(spec,startingState(spec),canvas,gpu,(surface,source)=>{
      plot=createPlot(surface,source);
      return {...plot,draw(frame){frames++;return plot.draw(frame);}};
    },{
      change(){},
      display(value,source){
        if(value.error)throw Error(value.error);
        latest=value;
        timeline.update(source,value);
        lesson(value.state,false);
      },
    });
    player.position=timeline.position;
    await wait();
    player.rate(4);player.toggle();await wait(4);
    canvas.style.display='none';await wait(4);
    const parked=player.current(),count=frames;
    await wait(5);
    const collapsed={frames:frames-count,held:player.current()===parked};
    canvas.style.display='';await wait(4);
    const resumed=player.current().time>parked.time;
    player.jump(1750);await wait();
    player.show(false);
    player.restart();
    const restart=slider.valueAsNumber,old=latest;
    player.forward();
    const forward=slider.valueAsNumber;
    timeline.update(spec,old);
    const late=slider.valueAsNumber;
    player.show(true);player.jump(0);await wait();
    const first=plot.pick(300,111),before=frames;
    lesson=bind(other);
    player.useCase(other,startingState(other),false);
    const stale={hit:plot.pick(300,111),anchor:!!plot.zoomAnchor()};
    player.zoom(1.25);
    const drift=player.current().view.y;
    player.step(1);player.step(1);await wait(1);
    const changed={frames:frames-before,step:player.current().tour.index,slider:slider.valueAsNumber,notes:notes.textContent};
    const end=frames;
    player.dispose();await wait();
    return {collapsed,resumed,restart,forward,late,first,stale,drift,changed,afterDispose:frames-end};
  });
  assert.deepEqual(errors,[]);
  assert.deepEqual(result.collapsed,{frames:0,held:true});
  assert.equal(result.resumed,true);
  assert.deepEqual([result.restart,result.forward,result.late],[0,400,400]);
  assert.equal(result.first,0);
  assert.deepEqual(result.stale,{hit:-1,anchor:false});
  assert.equal(result.drift,0);
  assert.deepEqual(result.changed,{frames:1,step:2,slider:2000,notes:'第二例 核对'});
  assert.equal(result.afterDispose,0);
  console.log('通过画布折叠、离屏进度、迟到快照、切换讲解、连续单步与释放核对');
} finally { await browser.close(); }
