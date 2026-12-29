import { useEffect, useMemo, useRef, useState } from 'react';
import { regionColor } from '../../shared/color';
import { Hint } from '../../shared/Hint';
import { relativeTime } from '../../shared/time';
import type { Region } from '../../shared/types';
import { useFlip } from '../../shared/useFlip';
import { useFrozen } from '../../shared/useFrozen';
import { useRovingList } from '../../shared/useRovingList';
import { isComposingKey } from '../../shared/keyboard';
import { rowMotion, usePresence } from '../../shared/usePresence';
import type { CapsuleDrag } from '../capsule/useCapsuleDrag';
import { useEdgeScroll } from '../capsule/useEdgeScroll';
import { SectionDivider, useListOpen } from '../../shared/SectionDivider';
import { NameForm } from '../../shared/NameForm';
import { ResearchEntry } from '../research/ResearchEntry';

interface RegionListProps {
  regions: Region[];
  activeRegionId: string | null;
  loading: boolean;
  error: string;
  /** 数字一变就打开“新建区域”，给菜单栏的快捷键用。 */
  createRequest: number;
  drag: CapsuleDrag;
  onRetry: () => void;
  onSelect: (region: Region) => void;
  onCreate: (name: string) => Promise<void>;
  onRename: (region: Region, name: string) => Promise<void>;
  onDelete: (region: Region) => void;
  onExport: (region: Region) => void;
}

const idOf = (region: Region) => region.id;

