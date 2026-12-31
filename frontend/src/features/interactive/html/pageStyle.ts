import tokens from '../../../styles/tokens.css?raw';
import type { ThemeId } from '../../../shared/theme';

/** 只从打包的本地静态资源抽取页面所需的设计变量。保持自定义协议页完全自包含。 */
const palette = new Set([
  'bg', 'side', 'card', 'soft', 'bubble', 'line', 'line-strong', 'ink', 'ink-soft', 'muted',
  'accent', 'on-accent', 'accent-soft', 'accent-hover', 'figure-second', 'figure-warm',
  'code-bg', 'code-ink', 'code-comment', 'code-keyword', 'code-string', 'code-number', 'code-title',
  'danger', 'danger-soft', 'on-danger', 'warn', 'warn-soft', 'mark', 'shadow', 'scrim',
]);
const typography = new Set(['font-ui', 'font-mono', 'f-12', 'f-13', 'f-15', 'f-18', 'r-6', 'r-10', 'r-16']);
const spacing = new Set(['s-2','z-under','z-popover','s-4','s-8','s-12','s-16','s-24','s-32']);
function extract(text:string, allowed: Set<string>) {
  let css = '';
  for (const [, name, value] of text.matchAll(/--([\w-]+)\s*:\s*([^;{}]+);/g)) {
    if (allowed.has(name)) css += '--mn-' + name + ':' + value.trim() + '!important;';
  }
  return css;
}
const input = tokens.replace(/\/\*[\s\S]*?\*\//g,'');
for (const name of ['studio-shadow','studio-glow','studio-depth','studio-scale']) spacing.add(name);
export const diagramSpacing = ':root[data-mn-theme]{' + extract(input, spacing) + '}';
let styles = ':root[data-mn-theme]{' + extract(input, typography) + '}';
const names = new Set<string>();
for (const [, name, body] of input.matchAll(/\[data-theme="([\w-]+)"\]\s*\{([^}]+)\}/g)) {
  const scheme = body.match(/color-scheme:\s*(light|dark)\b/)?.[1];
  if (!scheme) continue;
  names.add(name);
  styles += ':root[data-mn-theme="' + name + '"]{color-scheme:' + scheme + '!important;'
    + extract(body, palette) + '}';
}

export function initialTheme(theme: ThemeId) {
  return names.has(theme) ? theme : 'light';
}

export const pageStyle = styles
  + ':where(html){font:var(--mn-f-15)/1.55 var(--mn-font-ui);background:var(--mn-bg);color:var(--mn-ink);accent-color:var(--mn-accent)}'
  + ':root[data-mn-theme] :where(body,button,input,select,textarea){color-scheme:inherit!important}'
  + ':where(button,input,select,textarea){font:inherit}'
  + ':where(pre,code,kbd,samp){font-family:var(--mn-font-mono)}'
  + ':where(svg:not([fill])){fill:currentColor}'
  + ':where(pre){background:var(--mn-code-bg);color:var(--mn-code-ink);border-radius:var(--mn-r-10);overflow:auto}'
  + ':where(a){color:var(--mn-accent)}'
  + ':where(img,svg,video,canvas){max-width:100%}'
  + ':where(button,summary,input[type=button],input[type=submit]){cursor:pointer}'
  + ':where(:focus-visible){outline-color:var(--mn-accent)}'
  + '::selection{background:var(--mn-mark);color:var(--mn-ink)}'
  + ':root[data-mn-paused],:root[data-mn-paused] *,:root[data-mn-paused] *::before,:root[data-mn-paused] *::after{animation-play-state:paused!important}'
  // 保留 animationend、transitionend 信号，以免依赖它们的翻页或答题流程卡在中间。
  + '@media(prefers-reduced-motion:reduce){:root[data-mn-theme],:root[data-mn-theme] *,:root[data-mn-theme] *::before,:root[data-mn-theme] *::after{'
  + 'animation-duration:.001ms!important;animation-delay:0s!important;animation-iteration-count:1!important;'
  + 'transition-duration:.001ms!important;transition-delay:0s!important;scroll-behavior:auto!important}}';
