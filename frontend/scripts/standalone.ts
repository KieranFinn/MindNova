import type { CreateScene } from '../src/features/interactive/contract';
import { bindLesson, timelineFor } from '../src/features/interactive/lessonPanel';
import { Player, type Playback } from '../src/features/interactive/player';
import { definition, startingState, validateSpec, visibleControls } from '../src/features/interactive/state';
import { isComposingKey, isSubmitKey } from '../src/shared/keyboard';

const symbols = {
  play: 'M7 4 L19 12 L7 20 Z', pause: 'M8 5 V19 M16 5 V19',
  step: 'M5 5 L15 12 L5 19 Z M19 5 V19',
  back: 'M14.5 5 L7.5 12 L14.5 19', next: 'M9.5 5 L16.5 12 L9.5 19',
  restart: 'M5 5 V19 M19 5 L8 12 L19 19 Z',
  forward: 'M3 5 L12 12 L3 19 Z M12 5 L21 12 L12 19 Z',
  minus: 'M5 12 H19', plus: 'M5 12 H19 M12 5 V19',
  home: 'M12 5 A7 7 0 1 0 12.01 5 Z M12 2 V7 M12 17 V22 M2 12 H7 M17 12 H22',
  expand: 'M4 10 V4 H10 M14 4 H20 V10 M20 14 V20 H14 M10 20 H4 V14',
  shrink: 'M4 10 H10 V4 M14 4 V10 H20 M14 20 V14 H20 M10 20 V14 H4',
};

function icon(button: HTMLButtonElement, key: keyof typeof symbols) {
  if (button.dataset.icon === key) return;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  path.setAttribute('d', symbols[key]);
  svg.appendChild(path);
  button.replaceChildren(svg);
  button.dataset.icon = key;
}

