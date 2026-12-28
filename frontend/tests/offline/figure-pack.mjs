/** 在 frontend 执行 node tests/offline/figure-pack.mjs。只构建、读取临时目录下的独立文件资源。 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';
import { figureBundles } from '../../scripts/figureBundles.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = await mkdtemp(join(process.env.MINDNOVA_RECORD_DIR || tmpdir(), 'figure-pack-'));
const families = ['scene', 'plots', 'practice', 'journey', 'journey-text'];
const input = Object.fromEntries(families.map(name => [name, 'virtual:mindnova-file-' + name]));
const dev = figureBundles();
dev.addWatchFile = () => {};
try {
  const { output } = await build({
    root, configFile:false, publicDir:false, logLevel:'silent', plugins:[figureBundles()],
    build:{ write:false, rollupOptions:{ input, preserveEntrySignatures:'strict' } },
  });
  await writeFile(join(dir,'package.json'),'{"type":"module"}');
  const chunks = new Map(output.map(file=>[file.fileName,file]));
  for (const file of output) {
    assert.equal(file.type,'chunk');
    assert.match(file.fileName,/^assets\/[\w.-]+\.js$/);
    assert.deepEqual(file.dynamicImports,[]);
    assert.ok(file.imports.every(path=>chunks.has(path)));
  }
  await mkdir(join(dir,'assets'));
  for (const file of output) await writeFile(join(dir,file.fileName),file.code);

  const parts = {};
  let original=0;
  for (const name of families) {
    const entry = output.find(file=>file.isEntry && file.name===name);
    assert.ok(entry);
    const { default:runtime } = await import(pathToFileURL(join(dir,entry.fileName)).href);
    const expected=JSON.parse((await dev.load(dev.resolveId(input[name]))).slice('export default '.length));
    assert.deepEqual(runtime,expected);
    for (const key of ['css','js']) {
      original+=Buffer.byteLength(runtime[key]);
      assert.equal(runtime[key+'Hash'],createHash('sha256').update(runtime[key]).digest('base64'));
    }
    assert.doesNotMatch(runtime.css,/<\/style|@import\b|url\s*\(/i);
    assert.doesNotMatch(runtime.js,/<\/script/i);
    parts[name]=new Set(entry.imports);
  }
  // 文字版本和练习不能拉入绘图专用资源。
  const sharedBy = (...names) => output.some(file =>
    families.every(name => parts[name].has(file.fileName) === names.includes(name)));
  assert.ok(sharedBy(...families));
  assert.ok(sharedBy('scene','plots','journey'));
  assert.ok(sharedBy('journey','journey-text'));
  const packed=output.reduce((n,file)=>n+Buffer.byteLength(file.code),0);
  assert.ok(packed<original);
  console.log('五组运行时代码、样式及摘要一致。去重前正文',original,'字节，含模块的实际体积',packed,'字节。');
} finally {
  await rm(dir,{recursive:true,force:true});
}
