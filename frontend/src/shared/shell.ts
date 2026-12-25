import { useEffect } from 'react';
import { nativeShell, tellNative } from './transport.ts';

/**
 * 和应用外壳打交道的唯一地方。另一头：Mac 是 desktop/Sources/MainWindow.swift，
 * Windows 是 windows/MainForm.cs，安卓是 android 里的 MainActivity.kt。
 * 开发时在浏览器里打开没有外壳，这里就什么都不做。
 */
type ShellMessage =
  | { kind: 'drag' }
  | { kind: 'backup' }
  | { kind: 'leave' }
  | { kind: 'restore' }
  | { kind: 'theme'; background: string; dark: boolean }
  | { kind: 'title'; text: string }
  /** 新版已经下载并核对好，请换上它再重新打开。 */
  | { kind: 'update' };

/** 让样式知道自己在哪种外壳里，画第一帧之前调用。 */
export function markShell(): void {
  if (nativeShell) document.documentElement.dataset.shell = nativeShell;
}

/** 菜单栏里需要界面来做的事。 */
export type ShellCommand = 'settings' | 'check-update' | 'new-region' | 'export' | 'panel-graph' | 'panel-knowledge' | 'panel-report' | 'back';

/** 没有菜单栏的系统，备份和恢复放在设置里。 */
export const noMenuBar = Boolean(tellNative);
export const onPhone = nativeShell === 'android';

interface ShellWindow {
  webkit?: { messageHandlers?: { shell?: { postMessage: (message: ShellMessage) => void } } };
}

export function tellShell(message: ShellMessage): void {
  if (tellNative) return tellNative(message);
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
    if (!document.documentElement.dataset.shell || tellNative) return;
    window.addEventListener('mousedown', press);
    return () => window.removeEventListener('mousedown', press);
  }, []);
}

const SHORTCUTS: Partial<Record<string, ShellCommand>> = {
  ',': 'settings', n: 'new-region', e: 'export', 1: 'panel-graph', 2: 'panel-knowledge', 3: 'panel-report',
};

export function useShellCommands(onCommand: (command: ShellCommand) => void): void {
  useEffect(() => {
    const listen = (event: Event) => onCommand((event as CustomEvent<ShellCommand>).detail);
    // Windows 没有菜单栏，快捷键由界面直接响应，和 Mac 的一一对应
    const shortcut = (event: KeyboardEvent) => {
      const command = nativeShell === 'windows' && event.ctrlKey && !event.shiftKey && !event.altKey && SHORTCUTS[event.key];
      if (!command) return;
      event.preventDefault();
      onCommand(command);
    };
    window.addEventListener('shell', listen);
    window.addEventListener('keydown', shortcut);
    return () => {
      window.removeEventListener('shell', listen);
      window.removeEventListener('keydown', shortcut);
    };
  }, [onCommand]);
}

/** 窗口正露着，没有最小化、也没有切到别的标签页。 */
export const windowShown = (): boolean => !document.hidden;
