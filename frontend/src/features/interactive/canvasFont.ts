// 仅在颜色或字体变化时读取一次计算样式，不在每个标签的绘制热路径上量布局。
const fonts=new WeakMap<HTMLElement,{family:string; scale:number}>();
export function rememberFont(el:HTMLElement, family:string, scale:number) {
  fonts.set(el,{family,scale:scale>0 && Number.isFinite(scale) ? scale : 1});
}
export function canvasFamily(ctx:CanvasRenderingContext2D) {
  return fonts.get(ctx.canvas)?.family || '-apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif';
}
export function canvasScale(ctx:CanvasRenderingContext2D) {
  return fonts.get(ctx.canvas)?.scale ?? 1;
}
