import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isComposingKey } from '../../shared/keyboard';
import type { StarPrefs } from './starLayout';
import './mapTools.css';

/** 工具栏里留给星图的两个位置：左边切布局，右边收着不常用的选项。 */
export interface ToolSlots { layout: HTMLElement | null; more: HTMLElement | null }

interface Props {
  slots: ToolSlots;
  prefs: StarPrefs;
  down: boolean;
  change: (patch: Partial<StarPrefs>) => void;
  onTidy?: () => void;
}

const SIZES = [['small', '小球'], ['auto', '自适应'], ['large', '大球']] as const;

function Layouts({ prefs, down, change }: Pick<Props, 'prefs' | 'down' | 'change'>) {
  return <div className="star-switch" role="group" aria-label="星图布局">
    <button type="button" aria-label="树状脉络" aria-pressed={prefs.layout === 'tree'} title={down ? '树状脉络 · 从上往下展开' : '树状脉络 · 从左向右展开'}
      data-direction={down ? 'down' : 'right'} onClick={() => change({ layout: 'tree' })}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 10H16M6 10C11 10 8 4 15 4M6 10C11 10 8 16 15 16" />
        <circle cx="3" cy="10" r="1.5" />{[4, 10, 16].map(y => <circle key={y} cx="16" cy={y} r="1" />)}</svg><span>树状脉络</span>
    </button>
    <button type="button" aria-label="环形星轨" aria-pressed={prefs.layout === 'orbit'} title="环形星轨" onClick={() => change({ layout: 'orbit' })}>
      <svg viewBox="0 0 20 20" aria-hidden="true"><ellipse cx="10" cy="10" rx="10" ry="5" transform="rotate(-40 10 10)" />
        <circle cx="10" cy="10" r="1.75" /><circle cx="15" cy="3" r="1.5" /></svg><span>环形星轨</span>
    </button>
  </div>;
}

/** 调一次就很少再动的选项。点外面或按 Esc 收起，键盘焦点回到按钮。 */
function MoreOptions({ prefs, change, onTidy }: Pick<Props, 'prefs' | 'change' | 'onTidy'>) {
  const [open, show] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const page = root.current?.ownerDocument;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) show(false);
    };
    page?.addEventListener('pointerdown', outside, true);
    return () => page?.removeEventListener('pointerdown', outside, true);
  }, [open]);
  const close = () => { show(false); button.current?.focus({ preventScroll: true }); };
  return <div className="map-more" ref={root} onKeyDown={event => {
    if (!open || event.key !== 'Escape' || isComposingKey(event.nativeEvent)) return;
    // 只收起这张小菜单，不顺带退出全屏或关掉抽屉。
    event.preventDefault();
    event.stopPropagation();
    close();
  }}>
    <button type="button" ref={button} className="small-button" aria-label="图谱选项" title="图谱选项"
      aria-expanded={open} onClick={() => show(!open)}>⋯</button>
    {open && <div className="map-menu" role="group" aria-label="图谱选项内容">
      <span className="map-menu-label">节点大小</span>
      <div className="star-sizing" role="group" aria-label="节点大小">
        {SIZES.map(([size, name]) => <button type="button" key={size} aria-pressed={prefs.size === size}
          onClick={() => change({ size })}>{name}</button>)}
      </div>
      <button type="button" className="map-menu-row" aria-label="聚焦轴" aria-pressed={prefs.axis}
        onClick={() => change({ axis: !prefs.axis })}>
        <span>聚焦轴<small>突出当前路径</small></span><span className="map-menu-check" aria-hidden="true">{prefs.axis ? '✓' : ''}</span>
      </button>
      {onTidy && <button type="button" className="map-menu-row" aria-label="重新整理" onClick={() => { close(); onTidy(); }}>
        <span>重新整理<small>清掉手动位置，重新排布</small></span>
      </button>}
    </div>}
  </div>;
}

export function MapTools({ slots, ...rest }: Props) {
  return <>
    {slots.layout && createPortal(<Layouts {...rest} />, slots.layout)}
    {slots.more && createPortal(<MoreOptions {...rest} />, slots.more)}
  </>;
}
