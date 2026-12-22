import { useEffect } from 'react';

/**
 * 和应用窗口打交道的唯一地方，另一头在 desktop/Sources/MainWindow.swift。
 * 开发时在浏览器里打开没有这个窗口，这里就什么都不做。
 */
type ShellMessage =
  | { kind: 'drag' }
  | { kind: 'theme'; background: string; dark: boolean }
  | { kind: 'title'; text: string };

/** 菜单栏里需要界面来做的事。 */
export type ShellCommand = 'settings' | 'new-region' | 'export' | 'panel-graph' | 'panel-knowledge' | 'panel-report';

interface ShellWindow {
  webkit?: { messageHandlers?: { shell?: { postMessage: (message: ShellMessage) => void } } };
}

export function tellShell(message: ShellMessage): void {
  (window as ShellWindow).webkit?.messageHandlers?.shell?.postMessage(message);
}

/** 按住这几块的空白处可以拖动窗口，双击放大，和系统的标题栏一样。 */
const TITLE_BAR = '.brand-row, .conversation-header, .tools-header';
const CONTROLS = 'button, a, input, textarea, select';

export function useWindowDrag(): void {
  useEffect(() => {
    const press = (event: MouseEvent) => {
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      if (!event.target.closest(TITLE_BAR) || event.target.closest(CONTROLS)) return;
      event.preventDefault(); // 不选中标题文字，也不让输入框失去光标
      tellShell({ kind: 'drag' });
    };
    // 只在应用里接管；浏览器里标题文字照常可以选中
    if (!document.documentElement.dataset.shell) return;
    window.addEventListener('mousedown', press);
    return () => window.removeEventListener('mousedown', press);
  }, []);
}

export function useShellCommands(onCommand: (command: ShellCommand) => void): void {
  useEffect(() => {
    const listen = (event: Event) => onCommand((event as CustomEvent<ShellCommand>).detail);
    window.addEventListener('shell', listen);
    return () => window.removeEventListener('shell', listen);
  }, [onCommand]);
}
