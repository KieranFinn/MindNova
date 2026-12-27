import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const prefix = 'virtual:mindnova-file-';
const families = { scene: 'createScene', plots: 'createPlot' };
const digest = code => createHash('sha256').update(code, 'utf8').digest('base64');
const options = {
  write: false, minify: true, bundle: true, target: 'es2020', format: 'iife',
  platform: 'browser', legalComments: 'none', charset: 'utf8', metafile: true,
};
function script(result, watch) {
  const outputs = Object.values(result.metafile.outputs);
  if (result.outputFiles.length !== 1 || outputs.some(out => out.imports.length)) {
    throw new Error('单文件图示包含未内联的资源');
  }
  for (const filename of Object.keys(result.metafile.inputs)) {
    if (!filename.startsWith('<') && !filename.startsWith('bundled:')) watch(filename);
  }
  return result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').trimEnd();
}
async function runtime(family, watch) {
  const styles = ['src/styles/tokens.css', 'src/styles/interactive.css', 'scripts/standalone.css'];
  const files = await Promise.all(styles.map(path => {
    const file = join(root, path);
    watch(file);
    return readFile(file, 'utf8');
  }));
  const css = (await transform(files.join('\n'), { loader: 'css', charset: 'utf8', minify: true })).code.trim();
  if (/<\/style|@import\b|url\s*\(/i.test(css)) throw new Error('单文件图示样式必须独立且无外链');
  const js = script(await build({
    ...options,
    stdin: {
      resolveDir: root, loader: 'ts',
      contents: "import { boot } from './scripts/standalone.ts'; import { " + families[family]
        + " } from './src/features/interactive/" + family + "'; "
        + "boot(" + families[family] + ");",
    },
  }), watch);
  return { css, js, cssHash: digest(css), jsHash: digest(js) };
}

/** 导出用和应用同一份渲染代码，只内联所需的一组，Vite 异步拆包。 */
export function figureBundles() {
  return {
    name: 'mindnova-figures',
    resolveId(id) {
      if (id.startsWith(prefix) && Object.hasOwn(families, id.slice(prefix.length))) return '\0' + id;
    },
    async load(id) {
      const watch = path => this.addWatchFile(resolve(path));
      if (id.startsWith('\0' + prefix)) return 'export default ' + JSON.stringify(await runtime(id.slice(prefix.length + 1), watch));
    },
  };
}
