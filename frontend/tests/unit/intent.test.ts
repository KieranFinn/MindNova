import assert from 'node:assert/strict';
import test from 'node:test';
import { bindAnswer, visibleBranches, type Forecast } from '../../src/features/intent/model.ts';
import type { Preview } from '../../src/shared/api/intent.ts';
import { saveBook, readBook, clearBook, ensurePage, findPage, directions, wasRemoved, ownsSelection, forgetOldSelections, directionMark, reconnectEdits } from '../../src/features/intent/notebook.ts';
import { preferences } from '../../src/shared/preferences.ts';
import { predictions, type Part } from '../../src/features/intent/jobs.ts';
import type { ConversationNode, Message } from '../../src/shared/types';

const parent = { id:'n',regionId:'r',sources:[], title:'题目',parentId:null } as ConversationNode;
const answer = { id:'a',nodeId:'n',role:'assistant',status:'completed',seq:2,revision:'123456789abcdef0',
  content:'一段很长的原文', requestId:'r1' } as Message;
const main = bindAnswer(parent, answer, 3)!;
const none = {branches:[],completion:null,capsule:null};

test('直接和间接使用练习的回答仅进入内置预测，其他私有来源仍拦截', () => {
  for (const trace of [{studySeqs:[11,19]}, {audit:{studyLinked:true,items:[]}}]) {
    const row = {...answer, context:trace as Message['context']};
    assert.equal(bindAnswer(parent,row,3),undefined);
    assert.deepEqual(bindAnswer(parent,row,3,undefined,true)?.input,main.input);
    assert.equal(bindAnswer(parent,row,3,'原文',true)?.input.selection,'原文');
    for (const field of ['referenceIds','knowledgeIds','mergeIds']) {
      const context = {...trace,[field]:['external']} as Message['context'];
      assert.equal(bindAnswer(parent,{...answer,context},3,undefined,true),undefined);
    }
  }
});

test('绑定到实际回答版本，不接收未完成的消息、虚节点、迁移前的身份或别人的回答', () => {
  assert.ok(main);
  assert.notEqual(main.key, bindAnswer({...parent,regionId:'z'}, answer, 3)?.key);
  assert.notEqual(main.key, bindAnswer({...parent,adoptionVersion:1}, answer, 3)?.key);
  assert.notEqual(main.key, bindAnswer(parent, {...answer, revision:'2222222222222222'}, 3)?.key);
  assert.notEqual(main.key, bindAnswer(parent, answer, 4)?.key);
  assert.notEqual(main.key, bindAnswer(parent, answer, 3, '一段')?.key);
  assert.equal(bindAnswer(parent, answer, 3, ' \n\t'), undefined);
  assert.notEqual(main.key, bindAnswer({...parent, sources:[{sourceId:'f',kind:'branch', through:'m'}]}, answer, 3)?.key);
  assert.equal(bindAnswer(parent, {...answer,nodeId:'other'}, 3), undefined);
  assert.equal(bindAnswer(parent, {...answer,status:'interrupted'}, 3), undefined);
  assert.equal(bindAnswer(parent, {...answer,revision:undefined}, 3), undefined);
  assert.equal(bindAnswer({...parent, virtual:true}, answer, 3), undefined);
  assert.equal(bindAnswer({...parent, lockedBy:'merge'}, answer, 3), undefined);
  assert.equal(bindAnswer(parent, {...answer, role:'user'}, 3), undefined);
  assert.equal(bindAnswer(parent, {...answer, context:{referenceIds:['c']} as Message['context']}, 3), undefined);
  assert.doesNotMatch(JSON.stringify(main.input), /很长的原文|题目/);
});
test('同一来源已创建的方向去重，数量、顺序由模型决定', () => {
  const rows = Array.from({length:9}, (_,i)=>({title:'示例'+i,question:'观察'+i}));
  const sibling = { ...parent, id:'x', parentId:'n', sources:[{sourceId:'n',kind:'branch', through:'a'}], title:'示例３' } as ConversationNode;
  assert.deepEqual(visibleBranches(rows,main.input,[sibling]), rows.filter((_,i)=>i!==3));
  assert.deepEqual(visibleBranches(rows,main.input,[{...sibling, parentId:'other'}]), rows);
  assert.deepEqual(visibleBranches([],main.input,[]), []);
});

