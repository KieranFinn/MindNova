import { tellShell } from './shell.ts';

export const THEMES = [
  { id: 'light', label: '明亮' },
  { id: 'archive', label: '档案' },
  { id: 'workshop', label: '工坊' },
  { id: 'hologram', label: '全息' },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];

const KEY = 'deep_mind_hybrid_theme';

export function readTheme(): ThemeId {
  const saved = localStorage.getItem(KEY);
  return THEMES.find((theme) => theme.id === saved)?.id ?? 'light';
}

/** 换主题时颜色慢慢过渡的时长，和 styles/motion.css 里的一致。 */
const SHIFT_MS = 420;
let shifting: ReturnType<typeof setTimeout> | undefined;

export function applyTheme(theme: ThemeId): void {
  localStorage.setItem(KEY, theme);
  const { dataset } = document.documentElement;
  // 第一次上色不过渡，应用一打开就是对的颜色
  if (dataset.theme && dataset.theme !== theme) {
    clearTimeout(shifting);
    dataset.shifting = '';
    shifting = setTimeout(() => { delete dataset.shifting; }, SHIFT_MS);
  }
  dataset.theme = theme;
  // 窗口边框和打开瞬间的底色也跟着换
  const style = getComputedStyle(document.documentElement);
  tellShell({ kind: 'theme', background: style.getPropertyValue('--side').trim(), dark: style.colorScheme === 'dark' });
}
