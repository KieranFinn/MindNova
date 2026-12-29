import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';
import postcss from 'postcss';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const prefix = 'virtual:mindnova-file-';
const stylePrefix = 'virtual:mindnova-style-';
const groups = {
  base: ['src/styles/tokens.css','scripts/standalone-base.css'],
  frame: ['scripts/standalone.css'],
  figure: ['src/styles/interactive.css','scripts/standalone-figure.css','src/styles/lessonTranscript.css'],
  practice: ['src/features/practice/practice.css','scripts/standalone-practice.css'],
  journey: ['scripts/standalone-journey.css'],
};
const parser = 'virtual:mindnova-page-parser';
const parserEntry = '/src/features/interactive/html/prepare.worker.ts';
const pageStyles = ['base', 'frame'];
const figureStyles = [...pageStyles, 'figure'];
const families = {
  scene: { styles: figureStyles, entry: renderer('scene', 'createScene'), onlyScene: true, pack: true },
  plots: { styles: figureStyles, entry: renderer('plots', 'createPlot'), pack: true },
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
/** 独立文件固定主题。内联不随主题变化的尺寸，保留 CSS 以及画布实际读取的颜色。 */
async function compactSheets() {
  const rules = new Map();
  const constants = new Map();
  const used = new Set(['side','ink','muted','line','accent','figure-second','figure-warm','danger'].map(k => '--'+k));
  for (const [group, files] of Object.entries(groups)) {
    const source = await Promise.all(files.map(name => readFile(join(root,name), 'utf8')));
    const css = postcss.parse(source.join('\n'));
    css.walkAtRules('property', rule => { rule.remove(); });
    css.walkDecls(d => {
      if (d.parent.selector === ':root' && /^--(?:[sfrzt]-|touch$|measure$)/.test(d.prop)) {
        constants.set(d.prop,d.value);
        d.remove();
      }
      for (const m of d.value.matchAll(/var\(\s*(--[\w-]+)/g)) used.add(m[1]);
    });
    rules.set(group,css);
  }
  return new Map(await Promise.all([...rules].map(async ([name,css]) => {
    css.walkDecls(d => {
      if (d.prop.startsWith('--') && !used.has(d.prop)) d.remove();
      else d.value = d.value.replace(/var\((--[\w-]+)\)/g, (original,key) => constants.get(key) ?? original);
    });
    const result = await transform(css.toString(),{loader:'css',charset:'utf8',minify:true});
    return [name,result.code.trim()];
  })));
}
function sheet(name, watch, cache) {
  // 各组共享变量表，每个使用方监听所有声明，保证摘要和内容同步。
  if (!cache.has('rules')) {
    Object.values(groups).flat().forEach(path => watch(join(root,path)));
    cache.set('rules',compactSheets());
  }
  return cache.get('rules').then(sheets => sheets.get(name));
}
/** 构建时仅压缩固定的单图播放器，案例 JSON 不进入脚本。引导和解压结果分别受 CSP 摘要约束。 */
function packPlayer(source) {
  const payload = gzipSync(source, { level: 9 }).toString('base64');
  return `(async()=>{try{
    const bytes=Uint8Array.from(atob('${payload}'),c=>c.charCodeAt(0));
    const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const script=document.createElement('script');
    script.textContent=await new Response(stream).text();
    document.body.append(script);
  }catch{
    document.querySelector('main').textContent='无法解压图解播放器。请用新版 Safari、Chrome 或 Firefox 离线打开。';
  }})();`;
}
async function runtime({ styles, entry, onlyScene = false, pack = false }, watch, cache) {
  const shared = cache ?? new Map();
  const css = (await Promise.all(styles.map(name => sheet(name, watch, shared)))).join('');
  if (/<\/style|@import\b|url\s*\(/i.test(css)) throw new Error('单文件图示样式必须独立且无外链');
  const js = singleFile(await build({
    ...options, target: 'es2022', define: { 'import.meta.mindnovaSceneOnly': String(onlyScene) },
    stdin: { resolveDir: root, loader: 'ts', contents: entry },
  }), watch).replace(/<\/script/gi, '<\\/script').trimEnd();
  const script = pack ? packPlayer(js) : js;
  const body = { js: script, cssHash: digest(css), jsHash: digest(script), ...(pack && { playerHash: digest(js) }) };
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