function lab(parallel = 1) {
  const jobs: {key:string;signal:AbortSignal;preview:Preview;finish:(data:Forecast)=>void;fail:(e?:unknown)=>void}[] = [];
  const manager = predictions(()=>{}, parallel, true);
  const visible:string[] = [];
  const run = (key:string, parts:Part[], priority=1, node=key, selection=false) => manager.run({
    key,parts,priority,node,selection,
    send:(signal,preview)=>new Promise((resolve,reject)=>jobs.push({key,signal,preview,finish:resolve,fail:reject})),
    commit:value=>visible.push(key + '-' + value.completion),
  });
  return {jobs,manager,run,visible};
}
test('同一批字段只问一次，未完成的字段仅做预览，部分失败不自动重试', async () => {
  const {manager,jobs,visible,run}=lab();
  run('a',['first','map']);
  run('a',['map']);
  assert.equal(jobs.length,1);
  jobs[0].preview({completion:'我想',complete:false});
  assert.equal(manager.lookup('a','first')?.frame?.completion,'我想');
  assert.equal(manager.lookup('a','first'),manager.lookup('a','map'));
  assert.equal(visible.length,0);
  jobs[0].finish({...none,completion:'我想验证一下？',missing:['branches']});
  await Promise.resolve();
  assert.deepEqual(visible,['a-我想验证一下？']);
  assert.equal(manager.failed('a','map'),true);
  assert.equal(manager.failed('a','first'),false);
  assert.equal(jobs.length,1);
});
test('新输入优先，取消或换来源后迟到的结果不能更新、不能缓存',async()=>{
  const {manager,jobs,visible,run}=lab();
  run('a',['chat']);
  run('b',['map'],2);
  run('c',['map','first'],0);
  assert.ok(jobs[0].signal.aborted);
  jobs[0].preview({completion:'不应出现'});
  jobs[0].finish(none);
  await Promise.resolve();
  assert.deepEqual(jobs.map(j=>j.key),['a','c']);
  assert.equal(manager.lookup('a','chat'),undefined);
  assert.equal(visible.length,0);
  jobs[1].fail();
  await Promise.resolve();
  assert.equal(manager.failed('c','map'),true);
  assert.equal(jobs.length,2);
  run('d',['first']);
  manager.clear();
  jobs[2].finish(none);
  await Promise.resolve();
  assert.ok(jobs[2].signal.aborted);
  assert.equal(visible.length,0);
});
test('有两路可用时分别归属各自来源，停止其中一个不会中止另一个',async()=>{
  const {manager,jobs,visible,run}=lab(2);
  run('a',['chat']);
  run('b',['chat']);
  assert.equal(jobs.length,2);
  manager.cancel(t=>t.node==='a');
  assert.ok(jobs[0].signal.aborted && !jobs[1].signal.aborted);
  jobs[1].finish(none);
  jobs[0].finish(none);
  await Promise.resolve();
  assert.deepEqual(visible,['b-null']);
});

test('预测只显示已知错误类别，取消和其他选区不继承失败',async()=>{
  const {manager,run,jobs}=lab();
  for (const code of ['intent_selection_mismatch','intent_budget','other']) {
    run(code,['map','first']);
    jobs.at(-1)!.fail({code,message:'服务端不应显示的报文'});
    await Promise.resolve();
    assert.equal(manager.failure(code,'first'),code==='other'?'incomplete':code);
    assert.equal(manager.failure(code,'map'),manager.failure(code,'first'));
    assert.equal(manager.failed(code,'chat'),false);
  }
  run('b',['first']);
  manager.clear();
  jobs.at(-1)!.fail({code:'intent_budget'});
  await Promise.resolve();
  assert.equal(manager.failed('b','first'),false);
});

test('稳定编号绑定选区、原文版本与草稿，换模型只清建议，删除后不能读回',()=>{
  const selected='方向\t高度\t投影\n'.repeat(610)+'最后一项';
  assert.equal(bindAnswer(parent,answer,3,selected)?.input.selection,selected);
  const live=[{title:'光源',question:'为何',index:3}];
  const rows=directions([{title:'已有',question:'重复？'},{title:'光源',question:'为何更亮？'}],['重复'],4,'job',live);
  assert.deepEqual(rows.map(r=>r.id),['job/3']);
  saveBook(parent,b=>{
    const p=ensurePage(b,answer,'m');
    b.active=p.id;
    p.rows=rows;
    p.picked=rows[0].id;
    p.edits[p.picked]={title:'我改了题目',text:'手写一半'};
    ensurePage(b,answer,'m','一段').first='选中这一段？';
    ensurePage(b,answer,'m',selected).first='如何对照最后一项？';
  });
  const book=readBook(parent);
  assert.equal(book.active,findPage(book,answer)?.id);
  assert.equal(findPage(book,answer,'一段'),undefined);
  assert.equal(findPage(book,answer,selected)?.first,'如何对照最后一项？');
  assert.equal(findPage(book,answer,selected.slice(0,-1)),undefined);
  assert.equal(findPage(book,{...answer,revision:'002'}),undefined);
  assert.equal(findPage(book,{...answer,context:{referenceIds:['other']} as Message['context']}),undefined);
  assert.equal(readBook({...parent,regionId:'other'}).pages.length,0);
  const changed=ensurePage(book,answer,'new');
  assert.equal(changed.rows,undefined);
  assert.equal(changed.edits[changed.picked!].text,'手写一半');
  clearBook(parent.id);
  assert.equal(wasRemoved(parent.id),true);
  assert.equal(readBook(parent).pages.length,0);
});

