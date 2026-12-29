import { staticJourney, type Journey } from '../replay/sharePacket.ts';

export type Runtime = { js:string; css:string; jsHash:string; cssHash:string; playerHash?:string };
/** 独立文件只执行构建时签入的渲染器，模型内容作为不可执行的数据写入。 */
export type OfflineKind = 'figure' | 'practice' | 'journey';
export function offlineDocument(theme:string, kind:OfflineKind, data:unknown, bundle:Runtime) {
  if (!/^[a-z]{1,24}$/.test(theme)) theme = 'light';
  const {css, js, jsHash, cssHash, playerHash} = bundle;
  const scripts = [jsHash,playerHash].filter(Boolean).map(hash=>"'sha256-"+hash+"'").join(' ');
  const main = kind==='figure' ? 'figure-body' : kind === 'practice' ? 'practice-card' : 'journey';
  const subtitle = kind==='figure' ? '交互图示' : kind === 'practice' ? '练习' : '离线跟学';
  const fallback = kind === 'journey' ? staticJourney(data as Journey) : '此文件需要启用 JavaScript。';
  const body = JSON.stringify(data)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const policy = "default-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; "
    + "connect-src 'none'; img-src data:; script-src-attr 'none'; style-src-attr 'none'; "
    + "script-src " + scripts + "; style-src 'sha256-" + cssHash + "'"
    + "; worker-src 'none'";
  return '<!doctype html><html lang="zh-CN" data-theme="' + theme + '"><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="' + policy + '">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
    + '<meta name="referrer" content="no-referrer"><title>MindNova ' + subtitle + '</title>'
    + '<link rel="icon" href="data:,"><style>' + css + '</style></head><body>'
    + '<main class="' + main + '"></main><noscript>' + fallback + '</noscript>'
    + '<script type="application/json" id="data">' + body + '</script><script>' + js + '</script></body></html>';
}
