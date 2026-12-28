import { offlineFile } from './offlineFile';
import { definition, startingState, validateSpec, type FigureRecord, type FigureState } from './state';

export async function exportFigure(record: FigureRecord, value: FigureState) {
  const spec = validateSpec(record.spec);
  if (!spec || !Number.isSafeInteger(record.version) || record.version < 1) throw new Error('图示说明已失效。');
  const module = spec.kind === 'scene' ? await import('virtual:mindnova-file-scene') : await import('virtual:mindnova-file-plots');
  const state = startingState(spec, value);
  const title = (spec.title ?? definition(spec).title);
  offlineFile([...title].slice(0,45).join('') + ' v' + record.version,'figure',{ version:record.version,spec,state },module.default);
}
