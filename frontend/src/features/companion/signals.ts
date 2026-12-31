import { createContext, useContext, useLayoutEffect, useMemo } from 'react';
import { create } from 'zustand';
import { preferences } from '../../shared/preferences';
import { drift, edge, stages, type Light, type Stage } from '../intent/lights';
import type { Felt, Feeling } from './feelings';
import { HOME, start, type Act, type Place, type Route } from './route';

export type Lamp = Omit<Light,'enabled'> & { stage:Stage; id:number; /** 亮起的时刻，呼吸从这里对齐。 */ at?:number };
export const finishes = ['香槟金','薄荷青','雾蓝','无色玻璃'];
const key = 'mindnova.companion.v1';
function load() {
  try {
    const value = JSON.parse(preferences.getItem(key) ?? '{}');
    return {
      finish:Number.isInteger(value?.finish) && finishes[value.finish] ? value.finish as number : 0,
      awake:value?.awake === true,
    };
  } catch { return { finish:0, awake:false }; }
}

type Preferences = ReturnType<typeof load>;
type Slot = 'base' | 'drift' | 'left' | 'right';
/** 要它做的一件事：指定的动作，或对用户心情的回应。编号用来只做一次。 */
export type Cue = { id:number; at:number } & ({ name:Act; level:0 } | { name:Feeling; level:Felt['level'] });
let beat = 0;
export const act = (name:Act):Cue => ({ id:++beat, at:performance.now(), name, level:0 });
export const felt = ({feeling,level}:Felt):Cue => ({ id:++beat, at:performance.now(), name:feeling, level });
type Companion = Preferences & Route & {
  /** 身子此刻所在。淡出期间仍是旧位置。 */
  at:Place; leaving:boolean;
  pinned:boolean;
  cue?:Cue;
  lit:Partial<Record<Slot,Lamp>>;
};
const asleep = { ...start, at:HOME, leaving:false, pinned:false, cue:undefined };
export const useCompanion = create<Companion>(()=>({...load(), ...asleep, lit:{}}));
export function configure(change:Partial<Preferences>) {
  const reset = change.awake === undefined ? {} : asleep;
  useCompanion.setState({...reset,...change,...(change.awake ? {cue:act('hatch')} : {})});
  const {finish,awake} = useCompanion.getState();
  preferences.setItem(key,JSON.stringify({finish,awake}));
}

/** 去桌面上待着时，应用里只留标志。 */
export const float = (pinned:boolean) =>
  useCompanion.setState({...asleep, pinned, at:pinned ? 'desk' : HOME});

// 只镜像已呈现的灯。预览、停放的旧会话、任务调度和输入框内容均不参与。
export const LiveComposer = createContext(false);
let serial = 0;
export function useLamp(slot:Slot, stage?:Stage, light?:Light, batch?:string) {
  const active = useContext(LiveComposer) || slot === 'left' || slot === 'right';
  const {enabled,color,motion,strength,ms,length} = light ?? {};
  useLayoutEffect(()=>{
    if (!active || !stage || !enabled || !color || !motion || !strength || !ms || !length) return;
    const lamp: Lamp = {id:++serial,stage,color,motion,strength,ms,length,at:performance.now()};
    useCompanion.setState(({lit})=>({lit:{...lit,[slot]:lamp}}));
    return () => useCompanion.setState(state => state.lit[slot] === lamp
      ? {lit:{...state.lit,[slot]:undefined}} : state);
  },[active,slot,stage,enabled,color,motion,strength,ms,length,batch]);
}
const slotOf = (stage:Stage):Slot => edge(stage) ? stage : drift(stage) ? 'drift' : 'base';
/** 悬浮窗没有灯，直接沿用主窗口传来的这一批。 */
export const mirror = (lamps:Lamp[]) =>
  Object.fromEntries(lamps.map(lamp=>[slotOf(lamp.stage),lamp])) as Partial<Record<Slot,Lamp>>;

export function useLiveLamps() {
  const lit = useCompanion(s=>s.lit);
  return useMemo(()=>[lit.drift,lit.left,lit.right,lit.base].filter((l):l is Lamp=>!!l),[lit]);
}

export function describe(lights:Lamp[]) {
  return lights.map(l=>stages[l.stage]).join(' · ') || '无光效';
}
