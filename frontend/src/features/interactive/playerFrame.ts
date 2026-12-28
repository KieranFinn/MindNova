import type { Direction, FigureSpec, Frame, Palette, Readout } from './contract.ts';
import type { FigureState } from './state.ts';

export interface Playback {
  state: FigureState;
  info: Readout;
  playing: boolean;
  error?: string;
}
export interface Events {
  cacheScope?: object;
  display: (current: Playback, spec: FigureSpec) => void;
  reuse?: boolean;
  change: (state: FigureState) => void;
  presented?: (renderer: string, readyAt: number, paintAt: number) => void;
}

export function colors(el: HTMLElement): Palette {
  const css = getComputedStyle(el);
  const get = (name: string) => css.getPropertyValue('--' + name).trim();
  return {
    bg: get('side'), ink: get('ink'), muted: get('muted'), grid: get('line'),
    accent: get('accent'), secondary: get('figure-second'), warm: get('figure-warm'),
    danger: get('danger'), dark: css.colorScheme === 'dark',
  };
}

/** 只换帧焦点，不覆写参数、物理时刻或手动镜头。 */
export function sceneFrame(width:number, height:number, dpr:number, palette:Palette, playing:boolean,
    state:FigureState, step:Direction, graph:boolean, reuse:boolean, previousRoute?:number[]): Frame {
  const frame: Frame = { width,height,dpr,palette,playing,...state,direction:step,reuse,previousRoute };
  const comparison = step.tour.compare;
  if (comparison!==undefined && !graph) {
    const focus = step.chapter.comparisons?.[comparison];
    if (focus?.length) {
      frame.direction = {...step,tour:{...step.tour,manual:false},chapter:{...step.chapter,focus}};
      frame.view = {...frame.view,selected:-1};
    }
  }
  return frame;
}

/** 按可见像素分配缓冲区，避免大屏上创建超大 GPU 纹理。 */
export function measureCanvases(canvas:HTMLCanvasElement,gpu:HTMLCanvasElement,rotate:boolean,
    oldWidth:number,oldHeight:number,oldDpr:number) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return { width:0,height:0,dpr:oldDpr };
  const maxPixels = rotate ? 3_500_000 : 5_000_000;
  const dpr = Math.min(2,window.devicePixelRatio || 1,Math.sqrt(maxPixels / (width * height)));
  if (width === oldWidth && height === oldHeight && dpr===oldDpr) return;
  for (const el of rotate ? [canvas,gpu] : [canvas]) {
    const columns=Math.max(1,Math.round(width*dpr)), rows=Math.max(1,Math.round(height*dpr));
    if (el.width!==columns) el.width=columns;
    if (el.height!==rows) el.height=rows;
  }
  return { width,height,dpr };
}

/** 统一挂载与回收。颜色只在可见帧读取，暂停的画布也跟随主题过渡。 */
export function observeSurface(canvas:HTMLCanvasElement, gpu:HTMLCanvasElement, rotate:boolean,
    refresh:()=>void, request:()=>void, pause:()=>void, presented:Events['presented']) {
  const page=canvas.ownerDocument;
  let box={width:0,height:0,dpr:1}, changed=true, check=0;
  const resize=()=>{changed=true;request();};
  const size=new ResizeObserver(resize);
  size.observe(canvas);
  let dirty=true;
  const theme=new MutationObserver(()=>{ dirty=true; request(); });
  theme.observe(page.documentElement,{attributes:true,attributeFilter:['data-theme','data-shifting']});
  page.addEventListener('visibilitychange',refresh);
  window.addEventListener('pagehide',pause);
  window.addEventListener('resize',resize);
  let palette:Palette;
  return {
    resize,
    // 只在即将绘制的帧调整缓冲区，避免连续拖动分隔栏时提交一帧空白。
    measure(){
      if (changed) box=measureCanvases(canvas,gpu,rotate,box.width,box.height,box.dpr) ?? box;
      changed=false;
      return box;
    },
    submitted(info:Readout) {
      canvas.dataset.painted='true';
      const ready=performance.now(), renderer=info.renderer??'Canvas 2D';
      if (presented) check=requestAnimationFrame(()=>{
        check=requestAnimationFrame(()=>presented(renderer,ready,performance.now()));
      });
    },
    colors(){
      if (dirty) {
        palette=colors(canvas);
        dirty=page.documentElement.dataset.shifting==='blend';
        if (dirty) request();
      }
      return palette;
    },
    dispose(){
      size.disconnect();
      theme.disconnect();
      page.removeEventListener('visibilitychange',refresh);
      window.removeEventListener('pagehide',pause);
      window.removeEventListener('resize',resize);
      cancelAnimationFrame(check);
      delete canvas.dataset.painted;
    },
  };
}
