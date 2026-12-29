import {
  createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { onPhone } from '../../shared/shell';
import { useTravel } from '../../shared/useTravel';
import { useEvent } from '../../shared/useEvent';
import { singlePress } from '../../shared/keyboard';
import type { Drawer } from '../../shared/types';

type Item = { id: string; label: string; kind: 'html' | 'figure' | 'practice'; nodeId: string; regionId: string | null };
type State = { item: Item; selected: boolean };

/** 右栏只记录哪一个实例在展示，不保留 HTML、模型输入、表单内容或场景副本。 */
export function useInteractionDock(nodeId: string | null, regionId: string | null, drawer: Drawer, open: (side: Drawer) => void,
  graphOverride: boolean, reopen: (id: string) => void, folded = false, expand?: () => void) {
  const [state, setState] = useState<State>();
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 719px)').matches);
  const saved = state?.item.regionId === regionId ? state.item : undefined;
  const item = saved?.nodeId === nodeId ? saved : undefined;
  const selected = !!item && !!state?.selected && !graphOverride;
  const visible = selected && (narrow ? drawer === 'right' : !folded);
  const show = useEvent(() => {
    if (!saved) return;
    if (!narrow) expand?.();
    if (!item) reopen(saved.nodeId);
    setState({ item: saved, selected: true });
    open(narrow ? 'right' : null);
  });
  const pin = useEvent((id: string, label: string, kind: Item['kind']) => {
    if (!nodeId) return;
    if (!narrow) expand?.();
    setState({ item: { id, label, kind, nodeId, regionId }, selected: true });
    open(narrow ? 'right' : null);
  });
  const rename = useEvent((id:string,label:string)=>{
    setState(prev=>prev?.item.id===id && prev.item.label!==label ?
      {...prev,item:{...prev.item,label}} : prev);
  });
  const hide = useEvent(() => {
    setState(prev => prev?.selected ? { ...prev, selected: false } : prev);
  });
  const showComposer = useEvent(() => {
    // 手机上追问时只收起遮挡输入框的抽屉，不取消固定，不重建图示。
    if (narrow && visible) open(null);
  });
  const release = useEvent((id: string, back = false) => {
    if (state?.item.id !== id) return;
    setState(prev => prev?.item.id === id ? undefined : prev);
    if (back) open(null);
  });
  useLayoutEffect(() => {
    const media = matchMedia('(max-width: 719px)');
    const update = () => {
      setNarrow(media.matches);
      if (item && selected) open(media.matches ? 'right' : null);
    };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [item, selected, open]);

  return useMemo(() => ({
    item, saved, selected, visible, narrow, show, pin, hide, release, rename, showComposer,
  }), [item, saved, selected, visible, narrow, show, pin, hide, release, rename, showComposer]);
}
export type InteractionDock = ReturnType<typeof useInteractionDock>;
export const DockContext = createContext<InteractionDock | undefined>(undefined);

/** DOM 的父元素及 React key 不随位置改变。移入右栏和移回时只改变布局规则。 */
export function useDockItem(label: string, kind: Item['kind']) {
  const dock = useContext(DockContext);
  const id = useId();
  const surface = useRef<HTMLDivElement>(null);
  const pinned = dock?.saved?.id === id;
  const visible = pinned && !!dock?.visible;
  const release = dock?.release;
  const rename = dock?.rename;
  useLayoutEffect(()=>{if (pinned) rename?.(id,label);},[rename,id,label,pinned]);
  // 从中间的题目唤起右栏时保留题目的滚动锚点，不能跳回上方图示的位置。
  const alongside = useEvent(() => {
    if (pinned) dock?.show();
    else dock?.pin(id,label,kind);
  });
  const returning = useRef(false);
  const anchor = useRef<number>();
  const [moving, setMoving] = useState(false);
  useLayoutEffect(() => {
    if (!pinned) return;
    return () => release?.(id);
  }, [id, pinned, release]);

  const move = useEvent(() => {
    const previous = capture();
    returning.current = pinned;
    if (pinned) {
      setMoving(true);
      dock?.release(id, true);
    } else {
      // 缩窄中栏会改变上方正文的行数。记住原位置，让占位条留在同一行附近。
      const box = surface.current;
      const scroll = box?.closest<HTMLElement>('.message-scroll');
      if (box && scroll) anchor.current = (previous ?? box.getBoundingClientRect()).top - scroll.getBoundingClientRect().top;
      dock?.pin(id, label, kind);
    }
  });

  useLayoutEffect(() => {
    const box = surface.current;
    if (!box) return;
    const scroll = box.closest<HTMLElement>('.message-scroll');
    if (pinned) {
      setMoving(false);
      const marker = box.nextElementSibling;
      if (marker && scroll && anchor.current !== undefined) {
        const rect = marker.getBoundingClientRect();
        const bounds = scroll.getBoundingClientRect();
        const offset = Math.max(0, Math.min(anchor.current, bounds.height - rect.height));
        scroll.scrollTop += rect.top - bounds.top - offset;
        scroll.dispatchEvent(new Event('scroll'));
      }
      anchor.current = undefined;
      return;
    }
    if (!returning.current) return;
    returning.current = false;
    // 回到原消息，不影响网页自己的滚动条，也不让滚动容器在重排后跳回最新回答。
    if (scroll) {
      const bounds = scroll.getBoundingClientRect(), rect = box.getBoundingClientRect();
      scroll.scrollTop += rect.top - bounds.top - Math.max(12, (bounds.height - rect.height) / 2);
      scroll.dispatchEvent(new Event('scroll'));
    }
    box.querySelector<HTMLElement>('[data-dock-toggle]')?.focus({ preventScroll: true });
    // 等两个绘制周期和可见性观察器交接，防止回到屏幕外的锚点时释放正在用的画布。
    let frame=requestAnimationFrame(()=>{ frame=requestAnimationFrame(()=>setMoving(false)); });
    return () => cancelAnimationFrame(frame);
  }, [pinned]);
  const capture = useTravel(surface, pinned);

  return { id, surface, pinned, visible, moving, label, kind, enabled: !!dock, move, alongside, show: dock?.show };
}
export type Placement = ReturnType<typeof useDockItem>;

function SideIcon({ back }: { back: boolean }) {
  return <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="1.7" y="3" width="16.6" height="14" rx="2.1" />
    <path d="M12.6 3.5V16.5" />
    <path d={back ? 'M10 10H4.7M7 7.6L4.5 10 7 12.4' : 'M4.5 10H10M7.5 7.6 10 10l-2.5 2.4'} />
  </svg>;
}

export function DockToggle({ placement }: { placement: Placement }) {
  if (!placement.enabled) return null;
  return <button type="button" className="text-button dock-toggle" data-dock-toggle=""
    title={placement.pinned ? '移回原来的回答，保留当前进度' : onPhone ? '固定在阅读区，边看边聊' : '固定在右侧，边看边聊'}
    onKeyDown={singlePress} onClick={placement.move}>
    <SideIcon back={placement.pinned} />{placement.pinned ? '移回对话' : onPhone ? '边看边聊' : '移至右侧'}
  </button>;
}

export function DockSurface({ placement, children }: { placement: Placement; children: ReactNode }) {
  const { id, surface, kind, label, move, show, pinned, visible } = placement;
  const reveal=useRef<HTMLElement>();
  const focus=useEvent(()=>surface.current?.querySelector<HTMLElement>('[data-dock-toggle]')?.focus({preventScroll:true}));
  useLayoutEffect(()=>{
    // 被隐藏的右栏无法接收焦点。等本次显示提交后，仅从原来那枚按钮转交键盘焦点。
    const button=reveal.current;
    if (button && visible && button.ownerDocument.activeElement===button) focus();
    if (visible || !pinned) reveal.current=undefined;
  },[visible,pinned,focus]);
  return <>
    <div ref={surface} id={id} className={pinned ? 'interaction-sheet dock-' + kind : 'interaction-origin'}
      data-pinned={pinned || undefined} aria-hidden={pinned && !visible || undefined}
      role={pinned ? 'region' : undefined} aria-label={pinned ? label : undefined}>
      {children}
    </div>
    {pinned && <div className="interaction-marker">
      <SideIcon back={false} />
      <span title={label}>{label}</span>
      <button type="button" className="text-button" aria-controls={id} data-dock-reveal="" onClick={event => {
        if (visible) { focus(); return; }
        reveal.current=event.currentTarget;
        show?.();
      }}>{onPhone ? '回到阅读区' : visible ? '右侧查看' : '显示在右侧'}</button>
      {!visible && <button type="button" className="text-button" onClick={move}>移回对话</button>}
    </div>}
  </>;
}
