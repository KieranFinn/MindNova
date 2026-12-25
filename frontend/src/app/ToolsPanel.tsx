import { useState, type CSSProperties, type ReactNode } from 'react';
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
  const at = TABS.findIndex((tab) => tab.id === panel);
  // 往右换，新内容就从右边来；往左换就从左边来
  const [last, setLast] = useState({ at, side: 0 });
  if (last.at !== at) setLast({ at, side: Math.sign(at - last.at) });

  return (
    <aside className={`right-sidebar ${open ? 'drawer-open' : ''}`} aria-label="探索工具">
      <div className="tools-header">
        <div className="tool-tabs" style={{ '--tab': at } as CSSProperties}>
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
      <div className="tool-body" key={panel} style={{ '--side': last.side } as CSSProperties}>{children}</div>
    </aside>
  );
}
