import { downloadFigure } from '../../shared/shell';
import { readTheme } from '../../shared/theme';

import { offlineDocument, type Runtime, type OfflineKind } from './offlineDocument';

export function offlineFile(name:string, kind:OfflineKind, data:unknown, bundle:Runtime) {
  const html = offlineDocument(readTheme(), kind, data, bundle);
  if (kind === 'journey' && new TextEncoder().encode(html).length > 1_048_576) {
    throw Error('超过本机 1 MiB 单文件上限。请减少章节或移除部分图解后再导出。');
  }
  const title = name.replace(/[^\p{L}\p{M}\p{N} ._()（）-]/gu, '-');
  downloadFigure('MindNova ' + [...title].slice(0,51).join('').trim() + '.html',html);
}
