import type { Body, Palette, SceneColor } from '../contract.ts';
import type { Vec } from './math.ts';
import { clamp,lerp,one } from './space.ts';

type Role = Exclude<SceneColor, 'auto' | `#${string}`>;
const cycle: Role[] = ['accent','secondary','warm','muted','ink'];
const markerOrder: Role[] = ['warm','secondary','accent','ink'];
const literal=(tone:SceneColor):tone is `#${string}`=>tone.startsWith('#');

/** 标签上的取色点与物体使用同一个角色。明确指定的物体色不跟随主题翻转。 */
export function bodyTone(body:Body,index:number,palette:Palette):string {
  const tone=body.color==='auto' ? cycle[index%cycle.length] : body.color;
  return literal(tone) ? tone : palette[tone];
}

// 浏览器对普通 CSS 变量返回色值原文，对注册过的颜色变量通常返回 rgb 分量。
function components(css:string):Vec {
  if (css.startsWith('#')) {
    const hex=css.slice(1);
    const value=parseInt(hex.length===3 ? [...hex].map(c=>c+c).join('') : hex,16);
    return [((value>>16)&255)/255,((value>>8)&255)/255,(value&255)/255];
  }
  const tokens=css.replace(/^color\([\w-]+\s+/,'').match(/-?(?:\d*\.)?\d+(?:e[-+]?\d+)?%?/gi);
  if (!tokens || tokens.length<3) return [.5,.5,.5];
  const max=css.startsWith('color(') ? 1 : 255;
  const component=(s:string)=>clamp(parseFloat(s)/(s.endsWith('%') ? 100 : max),0,1);
  return [component(tokens[0]),component(tokens[1]),component(tokens[2])];
}

function lighting(p:Palette) {
  const ink=components(p.ink),bg=components(p.bg);
  const light=p.dark?ink:bg, shade=p.dark?bg:ink;
  const accent=components(p.accent),secondary=components(p.secondary);
  return {
    light,shade,ink,
    // 环境光沿用界面色温，镜面高光保持接近白光，以免冲淡模型的物理配色。
    key:lerp(one,accent,.28), bounce:lerp(one,secondary,.47),
    focus:lerp(accent,light,.26), muted:components(p.muted),
    markers:markerOrder.map(role=>components(p[role])),
  };
}

type Light = ReturnType<typeof lighting>;
const studios=new WeakMap<Palette,Light>();

/** 同一播放器仅在主题切换时收到新调色板，不在逐帧绘制中读 DOM 或解析颜色。 */
export function studio(palette:Palette) {
  let result=studios.get(palette);
  if (!result) { result=lighting(palette); studios.set(palette,result); }
  return result;
}

function marker(color:Vec,light:Light) {
  // 路径上的光点取与载体亮度、色相都相隔较远的主题色。
  let best=light.markers[0],score=-1;
  for (const option of light.markers) {
    const r=option[0]-color[0],g=option[1]-color[1],b=option[2]-color[2];
    const distance=r*r+g*g+b*b+Math.abs(.21*r+.72*g+.07*b);
    if (distance>score) { score=distance; best=option; }
  }
  return best;
}

export function coating(body:Body,index:number,palette:Palette) {
  const color=components(bodyTone(body,index,palette));
  if (body.flow===undefined) return { color,highlight:color };
  const flow=body.flowColor;
  const highlight=!flow || flow==='auto'
    ? marker(color,studio(palette))
    : components(literal(flow)?flow:palette[flow]);
  return { color,highlight };
}
