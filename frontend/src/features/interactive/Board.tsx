import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { calm } from '../../shared/motion';
import { useEvent } from '../../shared/useEvent';
import { Timeline, Parameters } from './Controls';
import { canvasHelp, canvasKeys } from './gesture';
import type { FigureSpec } from './contract';
import type { FigureSession } from './library';
import LogicWorker from './run.worker.ts?worker&inline';
import { Player, type Playback } from './player';
import { loadScene } from './renderers';
import { definition, type FigureState } from './state';
import { useVisible } from './visibility';
import { Viewport } from './Viewport';
import { FigureContext } from './conversation';
import { bindHeight } from './stageSize';
import { bindPredictions } from './prediction';
import { predictionStore } from '../../shared/api/figures';
import { bindLesson } from './lessonPanel';
import { DockToggle, type Placement } from './Dock';

interface BoardProps {
  spec: FigureSpec;
  framework?: FigureSpec;
  reuse?: boolean;
  example?: { serial: number; play: boolean };
  placement?: Placement;
  state: FigureState;
  session?: FigureSession;
  validAt?: number;
  prepaint?: boolean;
  frozen?: boolean;
  onChange?: (s: FigureState) => void;
  badge?: ReactNode;
  notice?: ReactNode;
  actions?: ReactNode;
}

// 结构修订可能改变节点下标、控制量和镜头。只在图形描述真正换代时换播放器。
const renderKeys = new WeakMap<FigureSpec,number>();
let serial=0;
function renderKey(spec:FigureSpec) {
  if (!renderKeys.has(spec)) renderKeys.set(spec,++serial);
  return renderKeys.get(spec);
}

export function Board(props: BoardProps) {
  const label = props.spec.title ?? definition(props.spec).title;
  return <Viewport label={label}>
    {(full, expand) => <Experiment key={renderKey(props.framework ?? props.spec)} {...props} full={full} expand={expand} />}
  </Viewport>;
}

