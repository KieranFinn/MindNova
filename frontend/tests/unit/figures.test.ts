import test from 'node:test';
import assert from 'node:assert/strict';
import { Blocks } from '../../src/features/interactive/blocks.ts';
import { definition, startingState, validateSpec, visibleControls } from '../../src/features/interactive/state.ts';
import { pan, zoom } from '../../src/features/interactive/gesture.ts';
import { Assembly } from '../../src/features/interactive/scene/model.ts';
import { extractHtml } from '../../src/features/interactive/html/extract.ts';
import { motion, piece, palette } from '../graphics.ts';

const tick = String.fromCharCode(96);
const fence = tick.repeat(3);
const diagram = (body: string) => fence + 'mindnova\n' + body + '\n' + fence;

test('增量解析任意分块，完整围栏只记录槽位，保留后面的正文', () => {
  for (const newline of ['\n', '\r', '\r\n']) {
    const text = ['第一段 🌕', '', diagram('{"kind":"chart","values":[1,2]}'), '', '第二段', diagram('{"kind":"flow","nodes":["甲","乙"],"edges":[[0,1]]}'), '结束。']
      .join('\n').replaceAll('\n', newline);
    const expected = new Blocks().read(text, false);
    assert.deepEqual(expected.map(p => p.type), ['text', 'saved', 'text', 'saved', 'text']);
    for (let size = 1; size < 30; size++) {
      const parser = new Blocks();
      for (let i = 0; i < text.length; i += size) {
        const parts = parser.read(text.slice(0, i), true);
        assert.ok(!parts.some(p => p.type === 'text' && p.text.includes('{"kind"')));
      }
      assert.deepEqual(parser.read(text, false), expected);
      assert.deepEqual(parser.read(text, false), expected);
    }
  }
});

test('无收尾换行、回退、中途新请求与旧描述识别', () => {
  const parser = new Blocks();
  const text = diagram('{"kind":"chart","values":[1,2]}');
  assert.deepEqual(parser.read(text.slice(0, -2), true), [{ type: 'pending', slot: 0 }]);
  assert.deepEqual(parser.read(text, true), [{ type: 'saved', slot: 0 }]);
  assert.deepEqual(parser.read('前文', true), [{ type: 'text', text: '前文' }]);
  assert.deepEqual(parser.read(text + '\n下文', true), new Blocks().read(text + '\n下文', false));
  assert.deepEqual(parser.read('无图', false), [{ type: 'text', text: '无图' }]);
  assert.deepEqual(parser.read(text.slice(0, -1), false), [{ type: 'invalid', slot: 0 }]);
});

test('普通 Markdown 围栏、代码示例和内联代码原样显示', () => {
  for (const marker of ['~~~', tick.repeat(4)]) {
    const code = [marker + 'md', diagram('{"kind":"chart","values":[1,2]}'), marker, '尾声'].join('\n');
    assert.deepEqual(new Blocks().read(code, false), [{ type: 'text', text: code }]);
  }
  const raw = '这里是示例：' + diagram('{"kind":"flow","nodes":["甲","乙"],"edges":[[0,1]]}');
  assert.deepEqual(new Blocks().read(raw, false), [{ type: 'text', text: raw }]);
});

test('坏图和超长内容都不吞后文或改槽位，正文图最多八张', () => {
  const elements = [diagram('bad'), diagram('{"kind":"patch","params":{"rate":1}}'), '接下来', diagram('中'.repeat(6000))];
  const out = new Blocks().read(elements.join('\n'), false);
  assert.deepEqual(out, [{type:'saved',slot:0}, {type:'patch',slot:1}, {type:'text',text:'接下来\n'}, {type:'saved',slot:2}]);
  const many = Array(100).fill(diagram(JSON.stringify(motion))).join('\n') + '\n最后的文字';
  for (const streaming of [true,false]) {
    const parts = new Blocks().read(many, streaming);
    assert.deepEqual(parts.slice(0,-1), Array.from({length:8},(_,slot)=>({type:'saved',slot})));
    assert.deepEqual(parts.at(-1), {type:'text', text:'最后的文字'});
    const partial = new Blocks().read(many+'\n'+fence+'mindnova\n{',streaming);
    assert.equal(partial.length,9);
    assert.deepEqual(partial.at(-1), {type:'text',text:'最后的文字\n'});
  }
});

