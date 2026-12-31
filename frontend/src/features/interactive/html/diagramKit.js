/* 与生成的脚本同处隔离页，只能使用该文档的样式与 DOM。 */
(() => {
  'use strict';
  const colors = () => {
    const sheet = getComputedStyle(document.documentElement);
    const get = key => sheet.getPropertyValue('--mn-' + key).trim();
    return { ink:get('ink'), muted:get('muted'), bg:get('bg'), card:get('card'), line:get('line'),
      soft:get('soft'), accent:get('accent'), accentSoft:get('accent-soft'), onAccent:get('on-accent'),
      second:get('figure-second'), warm:get('figure-warm'), danger:get('danger') };
  };
  function onTheme(draw) {
    const change = () => draw();
    addEventListener('mindnova-themechange', change);
    return () => removeEventListener('mindnova-themechange', change);
  }
  const paths = { prev:'M14 5l-7 7 7 7', next:'M10 5l7 7-7 7', play:'M6 4l13 8-13 8z', pause:'M8 5v14M16 5v14' };
  let release, activeTrack;
  const lessonKey = location.pathname.slice(1);
  const send = parent.postMessage.bind(parent);
  // 只交换当前图解已有的输入和时间点。命令不能指定脚本、选择器或宿主数据。
  const formFields = () => Array.from(document.querySelectorAll('.mn-inputs input,.mn-inputs select'));
  const parameters = () => {
    const values = formFields().map(node => node.dataset.applied ?? node.value);
    const flow = document.querySelector('#flow');
    if (flow && document.querySelector('#loss')) values.push(flow.value,flow.disabled?'even':'loss');
    return values;
  };
  addEventListener('message', event => {
    const msg=event.data;
    if (event.source!==parent || msg?.channel!=='mindnova-lesson-control' || msg.key!==lessonKey || !activeTrack) return;
    if (msg.action==='read') { activeTrack.tell(true); return; }
    if (msg.action==='pause') { activeTrack.pause(); activeTrack.tell(true); return; }
    if (!['seek','play'].includes(msg.action) || !Number.isFinite(msg.position) || !Array.isArray(msg.fields)) return;
    activeTrack.pause();
    const inputs=formFields();
    if (msg.fields.length!==parameters().length || !msg.fields.every(v=>typeof v==='string' && v.length<=256)) return;
    if (inputs.length && inputs.some((node,i)=>node.value!==msg.fields[i] || node.dataset.applied!==msg.fields[i])) {
      inputs.forEach((node,i)=>{node.value=msg.fields[i];});
      document.querySelector('.mn-inputs .mn-primary')?.click();
      if (inputs.some((node,i)=>node.dataset.applied!==msg.fields[i])) return;
    }
    const flow=document.querySelector('#flow');
    if (flow && document.querySelector('#loss')) {
      flow.value=msg.fields[inputs.length];
      flow.dispatchEvent(new Event('input'));
      document.querySelector(msg.fields[inputs.length+1]==='even'?'#even':'#loss')?.click();
    }
    activeTrack.seek(msg.position);
    activeTrack.tell(true);
    if (msg.action==='play') activeTrack.play();
  });

  function playback(count, render, delay, continuous) {
    if (!Number.isSafeInteger(count) || count < 1 || typeof render !== 'function') throw Error('需要步骤和绘制函数');
    release?.();
    const mount = document.getElementById('mn-player') || document.body.appendChild(document.createElement('div'));
    mount.id = 'mn-player';
    const make = (name, theme) => {
      const el = document.createElement(name);
      if (theme) el.className = theme;
      return el;
    };
    const controls = make('div','mn-playbar');
    const progress = make('input'), value = make('output');
    progress.type = 'range';
    progress.min = '0';
    progress.max = String(count - 1);
    if (continuous) progress.step = 'any';
    progress.setAttribute('aria-label','演示进度');
    const icon = (button, text, shape) => {
      button.title = text;
      button.setAttribute('aria-label', text);
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
      const path = document.createElementNS(svg.namespaceURI,'path');
      svg.setAttribute('viewBox','0 0 24 24');
      svg.setAttribute('aria-hidden','true');
      path.setAttribute('fill','none');
      path.setAttribute('stroke','currentColor');
      path.setAttribute('stroke-width','1.8');
      path.setAttribute('stroke-linejoin','round');
      path.setAttribute('stroke-linecap','round');
      path.setAttribute('d',paths[shape]);
      svg.append(path);
      button.replaceChildren(svg);
    };
    const prev = make('button'), go = make('button','mn-go'), next = make('button');
    for (const button of [prev,go,next]) button.type = 'button';
    icon(prev,'上一步','prev'); icon(next,'下一步','next');
    const repeat = make('select','mn-repeat');
    repeat.setAttribute('aria-label','播放方式');
    repeat.add(new Option('全程循环','all'));
    if (continuous && count > 2) repeat.add(new Option('本段循环','segment'));
    repeat.add(new Option('播放一次','once'));
    const speed = make('select','mn-speed');
    speed.setAttribute('aria-label','播放速度');
    for (const n of [.5,1,1.5,2,4]) speed.add(new Option(n + '×', String(n)));
    speed.value = '1';
    const rhythm = make('button','mn-rhythm');
    rhythm.type = 'button';
    rhythm.setAttribute('aria-label','自动节奏');
    rhythm.title = '按讲解字数和动作留出阅读时间，关闭后各段等长';
    rhythm.setAttribute('aria-pressed','true');
    rhythm.textContent = '自动';
    controls.append(prev, go, next, progress, value, repeat, speed);
    // 讲解紧贴图形上沿，播放操作始终在下沿。画布的子节点结构保持不变。
    const row = make('div','mn-transport');
    row.append(controls);
    mount.replaceChildren(row);
    const guide = makeGuide(mount,make,delay);
    const exhibit = document.querySelector('#studio > .exhibit');
    const positionControls = () => {
      if (disposed) return;
      if (exhibit) {
        guide.root.id = 'explain';
        exhibit.after(row);
        guide.attach(exhibit,exhibit.querySelector('#world'),row);
        return;
      }
      const stages = document.querySelectorAll('.mn-stage');
      if (stages.length !== 1) return;
      const stage = stages[0];
      const graphics = stage.querySelectorAll(':scope > canvas, :scope > svg');
      const anchor = graphics.length === 1 && stage.children.length > 1 ? graphics[0] : stage;
      if (anchor.contains(row) || row.contains(anchor)) return;
      const cameraBar = anchor.nextElementSibling;
      anchor.after(row);
      if (cameraBar?.classList.contains('mn-camera')) row.append(cameraBar);
      guide.attach(stage,graphics.length === 1 ? graphics[0] : null,row);
    };
    controls.hidden = count === 1;
    if (controls.hidden) controls.style.display = 'none';
    const end = count - 1;
    const tempo = makeTempo(end,delay,continuous);
    const reading=readingClock();
    let automatic = true;
    if (tempo.variable) speed.before(rhythm);
    rhythm.onclick = () => {
      automatic = !automatic;
      reading.reset();
      held=0;
      describe(detail);
      rhythm.setAttribute('aria-pressed', String(automatic));
      rhythm.textContent = automatic ? '自动' : '匀速';
    };
    function setRate(n) {
      if (!Number.isFinite(n)) return;
      rate = Math.min(4,Math.max(.25,n));
      speed.querySelector('[data-custom]')?.remove();
      if (![.5,1,1.5,2,4].includes(rate)) {
        const option = new Option(rate + '×', String(rate));
        option.dataset.custom = '';
        speed.add(option);
      }
      speed.value = String(rate);
    }
    speed.onchange = () => setRate(Number(speed.value));
    let step = -1, position = 0, frame = 0, previous, disposed = false, rate = 1;
    // 锁定选中的区间。到达右端点后，下一轮仍从同一段起点开始。
    let start = 0, stop = end, held = 0;
    function setRange(index) {
      const segment = repeat.value === 'segment';
      start = segment ? Math.min(Math.floor(index), end-1) : 0;
      stop = segment ? start+1 : end;
      held = 0;
    }
    repeat.onchange = () => {
      setRange(position);
      if (!frame || (position === end && repeat.value === 'once')) pause();
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', positionControls, {once:true});
    } else positionControls();
    function pause() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0; previous = undefined; held = 0;
      icon(go,position === stop ? '重新播放' : '播放','play');
    }
    let detail, last='', lastTime=-1000;
    function tell(force=false) {
      if (disposed || parent===window) return;
      const now=performance.now();
      if (!force && now-lastTime<100 && frame) return;
      lastTime=now;
      const input=((position===0 || reading.opening) && delay?.intro) || detail;
      const look=guide.root.querySelector('strong')?.textContent || input?.look || '第 '+(step+1)+' 步';
      const why=guide.root.querySelector('span')?.textContent || input?.why || '';
      const fields=parameters();
      const signature=JSON.stringify([step,look,why,fields,!!input?.quiz]);
      if (!force && signature===last) return;
      last=signature;
      const q=input?.quiz;
      const quiz=q && {question:q.question,options:q.options,correct:q.correct,reasons:q.reasons};
      try { send({channel:'mindnova-lesson',key:lessonKey,position:reading.opening ? 0 : position,look,why,quiz,fields},'*'); } catch {}
    }
    function describe(data) {
      if (disposed) return;
      detail=data;
      const start=position===0 || reading.opening;
      guide.show(data,start,position===end && end>0);
      if (automatic && end>0) {
        if (!guide.root.hidden && !rhythm.parentNode) speed.before(rhythm);
        reading.show(step,position,guide.title,guide.reason,start && guide.hasIntro,tempo.duration(Math.min(step,end-1)));
      }
      tell();
    }
    function draw(index) {
      if (disposed) return;
      position = index;
      sceneTime = position;
      const key = Math.floor(position);
      if (key !== step) {
        step = key;
        value.textContent = (step + 1) + ' / ' + count;
      }
      progress.value = String(continuous ? position : step);
      prev.disabled = continuous ? position === 0 : step === 0;
      next.disabled = step === end;
      if (frame && position === end && repeat.value === 'once') pause();
      guide.begin();
      const explanation = continuous ? render(step,position-step,position,tempo.at(position)/1000) : render(step);
      if (!exhibit) describe(explanation);
    }
    function tick(time) {
      if (disposed || !frame) return;
      // 沙箱会冻结不可见页面的帧回调。恢复时不追赶离屏时间。
      const delta = previous == null ? 0 : Math.min(100, Math.max(0,time-previous));
      previous = time;
      frame = requestAnimationFrame(tick);
      const opening=reading.opening;
      let remaining = delta*rate, target;
      if (position === stop) {
        held += remaining;
        const rest=continuous ? 1000 : tempo.duration(Math.max(0,end-1),automatic);
        if (held < Math.max(rest,reading.finalMs)) return;
        held = 0;
        reading.reset();
        target = start;
      } else if (automatic) target=reading.advance(remaining);
      if (target===position) return;
      if (target===undefined) {
        target=position;
        // 跨段时把剩余毫秒交给下一段。高倍速下也不会用上一段的速度跑后半帧。
        while (remaining > 0 && target < stop) {
          const index = Math.floor(target), ms = tempo.duration(index,automatic);
          const rest = (index+1-target)*ms;
          if (remaining < rest) { target += remaining/ms; break; }
          target = index+1;
          remaining -= rest;
        }
      }
      try {
        if (continuous || Math.floor(target) !== step) draw(target);
        else {
          position = target;
          if (opening && !reading.opening && step===0) describe(detail);
        }
      } catch (error) { pause(); throw error; }
    }
    function play() {
      if (disposed || frame || !end) return;
      if (position === stop) { reading.reset(); draw(start); }
      icon(go,'暂停','pause');
      frame = requestAnimationFrame(tick);
    }
    const seek = index => {
      if (disposed) return;
      const t = Math.max(0, Math.min(end, Number(index) || 0));
      position = continuous ? t : Math.trunc(t);
      setRange(position);
      pause();
      reading.reset();
      draw(position);
    };
    prev.onclick = () => seek(continuous ? Math.ceil(position)-1 : step-1);
    next.onclick = () => seek(step + 1);
    progress.oninput = () => seek(Number(progress.value));
    go.onclick = () => { if (frame) { pause(); tell(true); } else play(); };
    release = () => {
      disposed = true;
      pause();
      const cameraBar = row.querySelector('.mn-camera');
      if (cameraBar) row.after(cameraBar);
      row.remove();
      guide.dispose();
    };
    activeTrack={seek,pause,play,tell};
    seek(0);
    return { seek, pause, play,
      explain:describe,
      get position() { return continuous ? position : step; },
      get speed() { return rate; },
      set speed(value) { setRate(value); },
      get durationMs() { return tempo.at(end); },
      get elapsedMs() { return tempo.at(position); },
    };
  }
  const player = (count, render, delay) => playback(count,render,delay,false);
  const timeline = (count, render, delay) => playback(count,render,delay,true);
  Object.defineProperty(window,'MN',{value:Object.freeze({colors, onTheme, camera, player, timeline, sequence, focus})});
})();
