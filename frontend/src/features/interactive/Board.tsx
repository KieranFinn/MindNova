import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useEvent } from '../../shared/useEvent';
import { Timeline, Parameters } from './Controls';
import type { FigureSpec } from './contract';
import type { FigureSession } from './library';
import { Player, type Playback } from './player';
import { loadScene } from './renderers';
import { definition, type FigureState } from './state';
import { useVisible } from './visibility';
import { Viewport } from './Viewport';
import { useConnection } from './conversation';
import { bindLesson } from './lessonPanel';
import { DockToggle, type Placement } from './Dock';

export interface BoardProps {
  spec: FigureSpec;
  placement?: Placement;
  state: FigureState;
  session?: FigureSession;
  validAt?: number;
  prepaint?: boolean;
  frozen?: boolean;
  compare?: boolean;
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
  if (props.compare) return <Experiment {...props} full={false} expand={() => {}} />;
  return <Viewport label={label}>
    {(full, expand) => <Experiment key={renderKey(props.spec)} {...props} full={full} expand={expand} />}
  </Viewport>;
}

type Timing = {
  renderer: string; mount: number; loaded: number; submitted: number;
  ready: number; first: number;
};
function Experiment({ spec, state, validAt, session, frozen, compare, onChange, badge, notice, actions, full, expand, prepaint, placement }:
  BoardProps & { full: boolean; expand: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const gpu = useRef<HTMLCanvasElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const notes = useRef<HTMLDivElement>(null);
  const panel = useRef<ReturnType<typeof bindLesson>>();
  const presentedOnce = useRef(false);
  const { book } = useConnection();
  const { visible, alive } = useVisible(target, body, spec.kind, validAt !== undefined);
  const [player, setPlayer] = useState<Player>();
  const firstPlay = useRef(validAt !== undefined && spec.kind === 'scene' && !compare && !frozen
    && state.time === 0 && session?.get().record.revision === 1);
  const [attempt, retry] = useState(0);
  const [value, setValue] = useState<Playback>({ state, playing: false, info: { text: '' } });
  const [timing, setTiming] = useState<Timing>();
  const onControls = useRef<(p: Player) => void>();
  const def = definition(spec);
  // 长对话仅给即将进入窗口的几幅图抢先画静态帧，动画仍以实际视区为准。
  const enabled = alive || full || !!prepaint || !!placement?.pinned || !!placement?.moving;
  const shown = full || (placement?.pinned ? placement.visible : visible);
  const current = useEvent(() => state);
  const change = useEvent((next: FigureState) => {
    if (!frozen && !compare) onChange?.(next);
  });
  const active = useEvent(() => shown);
  const readOnly = !!(compare || frozen);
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
    loadScene(spec.kind).then(create => {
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
      const p = new Player(spec, current(), front, back, create, {
        cacheScope: book.cacheScope,
        display: next => {
          if (cancelled) return;
          if (session && next.playing && mounted) book.pause(session, mounted.pause);
          setValue(next);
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
      if (session) unwatch = book.watch(session, p.pause);
      setPlayer(p);
    }).catch(() => {
      if (!cancelled) setValue({ state: current(), info: { text: '' }, playing: false, error: '加载图示失败，请重试。' });
    });
    return () => {
      cancelled = true;
      onControls.current = undefined;
      unwatch?.();
      mounted?.dispose();
      setPlayer(undefined);
    };
  }, [spec, enabled, session, book, current, change, active, attempt, unlocked, validAt]);

  useLayoutEffect(() => {
    if (player) player.sync(state);
    else setValue(prev => prev.state === state ? prev : { ...prev, state });
  }, [player, state]);
  useLayoutEffect(() => {
    if (player) {
      player.interactive(!readOnly);
      onControls.current?.(player);
    }
  }, [player, readOnly]);
  useEffect(() => {
    player?.show(shown);
    if (player && firstPlay.current && shown && !readOnly) {
      firstPlay.current = false;
      if (!document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches && player.current().time === 0) {
        player.toggle();
      }
    }
  }, [player, shown, readOnly]);

  const title = spec.title || def.title;
  const disabled = readOnly || !player || !!value.error;
  useLayoutEffect(()=>{
    if (!head.current || !notes.current || compare) return;
    panel.current = bindLesson(head.current,notes.current,spec,()=>player);
    return ()=>{ panel.current=undefined; };
  },[spec,compare,player]);
  useLayoutEffect(()=>{
    panel.current?.(value.state,disabled);
  },[spec,compare,player,value.state,disabled]);
  const instructions = def.rotate ? '拖动旋转，按住 Shift 拖动平移'
    : spec.nodes && spec.walk ? '点选节点查看案例步骤或对照理由，拖动平移'
    : spec.nodes ? '点选节点切换讲解路径，拖动平移' : '拖动平移，点选查看数值';
  const tour = value.state.tour;
  const depth = spec.nodes && spec.nodes.length >= 9 ? spec.nodes.length > 16 ? 'long' : 'medium' : undefined;
  return <div ref={body} className={'figure-body' + (compare ? ' comparing' : '') + (full ? ' expanded' : '')}
    data-kind={spec.kind} data-walk={!!spec.walk} data-mode={tour.mode} data-depth={depth} data-layer={def.layer} data-ready={!!timing && enabled}
    data-renderer={value.info.renderer ?? timing?.renderer} data-first-renderer={timing?.renderer}
    data-ready-ms={timing?.ready.toFixed(2)} data-first-ms={timing?.first.toFixed(2)}
    data-mount-ms={timing?.mount.toFixed(2)} data-loaded-ms={timing?.loaded.toFixed(2)} data-submitted-ms={timing?.submitted.toFixed(2)}
    data-playing={value.playing} data-in-view={shown}>
    {!compare && <div className="figure-heading"><strong>{title}</strong>
      <span className="figure-heading-tools">{badge}{placement && !full && <DockToggle placement={placement} />}</span>
    </div>}
    {!compare && notice}
    {!compare && (!spec.walk || tour.mode==='all') && spec.goal && spec.goal !== title && <div className="figure-goal">{spec.goal}</div>}
    {!compare && <div ref={head} className="lesson-head" />}
    <div className="figure-stage" ref={target}>
      {enabled && <>
        <canvas ref={gpu} width={1} height={1} aria-hidden="true" hidden={!def.rotate} />
        <canvas ref={canvas} width={1} height={1} role="img" tabIndex={readOnly ? -1 : 0} aria-label={title}
          onKeyDown={event => {
            if (!player || disabled || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
            if (event.key === ' ') { if (!event.repeat) player.toggle(); }
            else if (event.key === 'PageUp') player.step(-1);
            else if (event.key === 'PageDown') player.step();
            else return;
            event.preventDefault();
          }}
          title={instructions + '，按住 ⌘ 或 Ctrl 滚动缩放。方向键移动，+ / − 缩放，Home 复位。'} />
      </>}
      {value.error && <span role="alert">{value.error}
        <button type="button" className="text-button" onClick={() => retry(v => v + 1)}>重试</button>
      </span>}
    </div>
    {!compare && !spec.walk && <div ref={notes} className="lesson-notes" />}
    {!compare && <Timeline spec={spec} value={value} player={player} def={def} expand={expand} full={full} disabled={disabled} />}
    {!compare && spec.walk && <div ref={notes} className="lesson-notes" />}
    {(compare || !spec.nodes || tour.mode === 'all') && (value.info.text || value.info.detail) && <div className="figure-reading">
      <span>{value.info.text}</span>{value.info.detail && <span>{value.info.detail}</span>}
    </div>}
    {!compare && <>
      {spec.kind === 'scene' && <div className="scene-tools">
        <select aria-label="选择部件" value={value.state.view.selected} disabled={disabled}
          onChange={e => player?.inspect(Number(e.target.value))}>
          <option value="-1">全部部件</option>
          {spec.objects.map((item,i) => (item.name || value.state.view.selected === i) &&
            <option key={item.id} value={i}>{item.name ?? item.id}</option>)}
        </select>
        {value.state.view.selected >= 0 && <button type="button" onClick={() => player?.center()} disabled={disabled}>定位部件</button>}
        <button type="button" disabled={disabled} onClick={() => player?.labels()}>
          {value.state.view.labels === 0 ? '显示标注' : '隐藏标注'}
        </button>
        <span className="scene-hint">拖动旋转 · ⇧ 拖动平移 · 双指缩放</span>
        <button type="button" className="scene-reset" onClick={() => player?.reset()} disabled={disabled}>重置</button>
      </div>}
      <Parameters spec={spec} player={player} params={value.state.params} disabled={disabled} />
      {spec.kind !== 'scene' && <button type="button" className="text-button" onClick={() => player?.reset()} disabled={disabled}>重置</button>}
      {tour.mode === 'all' && <div className="figure-caption">{def.caption}</div>}
      {actions && <div onClickCapture={event => {
        if (full && event.target instanceof Element && event.target.closest('.figure-ask')) expand();
      }}>{actions}</div>}
    </>}
  </div>;
}
