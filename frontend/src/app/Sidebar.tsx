import type { ReactNode } from 'react';

interface SidebarProps {
  open: boolean;
  /** 当前用的是哪个模型，点一下就能换。 */
  modelLabel: string;
  onOpenSettings: () => void;
  onClose: () => void;
  children: ReactNode;
}

export function Sidebar({ open, modelLabel, onOpenSettings, onClose, children }: SidebarProps) {
  return (
    <aside className={`left-sidebar ${open ? 'drawer-open' : ''}`} aria-label="区域和路径">
      <div className="brand-row">
        <div><span className="brand-mark">D/</span><strong>DeepMind Query</strong></div>
        <button className="icon-button drawer-close" onClick={onClose} aria-label="关闭区域栏">×</button>
      </div>
      {children}
      <button className="settings-button" onClick={onOpenSettings}>
        <span>设置</span><span className="settings-model">{modelLabel}</span>
      </button>
    </aside>
  );
}
