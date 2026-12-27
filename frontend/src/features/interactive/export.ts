import { downloadFigure } from '../../shared/shell';
import { readTheme } from '../../shared/theme';
import { definition, startingState, validateSpec, type FigureRecord, type FigureState } from './state';

export async function exportFigure(record: FigureRecord, value: FigureState) {
  const spec = validateSpec(record.spec);
  if (!spec || !Number.isSafeInteger(record.version) || record.version < 1) throw new Error('图示说明已失效。');
  const module = spec.kind === 'scene' ? await import('virtual:mindnova-file-scene') : await import('virtual:mindnova-file-plots');
  const { css, js, jsHash, cssHash } = module.default;
  const state = startingState(spec, value);
  const body = JSON.stringify({ version: record.version, spec, state })
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const policy = "default-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; "
    + "connect-src 'none'; img-src data:; script-src-attr 'none'; style-src-attr 'none'; "
    + "script-src 'sha256-" + jsHash + "'; style-src 'sha256-" + cssHash + "'"
    + "; worker-src 'none'";
  const html = '<!doctype html><html lang="zh-CN" data-theme="' + readTheme() + '"><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="' + policy + '">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
    + '<meta name="referrer" content="no-referrer"><title>MindNova 交互图示</title>'
    + '<link rel="icon" href="data:,"><style>' + css + '</style></head><body>'
    + '<main class="figure-body"></main><noscript>独立图示需要启用 JavaScript。</noscript>'
    + '<script type="application/json" id="data">' + body + '</script><script>' + js + '</script></body></html>';
  const title = (spec.title ?? definition(spec).title).replace(/[^\p{L}\p{M}\p{N} ._()（）-]/gu, '-');
  downloadFigure('MindNova ' + [...title].slice(0, 45).join('').trim() + ' v' + record.version + '.html', html);
}