test('四档先去重再取上限，不限时保留全部方向、流式身份与末项草稿', () => {
  const owner = {...parent, id:'many'};
  const source = {...answer, nodeId:owner.id};
  const live = Array.from({length:27}, (_,i)=>({title:'主题'+i,question:'怎么检验'+i+'？',index:i}));
  for (const limit of [2,4,8,null]) {
    const rows = directions([live[0], ...live],[live[0].question],limit,'job',live);
    assert.equal(rows.length,limit ?? 26);
    const last = rows.at(-1)!;
    assert.equal(last.id,'job/'+rows.length);
    saveBook(owner, book => {
      const page = ensurePage(book,source,'local');
      page.rows = rows;
      page.picked = last.id;
      page.edits[last.id] = {text:'保留我的改写'};
    });
    const restored = findPage(readBook(owner),source)!;
    assert.deepEqual(restored.rows,rows);
    assert.equal(restored.edits[restored.picked!].text,'保留我的改写');
  }
  clearBook(owner.id);
});


test('连续划选一百处仅最后一处可复用，跨节点替换，不影响整答和已编辑草稿',()=>{
  const owner = {...parent,id:'temp-a'};
  const other = {...parent,id:'temp-b'};
  const storage = () => preferences.getItem('mindnova.intent.workspace.'+owner.id)!;
  saveBook(owner,b => {
    ensurePage(b,answer,'m').first='整答的首问';
    const manual=ensurePage(b,answer,'m','已编辑引文');
    manual.first='已编辑的预测';
    manual.edits['']={text:'我写的草稿'};
    b.active=manual.id;
  });
  for (let i=0;i<100;i++) {
    saveBook(owner,b=>{
      const p=ensurePage(b,answer,'m','临时选区'+i);
      p.first='临时预测'+i;
      b.active=p.id;
    });
    const view=readBook(owner);
    const pages=view.pages.filter(p=>p.selection && p.first);
    assert.equal(pages.length,1);
    assert.equal(pages[0].first,'临时预测'+i);
    assert.ok(ownsSelection(owner,pages[0].id));
    assert.equal(storage().includes('临时'),false);
  }
  const last=readBook(owner).active;
  assert.equal(findPage(readBook(owner),answer,'临时选区99')?.id,last);
  saveBook(owner,b=>{delete b.active;});
  saveBook(owner,b=>{ensurePage(b,answer,'m').first='整答的首问';});
  assert.equal(readBook(owner).active,undefined);
  assert.equal(findPage(readBook(owner),answer,'临时选区99')?.first,'临时预测99');
  assert.ok(ownsSelection(owner,last));
  saveBook(other,b=>{ensurePage(b,answer,'m','临时选区99').first='另一个会话';});
  assert.equal(ownsSelection(owner,last),false);
  assert.equal(findPage(readBook(owner),answer,'临时选区99'),undefined);
  assert.equal(findPage(readBook(owner),answer)?.first,'整答的首问');
  const manual=findPage(readBook(owner),answer,'已编辑引文');
  assert.equal(manual?.first,undefined);
  assert.equal(manual?.edits['']?.text,'我写的草稿');
  assert.ok(!storage().includes('已编辑的预测'));
  clearBook(owner.id); clearBook(other.id);
  assert.equal(readBook(other).pages.length,0);
});