export function RegionList({
  regions, activeRegionId, loading, error, createRequest, drag,
  onRetry, onSelect, onCreate, onRename, onDelete, onExport,
}: RegionListProps) {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expanded, expand] = useListOpen('region');
  const [managing, manage] = useState<string | null>(null);
  const root = useRef<HTMLElement>(null);
  const list = useRovingList();
  const close = () => { expand(false); manage(null); setQuery(''); };
  useEffect(() => {
    if (!createRequest) return;
    close();
    setCreating(true);
    root.current?.querySelector<HTMLInputElement>('.create-region-form input')?.focus();
  }, [createRequest]);
  useEffect(() => {
    if (!expanded && !managing) return;
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest('.splitter,.pane-boundary')) return;
      if (e.target instanceof Node && !root.current?.contains(e.target)) close();
    };
    window.addEventListener('pointerdown', outside, true);
    return () => window.removeEventListener('pointerdown', outside, true);
  }, [expanded, managing]);
  const holding = drag.held?.phase === 'held';
  const over = drag.held?.over;
  // 拿着胶囊时列表不换顺序：后台刚好有回答完成，对准的那一行也不会从手底下跑掉
  const order = useFrozen(regions, Boolean(drag.held));
  const present = usePresence(order, idOf);
  const all = expanded || !!drag.held || !!drag.receipt || !activeRegionId;
  const needle = expanded && !drag.held && regions.length > 5 ? query.trim().toLocaleLowerCase() : '';
  const shown = useMemo(() => !all ? present.filter(({item}) => item.id === activeRegionId)
    : needle ? present.filter(({ item }) => item.name.toLocaleLowerCase().includes(needle)) : present,
  [present, needle, activeRegionId, all]);
  useFlip(list, shown);
  useEdgeScroll(list, holding);

  return (<>
    <section className="region-section" id="region-section" ref={root} onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event.nativeEvent)
        || editingId || creating || (!expanded && !managing)) return;
      event.stopPropagation();
      event.preventDefault();
      if (managing) {
        root.current?.querySelector<HTMLButtonElement>('.region-more[aria-expanded="true"]')?.focus();
        manage(null);
        return;
      }
      close();
      root.current?.querySelector<HTMLButtonElement>('.region-switch')?.focus();
    }}>
      <div className="section-heading" style={{ flexWrap: 'wrap', gap: 'var(--s-4)' }}>
        {regions.length ? <button type="button" className="region-switch" aria-expanded={all} aria-label="切换研究区域"
          onClick={() => { close(); expand(!expanded); }}>
          研究区域 <span aria-hidden="true">{all ? '▴' : '▾'}</span>
        </button> : <span>研究区域</span>}
        <ResearchEntry />
        <button className="small-button" aria-expanded={creating} disabled={!!error || loading && !regions.length}
          onClick={() => { close(); setCreating(!creating); }}>＋ 新建</button>
      </div>
      {creating && !error && (
        <NameForm
          className="create-region-form"
          label="区域名称"
          placeholder="给想研究的主题起个名字"
          submitLabel="创建区域"
          buttonClass="button primary"
          onSubmit={onCreate}
          onDone={() => setCreating(false)}
        />
      )}
      {all && !drag.held && regions.length > 5 && (
        <input
          className="search-input" aria-label="搜索区域" placeholder="搜索区域…"
          value={query} onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {loading && !regions.length && <div className="panel-state">正在加载区域…</div>}
      {error && <div className="panel-state error-text">{error}<button className="text-button" onClick={onRetry}>重试</button></div>}
      {!loading && !error && !regions.length && !creating && (
        <Hint id="region.what" className="empty-note">每个研究主题都可以单独保存。</Hint>
      )}
      <div className={`region-list ${holding ? 'receiving' : ''}`} ref={list} onScroll={holding ? drag.refresh : undefined}>
        {shown.map(({ item: region, leaving, enterBy }) => (
          <div
            className={[
              'region-row', region.id === activeRegionId && 'active', rowMotion(leaving, enterBy),
              over?.kind === 'region' && over.id === region.id && 'over', drag.receipt?.regionId === region.id && 'absorbed',
            ].filter(Boolean).join(' ')}
            key={region.id}
            data-flip={region.id}
            data-roving-item="" data-selected={region.id === activeRegionId}
            aria-hidden={leaving || undefined}
            data-testid={`region-${region.id}`}
          >
            {editingId === region.id ? (
              <NameForm
                className="inline-form" label="重命名区域" submitLabel="保存" initial={region.name}
                onSubmit={(name) => onRename(region, name)} onDone={() => setEditingId(null)}
              />
            ) : (
              <>
                <button className="region-select" title={region.name} data-roving-primary="" onClick={() => {
                  close();
                  if (!all && regions.length > 1) { expand(true); return; }
                  onSelect(region);
                }}>
                  <span className="region-dot" style={{ background: regionColor(region) }} />
                  <span className="region-name">{region.name}</span>
                  <span className="region-time" aria-hidden="true">
                    {over?.kind === 'region' && over.id === region.id ? '放进这里'
                      : drag.receipt?.regionId === region.id ? (drag.receipt.saved ? '收下了' : '收纳中…')
                        : !all && regions.length > 1 ? '切换' : relativeTime(region.lastActiveAt ?? region.createdAt)}
                  </span>
                </button>
                <button type="button" className="region-more" title="区域操作" aria-label={`区域操作 ${region.name}`}
                  aria-expanded={managing === region.id} onClick={event => {
                    const trigger = event.currentTarget;
                    const opening = managing !== region.id;
                    manage(opening ? region.id : null);
                    if (opening && !event.detail) requestAnimationFrame(() => {
                      if (trigger.matches(':focus')) trigger.parentElement?.querySelector<HTMLButtonElement>('.row-actions button')?.focus();
                    });
                  }}>⋯</button>
                {managing === region.id && <div className="row-actions">
                  <button aria-label={`重命名区域 ${region.name}`} onClick={() => { manage(null); setEditingId(region.id); }}>改名</button>
                  <button aria-label={`导出区域 ${region.name}`} title="导出成 Markdown 文件" onClick={() => onExport(region)}>导出</button>
                  <button aria-label={`删除区域 ${region.name}`} onClick={() => { manage(null); onDelete(region); }}>删除</button>
                </div>}
              </>
            )}
          </div>
        ))}
        {query && !shown.length && <p className="empty-note">没有名字里带「{query}」的区域。</p>}
      </div>
    </section>
    <SectionDivider part="region" compact={!all && regions.length > 1} expand={expand} />
  </>);
}
