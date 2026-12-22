import type { ReactNode } from 'react';
import type { PanelSelection } from '../shared/types';

const TABS: Array<{ id: PanelSelection; label: string }> = [
  { id: 'graph', label: '图谱' },
  { id: 'knowledge', label: '知识' },
  { id: 'report', label: '报告' },
];

interface ToolsPanelProps {
  open: boolean;
  panel: PanelSelection;
  onSelect: (panel: PanelSelection) => void;
  onClose: () => void;
  children: ReactNode;
}

export function ToolsPanel({ open, panel, onSelect, onClose, children }: ToolsPanelProps) {
  return (
    <aside className={`right-sidebar ${open ? 'drawer-open' : ''}`} aria-label="探索工具">
      <div className="tools-header">
        <div className="tool-tabs">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              className={panel === tab.id ? 'active' : ''}
              aria-pressed={panel === tab.id}
              onClick={() => onSelect(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button className="icon-button drawer-close" onClick={onClose} aria-label="关闭探索工具">×</button>
      </div>
      {children}
    </aside>
  );
}
