import type { CreateScene, FigureKind } from './contract';

const factories = new Map<string, Promise<CreateScene>>();
/** 通用空间画布和二维排版各加载一次。模型不能指定插件、脚本或资源地址。 */
export function loadScene(kind: FigureKind): Promise<CreateScene> {
  const family = kind === 'scene' ? 'scene' : 'plots';
  const known = factories.get(family);
  if (known) return known;
  const loaded = family === 'scene' ? import('./scene').then(m => m.createScene)
    : import('./plots').then(m => m.createPlot);
  factories.set(family, loaded);
  void loaded.catch(() => factories.delete(family));
  return loaded;
}