test('同句不同出现位置分开绑定，迁移旧版只清选区建议',()=>{
  const owner={...parent,id:'old-selections'};
  const key='mindnova.intent.workspace.'+owner.id;
  const old=readBook(owner);
  const full=ensurePage(old,answer,'m');
  full.first='保留整答';
  const a=ensurePage(old,answer,'m','短词');
  a.first='旧预览一';
  const b=ensurePage(old,answer,'m','短词',1);
  b.rows=[{id:'d',title:'旧预览二',question:'旧方向？'}];
  b.edits.d={text:'继续编辑',title:'我的标题'}; b.picked='d';
  old.active=b.id;
  assert.notEqual(a.id,b.id);
  assert.notEqual(bindAnswer(parent,answer,1,'短词',true)?.key,bindAnswer(parent,answer,1,'短词',true,1)?.key);
  const localStorage={ [key]:JSON.stringify(old), getItem(k:string){return k===key?this[key]:null;},
    setItem(k:string,v:string){if(k===key)this[key]=v;} };
  Object.defineProperty(globalThis,'window',{value:{localStorage},configurable:true});
  try {
    forgetOldSelections(); forgetOldSelections();
    const now=readBook(owner);
    assert.equal(findPage(now,answer)?.first,'保留整答');
    assert.equal(findPage(now,answer,'短词'),undefined);
    assert.equal(findPage(now,answer,'短词',1)?.edits.d.title,'我的标题');
    assert.equal(now.active,b.id);
    assert.ok(!localStorage[key].includes('旧预览'));
    assert.ok(!localStorage[key].includes('旧方向'));
  } finally { Reflect.deleteProperty(globalThis,'window'); }
});

test('划词重算时四条草稿按真实方向重接，新旧两版都不缓存预测或按序号猜测',()=>{
  const owner={...parent,id:'reconnect'};
  const items=Array.from({length:7},(_,i)=>({title:'因素'+i,question:'因素'+i+'如何验证？'}));
  saveBook(owner,b=>{
    const p=ensurePage(b,answer,'m','指标');
    p.rows=directions(items,[],null);
    p.picked=p.rows[2].id;
    p.rows.slice(0,4).forEach((row,i)=>{
      p.edits[row.id]=i===2 ? {text:'写到一半',title:'我的标题',mark:directionMark(row)} : {text:row.question};
    });
  });
  saveBook(owner,b=>{ensurePage(b,answer,'m','其他').first='其他预测';});
  const stored=preferences.getItem('mindnova.intent.workspace.'+owner.id)!;
  assert.doesNotMatch(stored,/因素2|因素6|其他预测/);
  saveBook(owner,b=>{
    const p=ensurePage(b,answer,'m','指标');
    p.rows=directions([...items].reverse(),[],null);
    reconnectEdits(p);
    reconnectEdits(p);
    assert.equal(p.rows.length,7);
    assert.equal(Object.keys(p.edits).length,4);
    assert.equal(p.picked,p.rows[4].id);
    assert.equal(p.edits[p.picked!].text,'写到一半');
    assert.equal(p.edits[p.picked!].title,'我的标题');
    assert.equal(p.rows.filter(r=>p.edits[r.id]).length,4);
    p.rows=directions([{title:'因素2',question:'另一个问题？'}],[],null);
    reconnectEdits(p);
    assert.equal(p.edits[p.rows[0].id],undefined);
    assert.equal(p.edits[p.picked!].text,'写到一半');
    p.edits.dup={text:items[0].question};
    p.rows=directions([items[0]],[],null);
    reconnectEdits(p);
    assert.equal(p.edits[p.rows[0].id],undefined);
    assert.equal(Object.keys(p.edits).length,5);
  });
  clearBook(owner.id);
});

test('未编辑的划词不留磁盘记录，换选区立即取消旧任务并清除旧失败',async()=>{
  const owner={...parent,id:'selection-only'};
  saveBook(owner,b=>{
    const item=ensurePage(b,answer,'m','第一处');
    item.first='临时建议';
    b.active=item.id;
  });
  assert.equal(preferences.getItem('mindnova.intent.workspace.'+owner.id),null);
  const {manager,jobs,run,visible}=lab(2);
  const open=(id:string)=>{
    manager.select(id);
    run(id,['map','first'],0,owner.id,true);
  };
  open('a');
  jobs[0].fail({code:'intent_budget'});
  await Promise.resolve();
  assert.ok(manager.failed('a','first'));
  open('b');
  assert.ok(!manager.failed('a','first'));
  open('c');
  assert.ok(jobs[1].signal.aborted);
  jobs[1].finish({...none,completion:'旧建议'});
  jobs[2].finish({...none,completion:'新建议'});
  await Promise.resolve();
  assert.deepEqual(visible,['c-新建议']);
  clearBook(owner.id);
});
