import { useEffect } from 'react';
import { isComposingKey } from './keyboard.ts';
import { androidDocument, nativeShell, packagedDocument, send, tellNative } from './transport.ts';

/**
 * 和应用外壳打交道的唯一地方。另一头：Mac 是 desktop/Sources/MainWindow.swift，
 * Windows 是 windows/MainForm.cs，安卓是 android 里的 MainActivity.kt。
 * 开发时在浏览器里打开没有外壳，这里就什么都不做。
 */
type ShellMessage =
  | { kind: 'companion'; state: import('../features/companion/window').CompanionState | null }
  | { kind: 'drag' }
  | { kind: 'saveInteractive'; name: string; text: string }
  | { kind: 'backup' }
  | { kind: 'leave' }
  | { kind: 'restore' }
  | { kind: 'theme'; background: string; dark: boolean; system: boolean }
  | { kind: 'title'; text: string }
  /** 新版已经下载并核对好，请换上它再重新打开。 */
  | { kind: 'update' };

/** 让样式知道自己在哪种外壳里，画第一帧之前调用。 */
export function markShell(): void {
  if (nativeShell) document.documentElement.dataset.shell = nativeShell;
}

/** 菜单栏里需要界面来做的事。 */
export type ShellCommand = 'settings' | 'check-update' | 'new-region' | 'export' | 'panel-graph' | 'panel-knowledge' | 'panel-report' | 'back'
  | 'find' | 'search' | 'focus-composer';

/** 没有菜单栏的系统，备份和恢复放在设置里。 */
export const noMenuBar = Boolean(tellNative);
export const onPhone = nativeShell === 'android';
export const androidVersion = () => onPhone ? document.documentElement.dataset.androidVersion : undefined;
export const canBackup = () => window === window.top && (noMenuBar || window.location.protocol === 'dmq:');

/** 只有原生端确实将整库副本写入所选位置才返回 true。网页看不到备份正文或目标路径。 */
export async function backupToFile(signal: AbortSignal): Promise<boolean> {
  if (!canBackup()) throw new Error('请在应用里导出备份。');
  const response = await send('/_inline/backup', { method: 'POST', signal });
  if (response.status === 204) return false;
  if (response.status !== 200 || (await response.text()) !== 'saved') {
    throw new Error('没有确认备份已保存。请检查可用空间和文件权限，换个位置重试。');
  }
  return true;
}
export const inMacPreview = () => typeof document !== 'undefined' && document.documentElement.dataset.preview === 'true';
const inMacWindow = () => typeof document !== 'undefined' && document.documentElement.dataset.shell === 'window';
/** 主窗口载入前已标记外壳。全屏切换不改变模型策略，独立预览仍可跑隔离样例。 */
export const realModelOnly = androidDocument ||
  (typeof document !== 'undefined' && document.documentElement.dataset.realModelOnly === 'true');
export const canReadResearch = () => inMacWindow() || packagedDocument;

/** 只在打开外观设置时向 Mac 主窗口取字体族名称，绝不传给模型。 */
export async function macFontFamilies() {
  // 原生全屏会切换 data-shell。信任边界取主文档及其令牌，与标题栏状态无关。
  if (window.location.protocol !== 'dmq:' || window !== window.top) return [];
  const response=await send('/_inline/font-families');
  if (!response.ok) throw new Error('无法读取 Mac 字体列表');
  const rows:{name:string;title:string}[]=await response.json();
  return rows.sort((a,b)=>a.title.localeCompare(b.title,'zh-CN'));
}

/** 只让受信任的 Android 主文档调起文件选择器。内嵌网页没有文件权限。 */
export async function pickResearchFile(signal: AbortSignal): Promise<File | null> {
  if (!androidDocument) throw new Error('当前窗口无法打开文件。');
  const response = await send('/_inline/research-file', { method: 'POST', signal });
  if (response.status === 204) return null;
  if (!response.ok) throw new Error('请选择 512 KiB 以内、使用 UTF-8 编码的 JSON 文件。');
  const { name, text } = await response.json();
  if (typeof name !== 'string' || typeof text !== 'string') throw new Error('未读到完整文件。');
  return new File([text], name, { type: 'application/json' });
}

export function tellShell(message: ShellMessage): void {
  if (tellNative) return tellNative(message);
  if (window.location.protocol === 'dmq:' && window === window.top) {
    document.dispatchEvent(new CustomEvent('mindnova:host', { detail: JSON.stringify(message) }));
  }
}

/** 按住这几块的空白处可以拖动窗口，双击放大，和系统的标题栏一样。 */
const TITLE_BAR = '.brand-row, .conversation-header, .tools-header';
const CONTROLS = 'button, a, input, textarea, select, .companion';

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

const FIND: Partial<Record<string, ShellCommand>> = { f:'find', k:'search', l:'focus-composer' };

export function useShellCommands(onCommand: (command: ShellCommand) => void): void {
  useEffect(() => {
    const listen = (event: Event) => onCommand((event as CustomEvent<ShellCommand>).detail);
    // Windows 没有菜单栏，快捷键由界面直接响应，和 Mac 的一一对应
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.shiftKey || event.altKey || event.metaKey === event.ctrlKey ||
          event.repeat || isComposingKey(event)) return;
      const command = FIND[event.key.toLowerCase()] ?? (nativeShell === 'windows' && event.ctrlKey && SHORTCUTS[event.key]);
      if (!command) return;
      if (event.target instanceof Element && event.target.closest('dialog:modal') && !event.target.closest('.message-search')) return;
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

/** 文件由本机可信渲染器生成，保存目的地必须由用户选择。 */
export function downloadFigure(name: string, text: string) {
  if (tellNative) return tellNative({ kind: 'save', format: 'html', name, text });
  if (window.location.protocol === 'dmq:') return tellShell({ kind: 'saveInteractive', name, text });
  const anchor = document.createElement('a');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/html;charset=utf-8' }));
  try {
    anchor.download = name;
    anchor.href = url;
    anchor.hidden = true;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

/** 窗口正露着，没有最小化、也没有切到别的标签页。 */
export const windowShown = (): boolean => !document.hidden;

export function sidebarHidden(side: 'left' | 'right') {
  const panel = document.getElementById(side+'-sidebar');
  return !!panel && getComputedStyle(panel).visibility === 'hidden';
}

export const windowHidden = () => document.hidden;
