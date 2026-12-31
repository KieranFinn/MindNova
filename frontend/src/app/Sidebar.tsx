import type { ReactNode } from 'react';
import { Logo } from './Logo';
import { useDrawerSide } from './useDrawer';
import type { Drawer } from '../shared/types';
import { SettingsDialog } from '../features/panels';

interface SidebarProps {
  drawer: Drawer;
  modelPicker: ReactNode;
  onOpenSettings: () => void;
  onClose: () => void;
  /** 有新版时的提醒，放在设置上面。 */
  notice: ReactNode;
  children: ReactNode;
}

export function Sidebar({ drawer, modelPicker, onOpenSettings, onClose, notice, children }: SidebarProps) {
  const side = useDrawerSide('left', drawer);
  return (
    <aside {...side} aria-label="研究区域与思维脉络">
      <div className="brand-row">
        <div><Logo open={drawer==='left'}/><strong>MindNova</strong></div>
        <button className="icon-button drawer-close" onClick={onClose} aria-label="关闭区域栏">×</button>
      </div>
      {children}
      <div className="sidebar-foot">{notice}</div>
      <div className="settings-row">
        <button className="settings-button" {...SettingsDialog.intent} onClick={onOpenSettings}>设置</button>
        {modelPicker}
      </div>
    </aside>
  );
}
