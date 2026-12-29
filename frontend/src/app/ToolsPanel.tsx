import { Rail } from '../shared/Rail';
import { useDrawerSide } from './useDrawer';
import { LearningRecords, Report } from '../features/panels';
import type { ReactNode } from 'react';
import type { InteractionDock } from '../features/interactive/Dock';
import type { Drawer, PanelSelection } from '../shared/types';

const TABS: Array<{ id: PanelSelection; label: string; intent?: typeof Report.intent }> = [
  { id: 'graph', label: '图谱' },
  { id: 'knowledge', label: '学习记录', intent: LearningRecords.intent },
  { id: 'report', label: 'Big Bang', intent: Report.intent },
];

interface ToolsPanelProps {
  dock: InteractionDock;
  archive: boolean;
  drawer: Drawer;
  panel: PanelSelection;
  onSelect: (panel: PanelSelection) => void;
  onClose: () => void;
  children: ReactNode;
}

export function ToolsPanel({ drawer, panel, dock, archive, onSelect, onClose, children }: ToolsPanelProps) {
  const side = useDrawerSide('right', drawer);
  const tabs = archive ? TABS : TABS.filter((tab) => tab.id !== 'report');

  return (
    <aside {...side} aria-label="探索工具" aria-owns={dock.visible ? dock.item?.id : undefined}>
      <div className="tools-header">
        <Rail className="tool-tabs" role="group" aria-label="探索工具视图">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              {...tab.intent}
              data-panel={tab.id}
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
        </Rail>
        <button className="icon-button drawer-close" onClick={onClose} aria-label="关闭探索工具">×</button>
      </div>
      <div className="tool-body" key={panel} aria-hidden={dock.selected || undefined}>{children}</div>
    </aside>
  );
}
