import { useEffect } from 'react';
import { tellShell } from '../../shared/shell';
import { watchTheme, type ThemeId } from '../../shared/theme';
import { float, useCompanion, useLiveLamps, type Cue, type Lamp } from './signals';

/** paused 是原生外壳按固定字段核对的一项。静止由「变回标志」代替，这里始终为 false。 */
export type CompanionState = {
  finish:number; paused:false; theme:ThemeId; lights:Omit<Lamp,'at'>[];
  /** 最近一次动作或心情的名称、强弱和编号，不含原话。 */
  cue:Pick<Cue,'id'|'name'|'level'> | null;
};
export const canFloat = window.location.protocol==='dmq:' && window===window.top;

/** 只有点击悬浮时才创建独立桌宠。除了材料、灯效和心情的种类，不传任何用户数据。 */
export function CompanionWindow() {
  const {pinned,finish,cue}=useCompanion();
  const lights=useLiveLamps();
  useEffect(()=>{
    if (!pinned) return;
    const close=()=>float(false);
    window.addEventListener('mindnova:companion-closed',close);
    return ()=>{
      window.removeEventListener('mindnova:companion-closed',close);
      tellShell({kind:'companion',state:null});
    };
  },[pinned]);
  useEffect(()=>{
    if (!pinned) return;
    // 两个窗口的时钟不同，对齐用的时刻不外传。
    const lamps=lights.map(({at:_,...lamp})=>lamp);
    const beat=cue ? {id:cue.id,name:cue.name,level:cue.level} : null;
    return watchTheme(theme=>tellShell({kind:'companion',state:{theme,lights:lamps,finish,paused:false,cue:beat}}));
  },[pinned,lights,finish,cue]);
  return null;
}
