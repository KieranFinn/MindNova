import { tellShell, useShellCommands, type ShellCommand } from '../shared/shell';
import type { PanelSelection } from '../shared/types';
import { useEvent } from '../shared/useEvent';

interface MenuActions {
  openSettings: () => void;
  checkUpdate: () => void;
  newRegion: () => void;
  exportRegion: () => void;
  showPanel: (panel: PanelSelection) => void;
  /** 从最上面一层往下数，第一个能收的就收掉。返回 false 说明这一层没有东西。 */
  back: Array<() => boolean>;
}

/** 菜单栏、快捷键，以及安卓的返回键：先收起盖在上面的东西，再回到父节点，都没有了才离开应用。 */
export function useBackAndMenu(actions: MenuActions): void {
  useShellCommands(useEvent((command: ShellCommand) => {
    switch (command) {
      case 'settings': return actions.openSettings();
      case 'check-update':
        actions.openSettings();
        return actions.checkUpdate();
      case 'new-region': return actions.newRegion();
      case 'export': return actions.exportRegion();
      case 'back':
        if (!actions.back.some((step) => step())) tellShell({ kind: 'leave' });
        return;
      case 'panel-graph': return actions.showPanel('graph');
      case 'panel-knowledge': return actions.showPanel('knowledge');
      case 'panel-report': return actions.showPanel('report');
    }
  }));
}
