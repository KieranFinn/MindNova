import type { ReactNode } from 'react';
import { Logo } from './Logo';
import { useDrawerSide } from './useDrawer';
import type { Drawer } from '../shared/types';
import { SettingsDialog } from '../features/panels';

interface SidebarProps {
  drawer: Drawer;
  /** 当前用的是哪个模型，点一下就能换。 */
  modelLabel: string;
  onOpenSettings: () => void;
  onClose: () => void;
  /** 有新版时的提醒，放在设置上面。 */
  notice: ReactNode;
  children: ReactNode;
}

export function Sidebar({ drawer, modelLabel, onOpenSettings, onClose, notice, children }: SidebarProps) {
  const side = useDrawerSide('left', drawer);
  return (
    <aside {...side} aria-label="研究区域与思维脉络">
      <div className="brand-row">
        <div><Logo open={drawer==='left'}/><strong>MindNova</strong></div>
        <button className="icon-button drawer-close" onClick={onClose} aria-label="关闭区域栏">×</button>
      </div>
      {children}
      <div className="sidebar-foot">{notice}</div>
      <button className="settings-button" {...SettingsDialog.intent} onClick={onOpenSettings}>
        <span>设置</span><span className="settings-model">{modelLabel}</span>
      </button>
    </aside>
  );
}
