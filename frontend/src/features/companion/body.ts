import type { Cue } from './signals';
import type { Mind, Player } from './player';

// 全应用只有一张画布。界面各处轮流接住它，没人接时留一会儿再释放。
type Body = { canvas:HTMLCanvasElement; player?:Player; todo:((player:Player)=>void)[] };
let body:Body | undefined;
let retire:ReturnType<typeof setTimeout> | undefined;
const KEEP = 20_000;
/** 没有绘制能力时保留原来的发送箭头。 */
export const canPaint = () => body?.canvas.dataset.renderer === 'webgl';

function withPlayer(use:(player:Player)=>void) {
  if (body?.player) use(body.player);
  else body?.todo.push(use);
}

export function lend(host:HTMLElement, touchable:boolean, fresh:boolean) {
  clearTimeout(retire);
  if (!body) {
    const mine:Body = { canvas:host.ownerDocument.createElement('canvas'), todo:[] };
    body = mine;
    // 没唤醒的人不下载也不执行任何绘制代码。
    void import('./player').then(({ createPlayer })=>{
      if (body !== mine) return;
      mine.player = createPlayer(mine.canvas);
      for (const use of mine.todo.splice(0)) use(mine.player);
    }).catch(()=>{ mine.canvas.dataset.renderer = 'none'; });
  }
  const { canvas } = body!;
  canvas.removeAttribute('popover');
  host.prepend(canvas);
  withPlayer(player=>player.settle(touchable,fresh));
  return () => {
    if (canvas.parentElement !== host) return;
    canvas.remove();
    clearTimeout(retire);
    retire = setTimeout(()=>{
      const old = body;
      body = undefined;
      old?.player?.dispose();
    },KEEP);
  };
}
/** 醒来之前，标志有几分立体。 */
export const grow = (depth:number) => withPlayer(player=>player.grow(depth));
export const think = (mind:Mind) => withPlayer(player=>player.think(mind));
export const perform = ({name,level}:Cue) => withPlayer(player=>{
  if (level) player.feel(name,level); else player.act(name);
});
