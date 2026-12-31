import { expect, type Page, type Locator } from '@playwright/test';
import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';

// 只运行内置测试页。真实会话仍要求原生票据，不向开发页开放网页执行入口。
export async function preview(page: Page, script: string, library = '') {
  const parser=await build({
    entryPoints:['src/features/interactive/html/prepare.ts'],bundle:true,write:false,globalName:'testParser',
    plugins:[{name:'raw',setup(b){
      b.onLoad({filter:/.*/},async file=>file.suffix==='?raw'
        ? {contents:await readFile(file.path,'utf8'),loader:'text'} : undefined);
    }}],
  });
  await page.addScriptTag({content:parser.outputFiles[0].text});
  await page.evaluate(({script,library}) => {
    const {build}=(window as unknown as {testParser:typeof import('../src/features/interactive/html/prepare')}).testParser;
    const source = library ? '<main></main><script>'+script+'</script>' : '<main><div class="mn-stage"><canvas style="display:block;width:100%;height:240px"></canvas></div>'
      + '<div id="mn-player"></div></main><script>const cv=document.querySelector("canvas");'+script+'</script>';
    const doc = build(source, 'workshop', true, library);
    if (doc.invalid || doc.limited) throw Error('测试页面未通过校验');
    const f = document.createElement('iframe');
    f.sandbox.add('allow-scripts');
    f.style.cssText = 'width:620px;height:510px;position:fixed;top:0;left:0;z-index:99999;border:0';
    f.id='test-diagram';
    f.srcdoc = JSON.parse(doc.payload).html;
    document.body.append(f);
  },{script,library});
  const frame = page.frameLocator('#test-diagram');
  await expect(frame.locator('.mn-camera, .mn-playbar').first()).toBeAttached();
  await visibility(page,true);
  return frame;
}

export async function visibility(page:Page,visible:boolean,expanded=false) {
  await page.locator('#test-diagram').evaluate((el:HTMLIFrameElement,state)=>{
    // srcdoc 的 pathname 为 srcdoc，真实预览使用独立票据路径。
    el.contentWindow!.postMessage({channel:'mindnova-visibility',key:'rcdoc',...state},'*');
  },{visible,expanded});
}
export async function drag(page:Page,area:Locator,button:'left'|'middle'='left') {
  const box=(await area.boundingBox())!;
  await page.mouse.move(box.x+160,box.y+120);
  await page.mouse.down({button});
  await page.mouse.move(box.x+222,box.y+134,{steps:5});
  await page.mouse.up({button});
}
