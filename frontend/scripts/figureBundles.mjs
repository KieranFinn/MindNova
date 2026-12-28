import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const prefix = 'virtual:mindnova-file-';
const stylePrefix = 'virtual:mindnova-style-';
const groups = {
  base: ['src/styles/tokens.css','scripts/standalone-base.css'],
  frame: ['scripts/standalone.css'],
  figure: ['src/styles/interactive.css','scripts/standalone-figure.css'],
  practice: ['src/features/practice/practice.css','scripts/standalone-practice.css'],
  journey: ['scripts/standalone-journey.css'],
};
const parser = 'virtual:mindnova-page-parser';
const parserEntry = '/src/features/interactive/html/prepare.worker.ts';
const pageStyles = ['base', 'frame'];
const figureStyles = [...pageStyles, 'figure'];
const families = {
  scene: { styles: figureStyles, entry: renderer('scene', 'createScene') },
  plots: { styles: figureStyles, entry: renderer('plots', 'createPlot') },
  practice: { styles: ['base', 'practice'], entry: "import './scripts/standalone-practice.ts';" },
  journey: { styles: [...figureStyles, 'journey'], entry: journey(true) },
  'journey-text': { styles: [...pageStyles, 'journey'], entry: journey(false) },
};
const digest = code => createHash('sha256').update(code, 'utf8').digest('base64');
const options = {
  write: false, minify: true, bundle: true, target: 'es2020', format: 'iife',
  platform: 'browser', legalComments: 'none', charset: 'utf8', metafile: true,
};
function singleFile(result, watch) {
  const outputs = Object.values(result.metafile.outputs);
  if (result.outputFiles.length !== 1 || outputs.some(out => out.imports.length)) {
    throw new Error('独立脚本包含未内联的资源');
  }
  for (const filename of Object.keys(result.metafile.inputs)) {
    if (!filename.startsWith('<') && !filename.startsWith('bundled:')) watch(filename.replace(/\?raw$/, ''));
  }
  return result.outputFiles[0].text;
}
function renderer(folder, name) {
  return "import { boot } from './scripts/standalone.ts'; "
    + `import { ${name} } from './src/features/interactive/${folder}'; boot(${name});`;
}
function journey(illustrated) {
  const base = "import { bootJourney } from './scripts/standalone-journey.ts';";
  if (!illustrated) return base + "bootJourney();";
  return base
    + "import { bootScene } from './scripts/standalone.ts';"
    + "import { createScene } from './src/features/interactive/scene';"
    + "import { createPlot } from './src/features/interactive/plots';"
    + "bootJourney((parent, data) => bootScene(parent, data.spec.kind === 'scene' ? createScene : createPlot, data));";
}
async function minifyStyle(files) {
  const source = await Promise.all(files.map(path => readFile(path, 'utf8')));
  return (await transform(source.join('\n'), { loader: 'css', charset: 'utf8', minify: true })).code.trim();
}
function sheet(name, watch, cache) {
  const files = groups[name].map(path => join(root, path));
  // 每个使用方都要监听原文件，让内联内容和摘要在同一次重建中更新。
  files.forEach(watch);
  if (!cache) return minifyStyle(files);
  if (!cache.has(name)) cache.set(name, minifyStyle(files));
  return cache.get(name);
}
async function runtime({ styles, entry }, watch, cache) {
  const css = (await Promise.all(styles.map(name => sheet(name, watch, cache)))).join('');
  if (/<\/style|@import\b|url\s*\(/i.test(css)) throw new Error('单文件图示样式必须独立且无外链');
  const js = singleFile(await build({
    ...options, stdin: { resolveDir: root, loader: 'ts', contents: entry },
  }), watch).replace(/<\/script/gi, '<\\/script').trimEnd();
  const body = { js, cssHash: digest(css), jsHash: digest(js) };
  if (!cache) return 'export default ' + JSON.stringify({ css, ...body });
  // 打包时只复用静态文本。导出的 HTML 仍内联原顺序的完整样式，摘要由同一份内容计算。
  const imports = styles.map(name => `import ${name} from '${stylePrefix}${name}';`).join('\n');
  return `${imports}\nexport default {css:${styles.join('+')},...${JSON.stringify(body)}}`;
}

/** 同一份无外部依赖的模块既能在 blob 工作线程运行，也能作为应用内受信模块导入。 */
async function pageParser(watch) {
  const result = await build({
    ...options, format: 'esm', entryPoints: [join(root, parserEntry)],
    plugins: [{ name: 'inline-page-resources', setup(builder) {
      builder.onLoad({ filter: /\.(js|css)$/ }, async file => {
        if (file.suffix === '?raw') return { contents: await readFile(file.path, 'utf8'), loader: 'text' };
      });
    } }],
  });
  return singleFile(result, watch);
}

/** 导出用和应用同一份渲染代码，只内联所需的一组，Vite 异步拆包。 */
export function figureBundles() {
  let bundle = false;
  const sheets = new Map();
  return {
    name: 'mindnova-figures',
    configResolved(config) { bundle = config.command === 'build'; },
    buildStart() { sheets.clear(); },
    resolveId(id) {
      if (id === parser) return '\0' + id;
      if (bundle && id.startsWith(stylePrefix) && Object.hasOwn(groups, id.slice(stylePrefix.length))) return '\0' + id;
      if (id.startsWith(prefix) && Object.hasOwn(families, id.slice(prefix.length))) return '\0' + id;
    },
    async load(id) {
      const watch = path => this.addWatchFile(resolve(path));
      if (id === '\0' + parser) {
        if (!bundle) return 'export default ' + JSON.stringify(parserEntry);
        const ref = this.emitFile({type:'asset', name:'page-parser.js', source:await pageParser(watch)});
        return 'export default import.meta.ROLLUP_FILE_URL_' + ref;
      }
      if (bundle && id.startsWith('\0' + stylePrefix)) {
        const css = await sheet(id.slice(stylePrefix.length + 1), watch, sheets);
        return 'export default ' + JSON.stringify(css);
      }
      if (id.startsWith('\0' + prefix)) return runtime(families[id.slice(prefix.length + 1)], watch, bundle ? sheets : undefined);
    },
  };
}
