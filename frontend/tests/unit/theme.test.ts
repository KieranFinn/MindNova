import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { THEMES, resolveTheme, readAppearance } from '../../src/shared/theme.ts';

const css = readFileSync(new URL('../../src/styles/tokens.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function tokens(theme: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const names = selector.split(',').map((name) => name.trim());
    if (!names.includes(':root') && !names.includes(`[data-theme="${theme}"]`)) continue;
    for (const [, name, value] of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) result.set(name, value.trim());
  }
  return result;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const PAIRS: Array<[text: string, backgrounds: string[]]> = [
  ['ink', ['bg', 'side', 'card', 'soft', 'bubble', 'accent-soft', 'mark']],
  ['ink-soft', ['bg', 'side', 'card', 'soft', 'bubble']],
  ['muted', ['bg', 'side', 'card', 'soft', 'bubble']],
  ['accent', ['bg', 'side', 'card', 'soft', 'bubble', 'accent-soft']],
  ['drift', ['bg', 'card']],
  ['on-accent', ['accent', 'accent-hover']],
  ['danger', ['bg', 'side', 'card', 'danger-soft']],
  ['on-danger', ['danger']],
  ['warn', ['warn-soft', 'bg', 'card']],
  ...['ink', 'comment', 'keyword', 'string', 'number', 'title'].map((name): [string, string[]] => [`code-${name}`, ['code-bg']]),
];

test('跟随系统默认匹配深浅色，固定主题不受系统切换影响', () => {
  assert.equal(readAppearance(),'system');
  assert.equal(resolveTheme('system',true),'workshop');
  assert.equal(resolveTheme('system',false),'light');
  for (const {id} of THEMES) assert.equal(resolveTheme(id,true),resolveTheme(id,false));
  for (const id of ['workshop','hologram']) {
    const t = tokens(id);
    assert.ok(luminance(t.get('raised')!) > luminance(t.get('soft')!));
    assert.ok(contrast(t.get('accent')!,t.get('raised')!) >= 4.5);
  }
});

for (const { id, label } of THEMES) {
  test(`主题「${label}」的文字都看得清（对比度至少 4.5）`, () => {
    const values = tokens(id);
    for (const [text, backgrounds] of PAIRS) {
      for (const background of backgrounds) {
        const ratio = contrast(values.get(text)!, values.get(background)!);
        assert.ok(ratio >= 4.5, `${text} 在 ${background} 上只有 ${ratio.toFixed(2)}`);
      }
    }
  });
}

test('每个主题都给齐了同一组颜色', () => {
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const own = (theme: string) => new Set(blocks
    .filter(([, selector]) => selector.includes(`[data-theme="${theme}"]`))
    .flatMap(([, , body]) => [...body.matchAll(/--([\w-]+):/g)].map(([, name]) => name)));
  const expected = own('light');
  for (const { id } of THEMES) {
    assert.deepEqual([...expected].filter((name) => !own(id).has(name)), [], id);
  }
});

test('外壳取得目标主题的十六进制颜色，切换过程中不会拿到中间帧', () => {
  for (const { id } of THEMES) {
    const values = tokens(id);
    assert.match(values.get('window-side')!, /^#[a-f0-9]{6}$/i);
    assert.equal(values.get('window-side'), values.get('side'));
  }
});
