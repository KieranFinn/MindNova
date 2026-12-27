import type { CSSProperties, ReactNode } from 'react';
import type { InteractionDock } from '../features/interactive/Dock';
import type { PanelSelection } from '../shared/types';

const TABS: Array<{ id: PanelSelection; label: string }> = [
  { id: 'graph', label: '图谱' },
  { id: 'knowledge', label: '知识' },
  { id: 'report', label: '报告' },
];

interface ToolsPanelProps {
  dock: InteractionDock;
  open: boolean;
  panel: PanelSelection;
  onSelect: (panel: PanelSelection) => void;
  onClose: () => void;
  children: ReactNode;
}

export function ToolsPanel({ open, panel, dock, onSelect, onClose, children }: ToolsPanelProps) {
  const at = dock.selected ? TABS.length : TABS.findIndex((tab) => tab.id === panel);

  return (
    <aside className={`right-sidebar ${open ? 'drawer-open' : ''}`} aria-label="探索工具" aria-owns={dock.visible ? dock.item?.id : undefined}>
      <div className="tools-header">
        <div className="tool-tabs" style={{ '--tab': at } as CSSProperties}>
          {TABS.map((tab) => (
            <button
              key={tab.id}
              className={!dock.selected && panel === tab.id ? 'active' : ''}
              aria-pressed={!dock.selected && panel === tab.id}
              onClick={() => onSelect(tab.id)}
            >
              {tab.label}
            </button>
          ))}
          {dock.saved && <button type="button" className={dock.selected ? 'active' : ''}
            aria-pressed={dock.selected} aria-controls={dock.saved.id}
            title={dock.item ? dock.item.label : '回到原对话，继续查看「' + dock.saved.label + '」'} onClick={dock.show}>交互</button>}
        </div>
        <button className="icon-button drawer-close" onClick={onClose} aria-label="关闭探索工具">×</button>
      </div>
      <div className="tool-body" key={panel} aria-hidden={dock.selected || undefined}>{children}</div>
    </aside>
  );
}
