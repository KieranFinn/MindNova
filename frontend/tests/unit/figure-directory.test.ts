import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Entry } from '../../src/features/practice/model.ts';

// 真实目录和请求接口在内存里打包。每条用例只返回本地合成数据，保留区域和取消检查。
const bundle = await build({
  bundle:true, write:false, platform:'node', format:'esm',
  stdin:{resolveDir:fileURLToPath(new URL('../../src/features/',import.meta.url)),
    contents:"export { StudioBook } from './interactive/library'; export { PracticeBook } from './practice/book';"},
});
const { StudioBook, PracticeBook }: {
  StudioBook: typeof import('../../src/features/interactive/library.ts').StudioBook;
  PracticeBook: typeof import('../../src/features/practice/book.ts').PracticeBook;
} = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));

function directory(t:TestContext, path:string) {
  const fixture = { rows:[] as unknown[], error:false, wait:Promise.resolve(), calls:[] as string[] };
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit) => {
    fixture.calls.push(init.method + ' ' + url);
    const reply = fixture.error ? Response.json({detail:'读取失败'},{status:409}) : Response.json(fixture.rows);
    await fixture.wait;
    return reply;
  });
  t.after(() => {
    assert.ok(fixture.calls.length);
    for (const call of fixture.calls) assert.equal(call,'GET /api/v1/nodes/node/' + path + '?regionId=one');
  });
  return fixture;
}
test('Studio 记录按回答定位，取消的旧请求不会覆盖新图',async t=>{
  const api=directory(t,'illustration-runs'),book=new StudioBook('node','one');
  const gate=Promise.withResolvers<void>();
  api.wait=gate.promise;
  const older=book.load();
  api.rows=[{messageId:'msg',id:'studio'}];
  api.wait=Promise.resolve();
  await book.load();
  gate.resolve();
  await older;
  assert.deepEqual(book.get('msg'),api.rows[0]);
  assert.equal(book.get('other'),undefined);
});

const entry=(id:string,messageId:string,sourceRevision='v1'):Entry=>({
  id,nodeId:'node',messageId,sourceRevision,number:1,title:'第一组',revision:1,
});

test('练习按回答和修订号隔离，重读、改名、删除、恢复均保持未变回答的快照',async t=>{
  const api=directory(t,'practices'), practice=new PracticeBook('node','one');
  const a=entry('a','part','one/rev'), b=entry('b','part/one','rev');
  const read=(item:Entry)=>practice.forMessage(item.messageId,item.sourceRevision);
  const blocked={...entry('x','foreign'),nodeId:'elsewhere'};
  const cold=read(a);
  api.rows=[a,b,blocked];
  await practice.load();
  const first=read(a),second=read(b);
  assert.ok(!cold.ready && first.ready && second.ready);
  assert.deepEqual(first.entries,[a]);
  assert.deepEqual(second.entries,[b]);
  assert.ok(!practice.hasMessage('foreign'));
  assert.throws(()=>practice.read(blocked),/原回答/);
  const previous=practice.read(a);
  await practice.load();
  assert.equal(read(a),first);
  assert.equal(read(b),second);
  api.rows=[{...b,title:'已核对'},a];
  await practice.load();
  assert.equal(read(a),first);
  assert.notEqual(read(b),second);
  assert.equal(read(b).entries?.[0].title,'已核对');
  const revised={...a,sourceRevision:'v2'};
  api.rows=[revised];
  await practice.load();
  assert.ok(!practice.hasMessage(b.messageId) && practice.hasMessage(a.messageId));
  assert.equal(read(a).entries,undefined);
  assert.notEqual(practice.read(revised),previous);
  api.error=true;
  await practice.load();
  assert.equal(read(b).error,'读取失败');
  assert.deepEqual(read(revised).entries,[revised]);
  api.error=false;
  api.rows=[a,b];
  await practice.load();
  assert.deepEqual(read(a).entries,[a]);
  assert.equal(read(b).error,undefined);
  assert.equal(practice.hasMessage(b.messageId),true);
});
