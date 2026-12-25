import type { ReactNode } from 'react';

interface SidebarProps {
  open: boolean;
  /** 当前用的是哪个模型，点一下就能换。 */
  modelLabel: string;
  onOpenSettings: () => void;
  onClose: () => void;
  /** 有新版时的提醒，放在设置上面。 */
  notice: ReactNode;
  children: ReactNode;
}

export function Sidebar({ open, modelLabel, onOpenSettings, onClose, notice, children }: SidebarProps) {
  return (
    <aside className={`left-sidebar ${open ? 'drawer-open' : ''}`} aria-label="区域和路径">
      <div className="brand-row">
        <div><span className="brand-mark">D/</span><strong>DeepMind Query</strong></div>
        <button className="icon-button drawer-close" onClick={onClose} aria-label="关闭区域栏">×</button>
      </div>
      {children}
      <div className="sidebar-foot">{notice}</div>
      <button className="settings-button" onClick={onOpenSettings}>
        <span>设置</span><span className="settings-model">{modelLabel}</span>
      </button>
    </aside>
  );
}
