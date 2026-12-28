import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'vite';

// 在内存里构建真正的生产入口，避免触碰用户数据、网络和应用 dist。
async function packaged() {
  const root=fileURLToPath(new URL('../../',import.meta.url));
  const { figureBundles }=await import(new URL('../../scripts/figureBundles.mjs',import.meta.url).href);
  const result=await build({
    configFile:false,root,plugins:[figureBundles()],publicDir:false,logLevel:'silent',
    build:{write:false,rollupOptions:{input:root+'src/features/interactive/html/page.ts',preserveEntrySignatures:'strict'}},
  });
  assert.ok('output' in result);
  const resources=result.output.filter(file=>file.type==='asset' && file.fileName.endsWith('.js'));
  assert.equal(resources.length,1);
  const file=resources[0];
  assert.ok(file.type==='asset' && typeof file.source==='string');
  assert.match(file.fileName,/page-parser-.+\.js$/);
  const entry=result.output.find(part=>part.type==='chunk' && part.isEntry);
  assert.ok(entry?.type==='chunk' && entry.code.includes(file.fileName.split('/').at(-1)!));
  assert.equal(result.output.filter(part=>part.type==='chunk').length,1);
  return file.source;
}

test('本机预览只打包一份解析器，后台和小页回退用相同的清理与错误规则',async()=>{
  const code=await packaged();
  const load=(path:string)=>import('data:text/javascript;base64,'+Buffer.from(code).toString('base64')+'#'+path);
  const originalSelf=Object.getOwnPropertyDescriptor(globalThis,'self');
  const originalDocument=Object.getOwnPropertyDescriptor(globalThis,'document');
  const results:{ready?:boolean;error?:string;payload?:string;limited?:boolean;invalid?:boolean}[]=[];
  const fake={
    postMessage(value:typeof results[number]){results.push(value);},
    onmessage:(event:{data:{source:string;theme:string}})=>{throw Error('解析器未启动 '+typeof event);},
  };
  const send=(source:string)=>{
    fake.onmessage({data:{source,theme:'dark'}});
    return results.pop()!;
  };
  const page='<input type="password"><h2>比较位移</h2><iframe src="/foreign"></iframe>'
    +'<button onclick="let x=1">更新</button><script>throw Error("不得在解析时运行")</script>';
  const invalid='<script>if ( )</script>';
  const deep='<div>'.repeat(150)+'</div>'.repeat(150);
  try {
    Object.defineProperty(globalThis,'self',{value:fake,configurable:true});
    await load('worker');
    assert.deepEqual(results.pop(),{ready:true});
    const worker=send(page), listener=fake.onmessage;
    Object.defineProperty(globalThis,'document',{value:{},configurable:true});
    const {preparePage}=await load('main');
    assert.equal(fake.onmessage,listener);
    assert.equal(results.length,0);
    const fallback=preparePage(page,'dark');
    for(const value of [worker,fallback]){
      assert.equal(value.invalid,false);
      assert.equal(value.limited,true);
      const data=JSON.parse(value.payload);
      assert.match(data.html,/比较位移/);
      assert.match(data.html,/password[^>]*disabled/);
      assert.doesNotMatch(data.html,/iframe src=|foreign/);
      assert.equal(data.scripts.length,2);
      assert.equal(data.handlers.length,1);
    }
    assert.equal(send(invalid).invalid,true);
    assert.equal(preparePage(invalid,'dark').invalid,true);
    assert.match(send(deep).error!,/已保留源码/);
    assert.deepEqual(send(deep),preparePage(deep,'dark'));
    assert.deepEqual(send('x'.repeat(460801)),preparePage(deep,'dark'));
  } finally {
    for (const [key,prior] of [['document',originalDocument],['self',originalSelf]] as const) {
      if (prior) Object.defineProperty(globalThis,key,prior);
      else Reflect.deleteProperty(globalThis,key);
    }
  }
});
