import { useEffect, useMemo, useRef, useState } from 'react';
import { regionColor } from '../../shared/color';
import { Hint } from '../../shared/Hint';
import { relativeTime } from '../../shared/time';
import type { Region } from '../../shared/types';
import { useFlip } from '../../shared/useFlip';
import { useFrozen } from '../../shared/useFrozen';
import { rowMotion, usePresence } from '../../shared/usePresence';
import type { CapsuleDrag } from '../capsule/useCapsuleDrag';
import { useEdgeScroll } from '../capsule/useEdgeScroll';
import { NameForm } from '../../shared/NameForm';
import { ResearchEntry } from '../research/ResearchEntry';

export interface RegionListProps {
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
  useEffect(() => { if (createRequest) setCreating(true); }, [createRequest]);
  const list = useRef<HTMLDivElement>(null);
  const holding = drag.held?.phase === 'held';
  const over = drag.held?.over;
  // 拿着胶囊时列表不换顺序：后台刚好有回答完成，对准的那一行也不会从手底下跑掉
  const order = useFrozen(regions, Boolean(drag.held));
  const present = usePresence(order, idOf);
  const needle = regions.length > 5 ? query.trim().toLocaleLowerCase() : '';
  const shown = useMemo(() => needle
    ? present.filter(({ item }) => item.name.toLocaleLowerCase().includes(needle)) : present, [present, needle]);
  useFlip(list, shown);
  useEdgeScroll(list, holding);

  return (
    <section className="region-section">
      <div className="section-heading" style={{ flexWrap: 'wrap', gap: 'var(--s-4)' }}>
        <span>研究区域</span>
        <ResearchEntry />
        <button className="small-button" onClick={() => setCreating(!creating)}>＋ 新建</button>
      </div>
      {(creating || !regions.length) && !loading && !error && (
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
      {regions.length > 5 && (
        <input
          className="search-input" aria-label="搜索区域" placeholder="搜索区域…"
          value={query} onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {loading && !regions.length && <div className="panel-state">正在加载区域…</div>}
      {error && <div className="panel-state error-text">{error}<button className="text-button" onClick={onRetry}>重试</button></div>}
      {!loading && !error && !regions.length && (
        <Hint id="region.what" className="empty-note">一个区域就是一个研究主题。建好之后，直接在里面提问。</Hint>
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
                <button className="region-select" onClick={() => onSelect(region)}>
                  <span className="region-dot" style={{ background: regionColor(region) }} />
                  <span className="region-name">{region.name}</span>
                  <span className="region-time">
                    {over?.kind === 'region' && over.id === region.id ? '放进这里'
                      : drag.receipt?.regionId === region.id ? (drag.receipt.saved ? '收下了' : '收纳中…') : relativeTime(region.lastActiveAt ?? region.createdAt)}
                  </span>
                </button>
                <div className="row-actions">
                  <button aria-label={`重命名区域 ${region.name}`} onClick={() => setEditingId(region.id)}>改名</button>
                  <button aria-label={`导出区域 ${region.name}`} title="导出成 Markdown 文件" onClick={() => onExport(region)}>导出</button>
                  <button aria-label={`删除区域 ${region.name}`} onClick={() => onDelete(region)}>删除</button>
                </div>
              </>
            )}
          </div>
        ))}
        {query && !shown.length && <p className="empty-note">没有名字里带「{query}」的区域。</p>}
      </div>
    </section>
  );
}