function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, label = '', name = '') {
  const el = document.createElement(tag);
  if (label) el.textContent = label;
  if (name) el.className = name;
  parent.appendChild(el);
  return el;
}
function title(el: HTMLElement, name: string) {
  el.setAttribute('aria-label', name);
  el.title = name;
}
function range(el: HTMLInputElement, name: string, min: number, max: number, step: number) {
  title(el, name);
  el.type = 'range';
  el.min = String(min);
  el.max = String(max);
  el.step = String(step);
}
function bootScene(main: HTMLElement, create: CreateScene) {
  const data = JSON.parse(document.getElementById('data')?.textContent ?? '{}');
  const checked = validateSpec(data.spec);
  if (!checked || !Number.isSafeInteger(data.version) || data.version < 1) throw new Error('图示内容无效');
  const spec = checked;
  const def = definition(spec);
  const initial = startingState(spec, data.state);
  const label = spec.title ?? def.title;
  document.title = label + ' · MindNova';
  main.dataset.kind = spec.kind;
  main.dataset.walk = String(!!spec.walk);
  const heading = add(main, 'div', '', 'figure-heading');
  add(heading, 'h1', label).id = 'heading';
  main.setAttribute('aria-labelledby', 'heading');
  add(heading, 'span', 'MindNova · 版本 ' + data.version);
  const goal = spec.goal && spec.goal !== label ? add(main,'div',spec.goal,'figure-goal') : undefined;
  const head = add(main,'div','','lesson-head');
  if (spec.nodes && spec.nodes.length >= 9) main.dataset.depth = spec.nodes.length > 16 ? 'long' : 'medium';
  const stage = add(main, 'div', '', 'figure-stage');
  const gpu = add(stage, 'canvas');
  gpu.hidden = !def.rotate;
  gpu.setAttribute('aria-hidden', 'true');
  const canvas = add(stage, 'canvas');
  canvas.tabIndex = 0;
  title(canvas, label);
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-describedby', 'caption description reading shortcuts');
  canvas.setAttribute('aria-keyshortcuts', 'Space PageUp PageDown Home ArrowLeft ArrowRight ArrowUp ArrowDown');
  const description = add(main, 'span');
  description.id = 'description';
  description.hidden = true;
  if (spec.kind === 'scene') description.textContent = spec.objects.filter(o=>o.name).map(o=>o.name).join('、');
  else if (spec.nodes) description.textContent = spec.nodes.join('、');
  else if (spec.values) description.textContent = spec.values
    .map((v, i) => (spec.labels?.[i] ?? '第 ' + (i + 1) + ' 项') + ' ' + v).join('，');

  const notes = add(main,'div','','lesson-notes');
  const explain = bindLesson(head,notes,spec,()=>player);
  const line = add(main, 'div', '', 'figure-timeline');
  if (spec.walk) line.after(notes);
  line.setAttribute('role', 'group');
  line.setAttribute('aria-label', '播放与视角');
  function button(symbol: keyof typeof symbols, label: string, action: () => void) {
    const b = add(line, 'button');
    icon(b, symbol);
    b.type = 'button';
    title(b, label);
    b.onclick = action;
    return b;
  }
  const play = button('play', '播放', () => player.toggle());
  play.className = 'figure-go';
  button('restart', '从头播放', () => player.restart());
  const back = button('back', '上一步', () => player.step(-1));
  const step = button('next', '下一步', () => player.step());
  const forward = button('forward','快进 10%',()=>player.forward());
  const rates=add(line,'select');
  title(rates,'播放倍速');
  for(const rate of [.25,.5,1,1.5,2,4])add(rates,'option',rate+'×').value=String(rate);
  rates.onchange=()=>player.rate(Number(rates.value));
  const progress = add(line, 'input');
  range(progress, '演示进度', 0, def.maxStep, 1);
  progress.oninput = () => player.jump(progress.valueAsNumber);
  const count = add(line, 'span', '', 'figure-count');
  button('minus', '缩小', () => player.zoom(.8));
  button('home', '视角复位', () => player.home());
  button('plus', '放大', () => player.zoom(1.25));
  const expand = button('expand', '全屏查看', async () => {
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); }
      catch { size(!!document.fullscreenElement); }
      return;
    }
    if (main.classList.contains('expanded')) { size(false); return; }
    try { await main.requestFullscreen(); } catch { size(true); }
  });
  function size(full: boolean) {
    title(expand, full ? '退出全屏' : '全屏查看');
    icon(expand, full ? 'shrink' : 'expand');
    expand.setAttribute('aria-expanded', String(full));
    main.classList.toggle('expanded', full);
  }
  size(false);
  document.addEventListener('fullscreenchange', () => size(!!document.fullscreenElement));
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !document.fullscreenElement && !isComposingKey(e)) size(false);
  });
  const reading = add(main, 'div', '', 'figure-reading');
  reading.id = 'reading';
  reading.setAttribute('aria-atomic', 'true');
  const text = add(reading, 'span');
  const detail = add(reading, 'span');
  const tools=add(main,'div','','scene-tools');
  const parts=add(tools,'select');
  title(parts,'选择部件');
  add(parts,'option','全部部件').value='-1';
  if (spec.kind === 'scene') spec.objects.forEach((item,i)=>{
    if (item.name) add(parts,'option',item.name).value=String(i);
  });
  parts.hidden=spec.kind!=='scene';
  parts.onchange=()=>player.inspect(Number(parts.value));
  const focus=add(tools,'button','定位部件');
  focus.onclick=()=>player.center();
  const labels=add(tools,'button','隐藏标注');
  labels.hidden=spec.kind!=='scene';
  labels.onclick=()=>player.labels();
  add(tools,'button','重置','scene-reset').onclick=()=>player.reset();
  const controls = add(main, 'fieldset', '', 'figure-options');
  controls.setAttribute('aria-label', '调节图示参数');
  const values: ((state: Record<string, number>) => void)[] = [];
  for (const c of visibleControls(spec)) {
    const box = add(controls, 'div', '', 'figure-option');
    box.title = c.hint ?? '';
    add(box, 'span', c.label + (c.unit ? ' ' + c.unit : ''));
    {
      const slider = add(box, 'input');
      range(slider, c.label, c.min, c.max, c.step);
      slider.oninput = () => player.parameter(c.key, slider.valueAsNumber);
      const field = add(box, 'input');
      range(field, c.label + '数值', c.min, c.max, c.step);
      field.type = 'number';
      field.inputMode = 'decimal';
      field.oninput = () => {
        const n = field.valueAsNumber;
        if (n >= c.min && n <= c.max) player.parameter(c.key, n);
      };
      field.onblur = () => {
        player.parameter(c.key, field.valueAsNumber);
        field.value = String(player.current().params[c.key]);
      };
      field.onkeydown = event => { if (isSubmitKey(event)) field.blur(); };
      values.push(params => {
        slider.value = String(params[c.key]);
        if (document.activeElement !== field) field.value = String(params[c.key]);
      });
    }
  }
  controls.hidden = !values.length;
  const caption = add(main, 'div', def.caption, 'figure-caption');
  caption.id = 'caption';
  const bottom = add(main, 'div', '', 'figure-actions');
  const revert = add(bottom, 'button', '返回导出时的状态');
  revert.onclick = () => { player.pause(); player.sync(initial); };
  const countTargets = () => spec.kind === 'scene' ? spec.objects.length : spec.nodes?.length ?? spec.values?.length ?? 0;
  const help = add(bottom, 'details');
  add(help, 'summary', '操作提示');
  const instructions = add(help, 'p');
  const shortcuts = add(main, 'span');
  shortcuts.hidden = true;
  shortcuts.id = 'shortcuts';
  const error = add(main, 'div');
  error.setAttribute('role', 'alert');
  function display({ state, playing, info, error: message }: Playback) {
    main.dataset.mode = state.tour.mode;
    if (goal) goal.hidden=!!spec.walk && state.tour.mode==='guide';
    explain(state,!!message);
    caption.hidden=state.tour.mode==='guide';
    reading.hidden=!!spec.nodes && state.tour.mode==='guide' || !(info.text || info.detail);
    rates.value=String(state.view.rate??1);
    parts.value=String(state.view.selected);
    focus.hidden=spec?.kind!=='scene'||state.view.selected<0;
    labels.textContent=state.view.labels===0?'显示标注':'隐藏标注';
    if (message) {
      error.textContent = message;
      controls.disabled = revert.disabled = true;
      line.querySelectorAll('button, input').forEach(control => {
        if (control !== expand) control.setAttribute('disabled', '');
      });
      return;
    }
    main.dataset.renderer = info.renderer ?? '';
    if (main.dataset.playing !== String(playing)) {
      main.dataset.playing = String(playing);
      icon(play, playing ? 'pause' : 'play');
      reading.setAttribute('aria-live', playing ? 'off' : 'polite');
    }
    const clock = timelineFor(spec,def,state);
    if (progress.max !== String(clock.max)) progress.max=String(clock.max);
    progress.value=String(clock.value);
    progress.setAttribute('aria-valuetext',clock.spoken);
    if (count.textContent !== clock.count) count.textContent=clock.count;
    title(play,playing?'暂停':clock.blocked?'请先选择路径':'播放');
    title(back,clock.raw?'上一帧':'上一步');
    title(step,clock.raw?'下一帧':'下一步');
    icon(step,clock.raw?'step':'next');
    play.disabled=clock.blocked;
    back.disabled=clock.first;
    step.disabled=clock.last;
    forward.disabled=clock.finished;
    if (text.textContent !== info.text) text.textContent = info.text;
    if (detail.textContent !== (info.detail ?? '')) detail.textContent = info.detail ?? '';
    values.forEach(sync => sync(state.params));
  }
  const player:Player = new Player(spec, initial, canvas, gpu, create, {
    display, change: () => {}, presented: () => { main.dataset.ready = 'true'; },
  });
  instructions.textContent = (def.rotate ? '拖动旋转，按住 Shift 拖动平移。' : '拖动平移。')
    + '双指捏合或按住 ⌘ / Ctrl 滚动缩放。聚焦图示后，空格播放或暂停，Page Up / Page Down 单步，方向键移动，+ / − 缩放，Home 复位。'
    + (countTargets() ? '按 [ 或 ] 依次选取对象。' : '');
  // 折叠的 details 内容在部分浏览器的可访问树中不可见。
  shortcuts.textContent = instructions.textContent;
  canvas.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || isComposingKey(event) || controls.disabled) return;
    const key = event.key;
    if (key === ' ') { if (!event.repeat) player.toggle(); }
    else if (key === 'PageDown' || key === 'PageUp') player.step(key === 'PageDown' ? 1 : -1);
    else if ((key === '[' || key === ']') && countTargets()) {
      player.pause();
      const state = player.current(), n = countTargets();
      const before = spec.nodes ? state.tour.path[state.tour.index] : state.view.selected;
      const next = before < 0 || before >= n ? (key === '[' ? n - 1 : 0) : (before + (key === '[' ? -1 : 1) + n) % n;
      player.inspect(next);
    } else return;
    event.preventDefault();
  });
  window.addEventListener('pagehide', event => { if (!event.persisted) player.dispose(); });
}

export function boot(create: CreateScene) {
  const main = document.querySelector('main')!;
  try { bootScene(main, create); }
  catch { main.textContent = '暂时不能在这个浏览器中运行交互图示。'; }
}
