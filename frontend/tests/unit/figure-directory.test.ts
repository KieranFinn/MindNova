import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { FigureRecord } from '../../src/features/interactive/state.ts';
import type { Entry } from '../../src/features/practice/model.ts';
import { example } from '../graphics.ts';

// 真实目录和请求接口在内存里打包。每条用例只返回本地合成数据，保留区域和取消检查。
const bundle = await build({
  bundle:true, write:false, platform:'node', format:'esm',
  stdin:{resolveDir:fileURLToPath(new URL('../../src/features/',import.meta.url)),
    contents:"export { FigureLibrary } from './interactive/library'; export { PracticeBook } from './practice/book';"},
});
const { FigureLibrary, PracticeBook }: {
  FigureLibrary: typeof import('../../src/features/interactive/library.ts').FigureLibrary;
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
const messages = new Map(Array.from({length:300},(_,i)=>['m'+i,'request'+i]));
const figure = (i:number,slot=16):FigureRecord => ({
  id:'figure'+i+'-'+slot, nodeId:'node', version:1, revision:1, state:{}, spec:example,
  anchors:[{messageId:'m'+i,slot,version:1}],
});

test('重读与新增只替换受影响的回答，正文、旧图和多视角共用同一份有序目录',async t=>{
  const api=directory(t,'figures'), book=new FigureLibrary('node','one');
  const pending=book.answer('m9');
  const rows=[figure(0,17),figure(0,0),figure(0,16),figure(0,8),figure(1),{...figure(9),nodeId:'foreign'}];
  api.rows=rows;
  await book.load(undefined,messages);
  const original=book.answer('m0');
  const plain=book.answer('m9');
  assert.ok(plain.known && !plain.entries.length && !book.answer('missing').known);
  assert.notEqual(plain,pending);
  assert.deepEqual(original.entries.map(e=>e.slot),[0,8,16,17]);
  assert.equal(book.lookup('m0',0),original.entries[0].session);
  assert.equal(book.lookup('m0',16),undefined);
  api.rows=rows.slice().reverse();
  await book.load();
  assert.equal(book.answer('m0'),original);
  assert.equal(book.answer('m9'),plain);
  const before=Array.from(messages.keys(),id=>book.answer(id));
  assert.ok(book.addIllustration(figure(273),'m273',16));
  assert.deepEqual([...messages.keys()].filter((id,i)=>book.answer(id)!==before[i]),['m273']);
  api.rows=[...rows.slice(1),{...rows[0],revision:2,spec:{...example,title:'第二视角'}}];
  await book.load();
  assert.notEqual(book.answer('m0'),original);
  assert.equal(book.attached('m0')[3].session.get().record.spec.title,'第二视角');
  assert.equal(book.answer('m273'),plain);
  assert.equal(book.answer('m1'),before[1]);
});

test('超过 20 个锚点才启用占位，删回阈值、读取失败和恢复都更新对应快照',async t=>{
  const api=directory(t,'figures'), book=new FigureLibrary('node','one');
  api.rows=Array.from({length:20},(_,i)=>figure(i));
  await book.load(undefined,messages);
  const first=book.answer('m0'), untouched=book.answer('m99');
  assert.equal(first.virtual,false);
  assert.ok(book.addIllustration(figure(20),'m20',16));
  assert.equal(book.answer('m0').virtual,true);
  assert.equal(book.answer('m0').entries,first.entries);
  assert.equal(book.answer('m99'),untouched);
  await book.load();
  assert.equal(book.answer('m0').virtual,false);
  assert.deepEqual(book.attached('m20'),[]);
  api.error=true;
  await book.load();
  for (const id of ['m0','m99','missing']) assert.equal(book.answer(id).error,'读取失败');
  assert.equal(book.answer('m0').entries,first.entries);
  api.error=false;
  await book.load();
  for (const id of ['m0','m99','missing']) assert.equal(book.answer(id).error,undefined);
});

test('新增图解和关闭会撤销旧读取，较迟的回执不能覆盖新图或别的节点',async t=>{
  const api=directory(t,'figures'), book=new FigureLibrary('node','one');
  await book.load(undefined,messages);
  let finish=()=>{};
  api.wait=new Promise<void>(resolve=>{finish=resolve;});
  const pending=book.load();
  assert.equal(book.addIllustration({...figure(3),nodeId:'other'},'m3',16),false);
  assert.equal(book.addIllustration(figure(2),'m3',16),false);
  assert.equal(book.addIllustration(figure(600),'m600',16),false);
  assert.ok(book.addIllustration(figure(3),'m3',16));
  const closing=book.load();
  book.close();
  finish();
  await Promise.all([pending,closing]);
  assert.equal(book.attached('m3')[0].session.get().record.id,'figure3-16');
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
