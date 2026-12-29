import { tellShell, useShellCommands, type ShellCommand } from '../shared/shell';
import type { PanelSelection } from '../shared/types';
import { useEvent } from '../shared/useEvent';

interface MenuActions {
  search: (all: boolean) => void;
  focusComposer: () => void;
  openSettings: (section?: 'storage') => void;
  checkUpdate: () => void;
  newRegion: () => void;
  exportRegion: () => void;
  showPanel: (panel: PanelSelection) => void;
  /** 从最上面一层往下数，第一个能收的就收掉。返回 false 说明这一层没有东西。 */
  back: Array<() => boolean>;
}

/** 使用浏览器实际显示的最上层。全屏图、网页、回放、局部弹窗共用各自的取消逻辑，
 *  保存期间拒绝关闭的弹窗也要消费本次返回，不能继续关闭底下的抽屉或跳到父节点。 */
export function cancelModal(root: HTMLElement | null) {
  const page = root?.ownerDocument;
  const front = page?.activeElement?.closest('dialog:modal')
    ?? page?.elementFromPoint(0, 0)?.closest('dialog:modal')
    ?? root?.querySelector('dialog:modal');
  if (!front) return false;
  front.dispatchEvent(new Event('cancel', { cancelable: true }));
  return true;
}

/** 菜单栏、快捷键，以及安卓的返回键：先收起盖在上面的东西，再回到父节点，都没有了才离开应用。 */
export function useBackAndMenu(actions: MenuActions): void {
  useShellCommands(useEvent((command: ShellCommand) => {
    switch (command) {
      case 'settings': return actions.openSettings();
      case 'find': return actions.search(false);
      case 'search': return actions.search(true);
      case 'focus-composer': return actions.focusComposer();
      case 'check-update':
        actions.openSettings('storage');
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
