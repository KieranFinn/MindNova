import { useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { coachPractice, type Advance } from '../../shared/api/practice';
import { automationMode, modeNames, useAutomation } from '../../shared/automation';
import { useEvent } from '../../shared/useEvent';
import { AnalysisSettings } from '../analysis/AnalysisAccess';
import { permits, useTaskPermission } from '../../shared/taskPermission';
import { localResources } from '../intent/preferences';
import { onPracticeLeave } from './sync';
import type { Practice } from './model';
import { AnswerClock, needsBreak, planAhead } from './pace';
import { localModel, recipient, useLocalCoach, usePause } from './preferences';

export interface PracticeSupply {
  modelVersion?:number;
  supplement:string;
  adding:boolean;
  refill?:(row:Practice,plan?:Advance)=>Promise<boolean|undefined>;
  cancelExtra:()=>void;
}

interface Props extends PracticeSupply {
  activeId:string;
  nodeId:string;
  regionId:string;
  latest:boolean;
  card:RefObject<HTMLElement>;
  row?:Practice;
}

function visible(element:HTMLElement|null) {
  if (!element?.isConnected || element.ownerDocument.hidden) return false;
  const rect = element.getBoundingClientRect();
  return rect.height>0 && rect.width>0 && rect.bottom>0 && rect.top<window.innerHeight &&
    rect.right>0 && rect.left<window.innerWidth;
}

function opportunity(result:Promise<unknown>,ms:number) {
  let timer:ReturnType<typeof setTimeout>;
  return Promise.race([result,new Promise<void>(resolve=>{timer=setTimeout(resolve,ms);})])
    .finally(()=>clearTimeout(timer));
}

/** 只有提交成功的选择可以驱动连续练习。挂载、恢复、提示、切换和计时器都不主动补题。 */
export function useSupply(props:Props) {
  const { activeId,nodeId,regionId,latest,card,row,modelVersion,supplement,adding,refill,cancelExtra }=props;
  const settings = useContext(AnalysisSettings);
  const mode = useAutomation();
  const exploring = mode === 'explore';
  const address = recipient(settings);
  const {stopped:paused, setPaused} = usePause(activeId);
  const localCoach = useLocalCoach();
  const coach = useTaskPermission(settings,'coach');
  const local = exploring && !coach.model && localCoach.enabled ? localModel(settings) : undefined;
  const enabled = exploring && (!!local || coach.allowed);
  const clock = useRef(new AnswerClock());
  const job = useRef<AbortController>();
  const active = exploring && !!address && !paused;
  const prior = useRef(active);
  const [failed,fail] = useState('');
  const idle = useRef<ReturnType<typeof setTimeout>>();
  const [fallback,fellBack] = useState(false);
  const [preparing,prepare] = useState(false);
  const [thinking,think] = useState(false);
  const off = useEvent(()=>{
    clearTimeout(idle.current);
    job.current?.abort();
    job.current=undefined;
    prepare(false);
    think(false);
  });
  const leave = useEvent(()=>{
    clock.current.pause();
    off();
    cancelExtra();
  });
  const send = useEvent(async (current:Practice,controller:AbortController,destination:string,plan:Advance)=>{
    if (controller.signal.aborted) return;
    prepare(false);
    if (!latest || activeId!==current.id || failed===current.id || !active ||
        address!==destination || !visible(card.current) || !refill) return;
    const ok = await refill(current,plan);
    if (ok===false && card.current?.dataset.practice===current.id && visible(card.current)) fail(current.id);
  });
  const afterPick = useEvent((current:Practice)=>{
    job.current?.abort();
    prepare(false);
    think(false);
    if (!exploring || automationMode()!=='explore' || current.id!==activeId || !latest || current.legacy || current.rounds.length!==1 ||
        !current.cursor || !visible(card.current)) return;
    const controller = new AbortController();
    job.current=controller;
    const speed = clock.current.pick(activeId,performance.now());
    const plan = planAhead(modelVersion ?? -1,speed);
    const remaining = current.orders[0].length-current.cursor;
    const auto = !!refill && active && settings?.version===modelVersion &&
      failed!==current.id && !needsBreak(current) && remaining<=plan.lead;
    clearTimeout(idle.current);
    if (auto || adding) idle.current=setTimeout(leave,180_000);
    let analysis:Promise<unknown>|undefined;
    const api = current.cursor % 3 === 0 && settings?.version === modelVersion && permits(settings,'coach');
    const receiver = api ? modelVersion : local;
    if (receiver !== undefined && settings && (auto || remaining>0)) {
      think(true);
      analysis=coachPractice(current,regionId,receiver,localResources(settings),controller.signal)
        .then(()=>{ if (!controller.signal.aborted) fellBack(false); })
        .catch(()=>{ if (!controller.signal.aborted) fellBack(true); })
        .finally(()=>{ if (!controller.signal.aborted) think(false); });
    }
    if (!auto) return;
    const submit=()=>send(current,controller,address,{...plan,scope:'continuous',coached:enabled});
    // 有余量才给调序分析留一点时间。首载过慢时仍按已核实的考点出题，不阻塞下一题。
    if (analysis && remaining>1 && remaining>=plan.lead-1) {
      prepare(true);
      void opportunity(analysis,Math.min(1600,(speed || 8)*350)).then(submit);
    } else void submit();
  });
  useLayoutEffect(()=>{
    fail('');
    fellBack(false);
    off();
    if (prior.current && !active) cancelExtra();
    prior.current=active;
    return ()=>{ clearTimeout(idle.current); job.current?.abort(); };
  },[activeId,local,enabled,modelVersion,active,off,cancelExtra]);
  const watching=enabled || active || adding;
  useEffect(()=>{
    const element = card.current;
    if (!element || !latest || !watching) return;
    const page = element.ownerDocument;
    const resume = ()=>{ if (visible(element)) clock.current.start(activeId,performance.now()); };
    const hide = ()=>{ if (page.hidden) leave(); else resume(); };
    const leaveChat = onPracticeLeave(nodeId,leave);
    page.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',leave);
    const observer = window.IntersectionObserver ? new IntersectionObserver(events=>{
      if (events.some(e=>e.isIntersecting)) resume();
      else leave();
    }) : undefined;
    observer?.observe(element);
    resume();
    return ()=>{
      observer?.disconnect();
      page.removeEventListener('visibilitychange',hide);
      window.removeEventListener('pagehide',leave);
      leaveChat();
    };
  },[latest,watching,nodeId,activeId,card,leave]);
  const allowed = latest && row && !row.legacy && row.rounds.length===1 && address;
  const stopped = paused || failed===activeId;
  const stop = useEvent(()=>{
    off();
    setPaused(true);
    cancelExtra();
  });
  const control = !allowed ? null : !exploring ? (
    <span className="practice-muted">{modeNames[mode]} · 已暂停模型分析和自动补题</span>
  ) : <>
    <button type="button" className="text-button practice-auto" aria-pressed={!stopped}
      onClick={()=>{ if (stopped) { fail(''); setPaused(false); } else stop(); }}
      title={stopped ? '从下一次作答开始按需补题' : supplement}>
      {stopped ? '恢复连续练习' : '连续练习 · 暂停'}
    </button>
    {!stopped && needsBreak(row) &&
      <span className="practice-muted">先看一下解析，暂不加题。</span>}
    {enabled && (fallback || thinking) && <span className="practice-muted">
      {local ? '本机' : '指定 API '}{thinking ? '正在分析…' : '分析暂不可用，沿用规则调序'}</span>}
  </>;
  return {afterPick,control,off,preparing};
}
