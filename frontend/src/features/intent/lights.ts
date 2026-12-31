import { useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import { preferences } from '../../shared/preferences';

// 只保存外观，不进入预测的调度键、模型配置或会话缓存。
export const stages = {
  left:'左侧 · 灵感胶囊', right:'右侧 · 图谱方向',
  idle:'待机', working:'识别中', ready:'已有建议', failed:'预测异常',
  answering:'回答生成中', first:'首次偏移', second:'同向偏移',
};
export type Stage = keyof typeof stages;
export type Edge = 'left' | 'right';
export type Motion = 'steady' | 'breath' | 'pulse';
export type Light = { enabled:boolean; color:string; strength:number; ms:number; length:number; motion:Motion };
export const palette = { theme:'跟随主题', gold:'暖金', violet:'紫色', mint:'薄荷', sky:'天蓝', warn:'提醒色' };
const colors = {
  theme:'var(--accent)', gold:'var(--lamp-gold)', violet:'var(--drift)',
  mint:'var(--lamp-mint)', sky:'var(--lamp-sky)', warn:'var(--warn)',
};
export const edge = (s: Stage): s is Edge => s === 'left' || s === 'right';
export const drift = (s: Stage) => s === 'first' || s === 'second';
export const driftStage = (pulse:1|2) => pulse === 1 ? 'first' : 'second';
const defaults = (color:string, motion:Motion, ms:number, enabled=true):Light =>
  ({ color, motion, ms, enabled, length:60, strength:100 });
export const initial: Record<Stage,Light> = {
  left:defaults('gold','pulse',1000), right:defaults('gold','pulse',1000),
  idle:defaults('theme','steady',2400), working:defaults('theme','breath',1600),
  ready:defaults('theme','pulse',600), failed:defaults('warn','steady',1600),
  answering:defaults('theme','breath',2000,false),
  first:defaults('violet','pulse',3200), second:defaults('violet','pulse',3200),
};
const key = 'mindnova.intent.lights.v1';
const listeners = new Set<()=>void>();
function subscribe(listener:()=>void) {
  listeners.add(listener);
  window.addEventListener('storage',listener);
  return () => { listeners.delete(listener); window.removeEventListener('storage',listener); };
}
const snapshot = () => preferences.getItem(key);
function parse(raw:string|null) {
  const result = {...initial};
  try {
    const record = JSON.parse(raw ?? '{}');
    for (const stage of Object.keys(initial) as Stage[]) {
      const saved = record?.[stage];
      if (!saved || typeof saved !== 'object') continue;
      const base = initial[stage];
      const number = (field:'strength'|'length'|'ms',min:number,max:number) =>
        Number.isFinite(saved[field]) ? Math.max(min,Math.min(max,Math.round(saved[field]))) : base[field];
      result[stage] = {
        enabled:typeof saved.enabled === 'boolean' ? saved.enabled : base.enabled,
        color:typeof saved.color === 'string' && (Object.prototype.hasOwnProperty.call(colors,saved.color) || /^#[\da-f]{6}$/i.test(saved.color))
          ? saved.color : base.color,
        motion:['steady','pulse','breath'].includes(saved.motion) ? saved.motion : base.motion,
        strength:number('strength',10,100), length:number('length',20,95), ms:number('ms',400,5000),
      };
    }
  } catch { /* 旧版或损坏的外观配置不影响发送。 */ }
  return result;
}
export function useLights() {
  const raw = useSyncExternalStore(subscribe,snapshot);
  return useMemo(()=>parse(raw),[raw]);
}
export function setLight(stage:Stage, change?:Partial<Light>) {
  const current = parse(snapshot());
  current[stage] = change ? {...current[stage],...change} : initial[stage];
  preferences.setItem(key,JSON.stringify(current));
  listeners.forEach(notify=>notify());
}
export function lightStyle(light:Omit<Light,'enabled'>):CSSProperties {
  const hue = colors[light.color as keyof typeof colors] ?? light.color;
  return {
    '--lamp':hue, '--lamp-strength':light.strength/100, '--lamp-time':light.ms+'ms',
    '--lamp-length':light.length+'%',
    '--lamp-haze':light.color==='gold' ? 'var(--lamp-gold-haze)' : hue,
    '--lamp-core':light.color==='gold' ? 'var(--lamp-gold-core)' : 'color-mix(in srgb, var(--lamp) 35%, var(--ink))',
  } as CSSProperties;
}