type Timing = {
  renderer: string; mount: number; loaded: number; submitted: number;
  ready: number; first: number;
};
function Experiment({ spec, framework, reuse, example, state, validAt, session, frozen, onChange, badge, notice, actions, full, expand, prepaint, placement }:
  BoardProps & { full: boolean; expand: () => void }) {
  const structure = framework ?? spec;
  const canvas = useRef<HTMLCanvasElement>(null);
  const gpu = useRef<HTMLCanvasElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const grip = useRef<HTMLDivElement>(null);
  const pane=full?'full':placement?.pinned?'right':'inline';
  useLayoutEffect(()=>{
    if(grip.current&&target.current)return bindHeight(grip.current,target.current,pane);
  },[pane]);
  const body = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const probe=useRef<ReturnType<typeof bindPredictions>>();
  const question=useRef<HTMLDivElement>(null);
  const observation=useRef<HTMLDivElement>(null);
  const notes = useRef<HTMLDivElement>(null);
  const panel = useRef<ReturnType<typeof bindLesson>>();
  const presentedOnce = useRef(false);
  // 回放只创建隔离播放器，既没有写入会话也不会调动对话中的播放器。
  const book = useContext(FigureContext)?.book;
  const localScope = useRef({});
  const { visible, alive } = useVisible(target, body, spec.kind, validAt !== undefined);
  const [player, setPlayer] = useState<Player>();
  const firstPlay = useRef(validAt !== undefined && (spec.kind === 'scene'||!!spec.logic) && !frozen
    && state.time === 0 && session?.get().record.revision === 1);
  const [attempt, retry] = useState(0);
  const [sampled, setSample] = useState<{ spec:FigureSpec; value:Playback }>();
  const played = useRef(0);
  // React 先渲染再换播放器脚本，不允许用上一个案例的下标读取本轮章节。
  const value:Playback = sampled?.spec===spec ? sampled.value : { state, playing:false, info:{ text:'' } };
  const [timing, setTiming] = useState<Timing>();
  const onControls = useRef<(p: Player) => void>();
  const def = definition(spec);
  // 长对话仅给即将进入窗口的几幅图抢先画静态帧，动画仍以实际视区为准。
  const enabled = alive || full || !!prepaint || !!placement?.pinned || !!placement?.moving;
  const shown = full || (placement?.pinned ? placement.visible : visible);
  const current = useEvent(() => ({ state,spec,reuse }));
  const getPlayer = useEvent(() => player);
  const change = useEvent((next: FigureState) => {
    if (!frozen) onChange?.(next);
  });
  const active = useEvent(() => shown);
  const readOnly = !!frozen;
  const unlocked = useEvent(() => !readOnly);

  useLayoutEffect(() => {
    const front = canvas.current;
    const back = gpu.current;
    if (!enabled || !front || !back) return;
    // 重新滚入视区时从重新挂载计时，不能把用户离开这张图的时间算作首帧耗时。
    const attached = performance.now();
    const start = !presentedOnce.current && validAt != null ? validAt : attached;
    let cancelled = false;
    let mounted: Player | undefined;
    let unwatch: (() => void) | undefined;
    setTiming(undefined);
    loadScene(structure.kind).then(create => {
      if (cancelled) return;
      const loaded = performance.now();
      let controls = 0;
      let sample: Timing | undefined;
      const finish = () => {
        if (!cancelled && sample && controls) {
          // Canvas 有内容和参数区实际启用取较晚者，合成上界单独记录。
          setTiming({ ...sample, ready: Math.max(sample.submitted, controls - start) });
        }
      };
      onControls.current = owner => {
        if (mounted !== owner || controls) return;
        controls = performance.now();
        finish();
      };
      const latest = current();
      const p = new Player(latest.spec, latest.state, front, back, create, {
        worker:()=>new LogicWorker(),
        reuse:latest.reuse,
        cacheScope: book?.cacheScope ?? localScope.current,
        display: (next,source) => {
          if (cancelled) return;
          if (session && next.playing && mounted) book?.pause(session, mounted.pause);
          setSample({spec:source,value:next});
        },
        change,
        presented(renderer, submitted, paint) {
          if (cancelled) return;
          presentedOnce.current = true;
          sample = { renderer, mount: attached - start, loaded: loaded - start, submitted: submitted - start,
            ready: 0, first: paint - start };
          finish();
        },
      }, unlocked(), active());
      mounted = p;
      p.show(active());
      if (session && book) unwatch = book.watch(session, p.pause);
      setPlayer(p);
    }).catch(() => {
      const latest = current();
      if (!cancelled) setSample({spec:latest.spec,value:{ state: latest.state, info: { text: '' }, playing: false, error: '加载图示失败，请重试。' }});
    });
    return () => {
      cancelled = true;
      onControls.current = undefined;
      unwatch?.();
      mounted?.dispose();
      setPlayer(undefined);
    };
  }, [structure, enabled, session, book, current, change, active, attempt, unlocked, validAt]);

  // 播放途中讲解补到了，从头接着放，不停在半空。
  const shownSpec = useRef(spec);
  useLayoutEffect(() => {
    const resume = !!player && shownSpec.current !== spec && !example && !!sampled?.value.playing;
    shownSpec.current = spec;
    player?.useCase(spec,state,!!reuse);
    if (resume && !calm()) player.toggle();
  }, [player,state,spec,reuse]);
  useLayoutEffect(() => {
    if (player) {
      player.interactive(!readOnly);
      onControls.current?.(player);
    }
  }, [player, readOnly]);
  useEffect(() => {
    player?.show(shown);
    if (example) firstPlay.current = false;
    if (!player || !shown || readOnly || spec.logic?.probes?.length) return;
    const auto = example ? example.play && played.current!==example.serial : firstPlay.current && player.current().time===0;
    if (example) played.current=example.serial;
    firstPlay.current = false;
    if (auto && body.current && !body.current.ownerDocument.hidden && !calm()) player.toggle();
  }, [player,shown,readOnly,example,spec]);

  const title = spec.title || def.title;
  const disabled = readOnly || !player || !!value.error;
  useLayoutEffect(()=>{
    if (!head.current || !notes.current) return;
    panel.current = bindLesson(head.current,notes.current,spec,getPlayer);
    return ()=>{ panel.current=undefined; };
  },[spec,getPlayer]);
  useLayoutEffect(()=>{
    panel.current?.(value.state,disabled);
  },[spec,player,value.state,disabled]);
  const quiz=!!spec.logic?.probes?.length && !frozen && !reuse;
  const version=session?.get().record.version;
  useLayoutEffect(()=>{
    if(!quiz||!player||!question.current||!observation.current||!target.current)return;
    probe.current=bindPredictions(question.current,target.current,observation.current,spec,player,
      session?predictionStore(session.get().record):undefined);
    return ()=>{probe.current?.dispose();probe.current=undefined;};
  },[quiz,player,session,spec,version]);
  useLayoutEffect(()=>probe.current?.update(value),[value]);
  const details=useId();
  const {description,instructions}=useMemo(()=>canvasHelp(spec),[spec]);
  const tour = value.state.tour;
  const depth = spec.nodes && spec.nodes.length >= 9 ? spec.nodes.length > 16 ? 'long' : 'medium' : undefined;
  return <div ref={body} className={'figure-body' + (full ? ' expanded' : '')}
    data-reuse={!!reuse && !!spec.nodes || undefined} data-kind={spec.kind} data-walk={!!spec.walk} data-mode={tour.mode} data-depth={depth} data-layer={def.layer} data-ready={!!timing && enabled}
    data-renderer={value.info.renderer ?? timing?.renderer} data-first-renderer={timing?.renderer}
    data-ready-ms={timing?.ready.toFixed(2)} data-first-ms={timing?.first.toFixed(2)}
    data-mount-ms={timing?.mount.toFixed(2)} data-loaded-ms={timing?.loaded.toFixed(2)} data-submitted-ms={timing?.submitted.toFixed(2)}
    data-playing={value.playing} data-in-view={shown}>
    <div className="figure-heading"><strong>{title}</strong>
      <span className="figure-heading-tools">{badge}{placement && !full && <DockToggle placement={placement} />}</span>
    </div>
    {notice}
    {(!spec.walk || tour.mode==='all') && spec.goal && spec.goal !== title && <div className="figure-goal">{spec.goal}</div>}
    <div ref={head} className="lesson-head" />
    {quiz && <div className="probe-question" ref={question} />}
    <div className="figure-stage" ref={target}>
      {enabled && <>
        <canvas ref={gpu} width={1} height={1} aria-hidden="true" hidden={!def.rotate} />
        <canvas ref={canvas} width={1} height={1} role="img" tabIndex={readOnly ? -1 : 0} aria-label={title}
          aria-describedby={details} aria-keyshortcuts={readOnly ? undefined : canvasKeys}
          title={readOnly ? title : instructions} />
        <span id={details} hidden>{description}。{readOnly ? def.caption : instructions}</span>
      </>}
      {value.error && <span role="alert">{value.error}
        <button type="button" className="text-button" onClick={() => retry(v => v + 1)}>重试</button>
      </span>}
    </div>
    <div className="stage-grip" ref={grip} />
    {quiz && <div className="probe-result" ref={observation} aria-live="polite" />}
    {!spec.walk && <div ref={notes} className="lesson-notes" />}
    <Timeline spec={spec} value={value} player={player} expand={expand} full={full} disabled={disabled} />
    {spec.walk && <div ref={notes} className="lesson-notes" />}
    {(!spec.nodes || tour.mode === 'all') && (value.info.text || value.info.detail) && <div className="figure-reading"
      aria-atomic="true" aria-live={value.playing ? 'off' : 'polite'}>
      <span>{value.info.text}</span>{value.info.detail && <span>{value.info.detail}</span>}
    </div>}
    <Parameters spec={spec} player={player} params={value.state.params} view={value.state.view} disabled={disabled} />
    {spec.kind !== 'scene' && <button type="button" className="text-button figure-extra" onClick={() => player?.reset()} disabled={disabled}>重置</button>}
    {tour.mode === 'all' && <div className="figure-caption">{def.caption}</div>}
    {actions && <div onClickCapture={event => {
      if (full && event.target instanceof Element && event.target.closest('.figure-ask')) expand();
    }}>{actions}</div>}
  </div>;
}
