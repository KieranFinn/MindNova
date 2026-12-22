import { useEffect, useState } from 'react';
import { regionColor } from '../../shared/color';
import { relativeTime } from '../../shared/time';
import type { Region } from '../../shared/types';
import { NameForm } from './NameForm';

export interface RegionListProps {
  regions: Region[];
  activeRegionId: string | null;
  loading: boolean;
  error: string;
  /** 正在生成报告的区域，按钮上给个提示。 */
  reporting: boolean;
  /** 数字一变就打开“新建区域”，给菜单栏的快捷键用。 */
  createRequest: number;
  onRetry: () => void;
  onSelect: (region: Region) => void;
  onCreate: (name: string) => Promise<void>;
  onRename: (region: Region, name: string) => Promise<void>;
  onDelete: (region: Region) => void;
  onExport: (region: Region) => void;
  onReport: () => void;
}

export function RegionList({
  regions, activeRegionId, loading, error, reporting, createRequest,
  onRetry, onSelect, onCreate, onRename, onDelete, onExport, onReport,
}: RegionListProps) {
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  useEffect(() => { if (createRequest) setCreating(true); }, [createRequest]);
  const filtered = regions.filter((region) => region.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <section className="region-section">
      <div className="section-heading">
        <span>研究区域</span>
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
        <p className="empty-note">一个区域就是一个研究主题。建好之后，直接在里面提问。</p>
      )}
      <div className="region-list">
        {filtered.map((region) => (
          <div className={`region-row ${region.id === activeRegionId ? 'active' : ''}`} key={region.id} data-testid={`region-${region.id}`}>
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
                  <span className="region-time">{relativeTime(region.lastActiveAt ?? region.createdAt)}</span>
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
        {query && !filtered.length && <p className="empty-note">没有名字里带「{query}」的区域。</p>}
      </div>
      {activeRegionId && (
        <button className="report-link" onClick={onReport}>
          {reporting ? '✦ 报告生成中，点击查看' : '✦ 生成 BigBang 区域报告'}
        </button>
      )}
    </section>
  );
}
