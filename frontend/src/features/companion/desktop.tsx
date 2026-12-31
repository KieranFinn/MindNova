import { createRoot } from 'react-dom/client';
import { Visual } from './Visual';
import type { CompanionState } from './window';
import { describe, mirror, useCompanion, type Cue } from './signals';
import '../../styles/tokens.css';
import './desktop.css';

// 这个入口在独立来源中运行，只接收原生外壳核对过的外观参数。
const page=window.document;
const root=createRoot(page.getElementById('root')!);
const received=new Map<string,number>();
window.addEventListener('mindnova:companion',event=>{
  const {theme,lights,finish,cue}=(event as CustomEvent<CompanionState>).detail;
  const now=performance.now();
  // 同一盏灯只在第一次收到时起算，换材质或主题不重来。
  const lamps=lights.map(lamp=>{
    const key=lamp.stage+lamp.id, at=received.get(key) ?? now;
    received.set(key,at);
    return {...lamp,at};
  });
  if (received.size>32) received.delete(received.keys().next().value!);
  const {cue:last}=useCompanion.getState();
  // 换主题或灯时会重发同一件事，沿用第一次收到的那份。
  const latest=cue && cue.id!==last?.id ? {...cue,at:now} as Cue : cue ? last : undefined;
  useCompanion.setState({awake:true,at:'desk',finish,lit:mirror(lamps),cue:latest});
  root.render(<main className="companion-desktop" data-theme={theme} data-finish={finish}>
    <Visual place="desk" />
    <span title={describe(lights)}>{lights.length?describe(lights):'MindNova'}</span>
  </main>);
});
