import { tellShell } from './shell.ts';
import { preferences } from './preferences.ts';
import { calm, timing } from './motion.ts';

export const THEMES = [
  { id: 'light', label: '明亮' },
  { id: 'archive', label: '档案' },
  { id: 'workshop', label: '工坊' },
  { id: 'hologram', label: '全息' },
] as const;

export type ThemeId = (typeof THEMES)[number]['id'];
export const APPEARANCES = [{ id:'system', label:'跟随系统' }, ...THEMES] as const;
type Appearance = (typeof APPEARANCES)[number]['id'];

const KEY = 'deep_mind_hybrid_theme';

export function readAppearance(): Appearance {
  const saved = preferences.getItem(KEY);
  return APPEARANCES.find(theme => theme.id === saved)?.id ?? 'system';
}

const scheme = () => typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined;
export const resolveTheme = (choice: Appearance, dark: boolean): ThemeId =>
  choice === 'system' ? dark ? 'workshop' : 'light' : choice;
export const readTheme = () => resolveTheme(readAppearance(), !!scheme()?.matches);
const isDark = (value: string) => value === 'workshop' || value === 'hologram';
let shifting: ReturnType<typeof setTimeout> | undefined;
let detach: (() => void) | undefined;

/** 只有人主动选择才存偏好。系统切换、启动和离线导出只使用解析出的实际配色。 */
export function applyTheme(choice: Appearance = readAppearance(), save = true) {
  detach?.();
  detach = undefined;
  if (save) preferences.setItem(KEY, choice);
  const media = choice === 'system' && scheme();
  if (media) {
    const update = () => paint(resolveTheme(choice, media.matches), true);
    media.addEventListener('change', update);
    detach = () => media.removeEventListener('change', update);
    update();
  } else paint(resolveTheme(choice, false), choice === 'system');
}

function paint(theme: ThemeId, system: boolean) {
  const { dataset } = document.documentElement;
  // 第一次上色不过渡，应用一打开就是对的颜色
  if (dataset.theme && dataset.theme !== theme) {
    clearTimeout(shifting);
    const blend = !calm() && isDark(dataset.theme) === isDark(theme);
    dataset.shifting = blend ? 'blend' : 'swap';
    shifting = setTimeout(() => { delete dataset.shifting; }, (blend ? timing.move : 0) + 40);
  }
  dataset.theme = theme;
  // 窗口边框和打开瞬间的底色也跟着换
  const style = getComputedStyle(document.documentElement);
  tellShell({ kind: 'theme', background: style.getPropertyValue('--window-side').trim(), dark: style.colorScheme === 'dark', system });
}

/** 同时覆盖手动换色和外壳的系统外观变化。 */
export function watchTheme(notify:(theme:ThemeId)=>void) {
  const root=document.documentElement;
  const changed=()=>notify(THEMES.find(t=>t.id===root.dataset.theme)?.id ?? readTheme());
  changed();
  const observer=new MutationObserver(changed);
  observer.observe(root,{attributes:true,attributeFilter:['data-theme']});
  return ()=>observer.disconnect();
}