test('原始围栏不进入播放器，重复键、空补丁、字符串括号均只对应本机槽位', () => {
  const title = '单元 {"a": 2, "a": 1}';
  for (const streaming of [true,false]) {
    for (const body of ['{"kind":"chart","kind":"flow"}','{"kind":"chart","k\\u0069nd":"chart"}',
      '{"kind":"chart","params":{"scale":1,"scale":2}}',JSON.stringify({...motion,title})]) {
      assert.deepEqual(new Blocks().read(diagram(body),streaming),[{type:'saved',slot:0}]);
    }
    assert.deepEqual(new Blocks().read(diagram('{"kind":"patch","params":{}}'),streaming),[{type:'patch',slot:0}]);
    const unicode=diagram('{"kind":"chart"}').replace('mindnova','\u3000mindnova');
    assert.deepEqual(new Blocks().read(unicode,streaming),[{type:'text',text:unicode}]);
  }
});

test('结构、标题、范围、标签和表达式校验拒绝多余能力', () => {
  const graph = {kind:'tree',nodes:['根','左','右'],edges:[[0,1],[0,2]]};
  assert.ok(validateSpec(graph));
  assert.ok(validateSpec(motion));
  for (const input of [
    null, [], 1, {kind:'unknown'}, {kind:'network',nodes:['根'],edges:[]},
    {...graph,edges:[[0,1],[1,0]]}, {...graph,edges:[[0,1],[2,2]]},
    {...graph,edges:[[0,1],[1,3]]}, {...graph,nodes:['根','x'.repeat(49),'右']},
    {kind:'chart',values:[]}, {kind:'chart',values:[1],labels:['a','b']}, {kind:'chart',values:[Infinity]},
    {...motion,controls:[{...motion.controls[0],initial:Infinity}]},
    {...motion,controls:[{...motion.controls[0],min:[.01,3]}]}, {...motion,programs:{a:['$a.constructor']}},
    {...graph,params:{spacing:11}}, {...graph,params:{spacing:-1}}, {...motion,title:'\n'},
    {kind:'chart',values:[0],js:'line(1,1,1,1,0)'}, {...motion,title:'\u202e图示'},
    {...graph,params:JSON.parse('{"__proto__":1}')}, {...motion,objects:[{...piece,onclick:'x'}]},
  ]) assert.equal(validateSpec(input),undefined);
  assert.deepEqual(visibleControls(motion).map(c=>c.key),['rate']);
});

test('按帧恢复的时间与讲解一致，越界状态被限制在可显示范围', () => {
  const def=definition(motion);
  const first=startingState(motion,{step:1});
  assert.equal(first.time,1/30);
  assert.equal(first.tour.elapsed,first.time);
  assert.equal(startingState(motion,{time:-1}).step,0);
  const fixed=startingState(motion,{params:{rate:101},time:1e9,view:{...first.view,rate:-10}});
  assert.equal(fixed.params.rate,2);
  assert.equal(fixed.view.rate,.125);
  assert.equal(fixed.step,def.maxStep);
  const v=first.view;
  assert.deepEqual(zoom(zoom(v,2,.25,.25),.5,.25,.25),v);
  assert.equal(pan(v,100,100,false).x,10);
  assert.equal(pan(v,.1,1,true).pitch,Math.PI/2);
});

test('显式场景只生成几何，重复实例、尺寸和表达式均受限', () => {
  const angle=['$i',2*Math.PI,'*','$n','/'];
  const program=new Assembly({...motion, objects:[{...piece,count:16,pos:['x','y',0],size:['r','r','r']}],
    programs:{x:[160,40,...angle,'cos','*','+'],y:[100,40,...angle,'sin','*','+'],r:['$rate']}});
  const result=program.frame(0,{rate:1},palette);
  assert.equal(result.length,16);
  assert.deepEqual(result[0].matrix.o,[200,100,0]);
  assert.equal(program.frame(0,{rate:1.5},palette)[0].matrix.x[0],1.5);
  for (const source of ['', 'while(true){}','postMessage(1)','self.location','fetch(1)','importScripts(0)',
    'globalThis','constructor','for(let i=0;i<257;i++){}','const x=0;'.repeat(600)])
    assert.equal(validateSpec({...motion,programs:{...motion.programs,extra:[source]}}),undefined);
  assert.equal(validateSpec({...motion,objects:Array.from({length:73},(_,i)=>({...piece,id:'a'+i}))}),undefined);
});

test('网页和图解各自解析，图解不接受模板字段，未闭合网页不能变成可执行预览', () => {
  for(const html of ['<img>','<script>1</script>','<p onclick="">x</p>','<canvas></canvas><canvas></canvas>'])
    assert.equal(validateSpec({...motion,html}),undefined);
  for(const css of ['@import "data:"','p{background:url(x)}','body{}','p{color:var(--secret)}'])
    assert.equal(validateSpec({...motion,css}),undefined);
  const text='说明\n'+fence+'html\n<!doctype html><html><body><button>开始</button></body></html>\n';
  assert.deepEqual(extractHtml(text,true).map(p=>p.type),['text','waiting']);
  assert.deepEqual(extractHtml(text+fence+'\n结论',false).map(p=>p.type),['text','html','text']);
});
