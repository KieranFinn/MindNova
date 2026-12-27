import AppKit

/// 单独运行长对话压力检查。由当前 Mac 包自带的合成模型生成，不读写用户的区域和对话。
extension AppCheck {
    func checkFigureScroll() async {
        await step("从 Mac 引擎的正常对话接口逐轮生成 192 张图") {
            try await page(#"""
                const post = async (route, body) => {
                  const result = await fetch('/api/v1/' + route, {method:'POST',
                    headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
                  if (!result.ok) throw Error('准备数据时收到状态 ' + result.status);
                  return result;
                };
                const make = async name => (await post('regions',{name})).json();
                const empty = await make('空白对照');
                const many = await make('图示滚动与输入');
                const route = 'nodes/' + many.rootNodeId;
                const prompts = ['演示梯度下降','演示神经网络前向传播','请做傅里叶波形叠加实验','逐步演示冒泡排序算法',
                  '生成可交互知识关系网络','演示动态函数的参数变化','给我一个三维太阳系轨道时间模拟','自定义交互图示，画相位花环'];
                const progress = document.createElement('p');
                progress.className = 'hint';
                const field = await until(() => $('[aria-label="区域名称"]'));
                field.parentElement.insertAdjacentElement('afterend',progress);
                const began = performance.now();
                for(let i=0;i<192;i++) {
                  progress.textContent = 'Mac 本机隔离检查 · 第 ' + (i+1) + ' / 192 张图';
                  const result = await post(route + '/messages?stream=v2', {
                    content:'实验 ' + (i+1) + '。' + prompts[i%8],request_id:crypto.randomUUID(),figures:'prefer'});
                  const stream = await result.text();
                  if (!stream.includes('event: done') || !stream.includes('readyFigures')) throw Error('第 '+(i+1)+'轮未完成');
                }
                const rows = await (await fetch('/api/v1/' + route + '/figures')).json();
                if (rows.length !== 192 || new Set(rows.map(row => row.id)).size !== 192) throw Error('图示标识缺失');
                if (new Set(rows.map(row => row.spec.kind)).size !== 8) throw Error('图种不全');
                progress.remove();
                sessionStorage.setItem('scrollCheck',JSON.stringify({
                    empty:empty.id,many:many.id,created:performance.now()-began,count:rows.length}));
                """#)
        }
        await step("打开历史对话，播放后滚出视口，核对自动暂停") {
            main.load()
            try await opened()
            try await page(#"""
                window.report = JSON.parse(sessionStorage.getItem('scrollCheck'));
                window.charts = () => [...document.querySelectorAll('figure[data-figure-id]')];
                window.area = async key => {
                  const target = await until(() => document.querySelector('[data-testid="region-'+key+'"]'));
                  if (!target.classList.contains('active')) target.querySelector('.region-select').click();
                  await until(() => target.classList.contains('active'));
                };
                window.pauseFor = ms => new Promise(done => setTimeout(done,ms));
                window.inspectReady = async () => {
                  await until(() => charts().length === report.count, 20000);
                  await until(() => $('.figure-body[data-in-view="true"][data-ready="true"]'));
                };
                window.nativeFetch = window.fetch.bind(window);
                window.regen = 0;
                window.fetch = (...args) => {
                  if (String(args[0]?.url || args[0]).includes('/messages?stream')) regen++;
                  return nativeFetch(...args);
                };
                const begin = performance.now();
                await area(report.many);
                await inspectReady();
                report.openMs = performance.now()-begin;
                const last = charts().at(-1);
                last.scrollIntoView({block:'center'});
                await until(() => last.querySelector('.figure-body[data-ready="true"]'));
                await press('播放',last);
                const clock = () => last.querySelector('[aria-label="演示进度"]')?.value;
                await until(() => Number(clock())>=4);
                const list = $('.message-scroll');
                list.scrollTop=0;
                await until(() => !last.querySelector('canvas'));
                const step = clock();
                await pauseFor(460);
                if(!step || step !== clock()) throw Error('离屏仍推进时间');
                last.scrollIntoView({block:'center'});
                await until(() => last.querySelector('.figure-body[data-ready="true"]'));
                report.step=step;
                if (clock() !== step) throw Error('画布重建丢失现场');
                await pauseFor(700);
                """#)
            try await shot("长对话-起点")
        }
        for (i, seconds) in [7.5, 5.0, 3.8].enumerated() {
            let labels = ["连续阅读", "跨整段对话滚动", "高速返回最后一轮"]
            await step("\(labels[i])，边看边输入") {
                let result = try await page("""
                    const index = \(i), duration = \(seconds) * 1000;
                    const list = $('.message-scroll'), input = box();
                    const rect = list.getBoundingClientRect();
                    const distance = list.scrollHeight - list.clientHeight;
                    const next = () => new Promise(done => requestAnimationFrame(() => done(performance.now())));
                    const quantiles = a => {
                      const v = [...a].sort((a,b) => a-b);
                      return [.5,.95,.99,1].map(q => Math.round(v[Math.ceil(v.length*q)-1]*100)/100);
                    };
                    const before = input.value;
                    const frames = [], delays = [], coverage = {painted:0,pending:0,reserved:0};
                    let typed = '', peak = 0, sampled = 0, nodes = 0;
                    const positions = [];
                    const start = await next(), wall = Date.now();
                    let now = start, entered = now;
                    while (now - start < duration) {
                      const t = (now-start)/duration;
                      list.scrollTop = !index ? distance-t*Math.min(18000,distance) : distance*(index===1 ? 1-t : t);
                      const inputAt = now-entered >= 82 ? performance.now() : 0;
                      if (inputAt) {
                        entered=now;
                        typed += '边看边写，实验还在运行。'[typed.length % 12];
                        fill(input,before+typed);
                      }
                      const prev = now;
                      now = await next();
                      frames.push(now-prev);
                      if (inputAt) delays.push(now-inputAt);
                      if (now-sampled > 82) {
                        sampled=now;
                        positions.push(list.scrollTop);
                        peak = Math.max(peak, list.querySelectorAll('.figure-stage canvas[role=img]').length);
                        nodes = Math.max(nodes, list.querySelectorAll('*').length);
                        for(let k=1;k<=11;k++){
                          const el = document.elementFromPoint(rect.left+rect.width/2, rect.top+rect.height*k/12);
                          const target = el?.closest('.figure-stage,.figure-reserved');
                          if(target) coverage[target.matches('.figure-reserved')?'reserved':
                            target.querySelector('canvas[data-painted=true]')?'painted':'pending']++;
                        }
                      }
                    }
                    if(input.value !== before+typed || delays.length<25) throw Error('输入校验未通过');
                    fill(input,before);
                    const traveled = Math.round(Math.max(...positions)-Math.min(...positions));
                    if(index && traveled < distance*.85) throw Error('没有滚过足够距离');
                    if(!coverage.painted || peak > 15) throw Error('没有可见图示或画布数量过多');
                    const value={ index,wall,end:Date.now(),traveled,peak,nodes,coverage,
                      fps:Math.round(10000*frames.length/(now-start))/10,
                      inputCount:delays.length,typing:quantiles(delays),intervals:quantiles(frames),
                      slow:frames.filter(v=>v>50).length };
                    (report.segments ??= []).push(value);
                    list.scrollTop=index===1 ? 0 : list.scrollHeight;
                    await pauseFor(580);
                    await inspectReady();
                    return JSON.stringify(value);
                    """) as? String
                print("  \(result ?? "无采样")")
                try await shot("长对话-\(labels[i])")
            }
        }
        await step("切走后释放画布，再打开原对话并核对现场与调用次数") {
            let result = try await page(#"""
                report.alive = document.querySelectorAll('.figure-stage canvas[role=img]').length;
                report.overflow = $('.message-scroll').scrollWidth - $('.message-scroll').clientWidth;
                await area(report.empty);
                await until(() => !charts().length);
                await pauseFor(750);
                report.released = document.querySelectorAll('.figure-stage canvas').length;
                const begin=performance.now();
                await area(report.many);
                await inspectReady();
                report.returnMs=performance.now()-begin;
                const last=charts().at(-1);
                last.scrollIntoView({block:'center'});
                await until(() => last.querySelector('.figure-body[data-ready="true"]'));
                await pauseFor(480);
                report.regenerated=regen;
                if (regen || report.released !== 0 || report.overflow>1 || report.alive>7) throw Error('加载或释放校验失败');
                if (report.step !== last.querySelector('[aria-label="演示进度"]').value) throw Error('进度未恢复');
                const {empty,many,...safe}=report;
                return JSON.stringify(safe);
                """#) as? String
            guard let result else { throw CocoaError(.fileReadCorruptFile) }
            try Data(result.utf8).write(to: folder.appendingPathComponent("scroll.json"))
            try await shot("长对话-恢复")
        }
    }
}
