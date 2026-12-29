import { add, button, title } from '../src/features/interactive/elements';
import type { CreateScene } from '../src/features/interactive/contract';
import { bindParameters } from '../src/features/interactive/parameters';
import { bindTimeline } from '../src/features/interactive/timeline';
import { canvasHelp, canvasKeys } from '../src/features/interactive/gesture';
import { bindHeight } from '../src/features/interactive/stageSize';
import { bindPredictions } from '../src/features/interactive/prediction';
import { bindLesson } from '../src/features/interactive/lessonPanel';
import { Player, type Playback } from '../src/features/interactive/player';
import { definition, startingState, validateSpec, type FigureState } from '../src/features/interactive/state';
import { isComposingKey } from '../src/shared/keyboard';
import type { JourneyFigure } from '../src/features/replay/sharePacket';
import { start } from './standalone-start';

let serial=0;
export function bootScene(main: HTMLElement, create: CreateScene, data: JourneyFigure) {
  const checked = validateSpec(data.spec);
  if (!checked || !Number.isSafeInteger(data.version) || data.version < 1) throw new Error('图示内容无效');
  const spec = checked;
  const def = definition(spec);
  let initial = startingState(spec, data.state);
  const label = spec.title ?? def.title;
  const scope='figure-'+ ++serial+'-';
  const helpText=canvasHelp(spec);
  if (main.tagName === 'MAIN') document.title = label + ' · MindNova';
  main.dataset.kind = spec.kind;
  main.dataset.walk = String(!!spec.walk);
  const heading = add(main, 'div', 'figure-heading');
  add(heading, 'h1', '', label).id = scope+'heading';
  main.setAttribute('aria-labelledby', scope+'heading');
  add(heading, 'span', '', 'MindNova · 版本 ' + data.version);
  const goal = spec.goal && spec.goal !== label ? add(main,'div','figure-goal',spec.goal) : undefined;
  const head = add(main,'div','lesson-head');
  if (spec.nodes && spec.nodes.length >= 9) main.dataset.depth = spec.nodes.length > 16 ? 'long' : 'medium';
  const stage = add(main, 'div', 'figure-stage');
  const releaseGrip=bindHeight(add(main,'div','stage-grip'),stage);
  const gpu = add(stage, 'canvas');
  gpu.hidden = !def.rotate;
  gpu.setAttribute('aria-hidden', 'true');
  const canvas = add(stage, 'canvas');
  canvas.tabIndex = 0;
  title(canvas, label);
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-describedby', ['caption','description','reading','shortcuts'].map(key=>scope+key).join(' '));
  canvas.setAttribute('aria-keyshortcuts', canvasKeys);
  const description = add(main, 'span', '', helpText.description);
  description.id = scope+'description';
  description.hidden = true;

  const notes = add(main,'div','lesson-notes');
  const explain = bindLesson(head,notes,spec,()=>player);
  const line = add(main, 'div', 'figure-timeline');
  if (spec.walk) line.after(notes);
  const timeline=bindTimeline(line,()=>player,async()=>{
    if (document.fullscreenElement) {
      try { await document.exitFullscreen(); }
      catch { size(!!document.fullscreenElement); }
      return;
    }
    if (main.classList.contains('expanded')) { size(false); return; }
    try { await main.requestFullscreen(); } catch { size(true); }
  });
  const background: HTMLElement[] = [];
  const release = () => { for (const el of background.splice(0)) el.inert = false; };
  function size(full: boolean) {
    timeline.size(full);
    if (main.classList.contains('expanded') === full) return;
    main.classList.toggle('expanded', full);
    if (!full) {
      release();
      line.querySelector<HTMLElement>('[data-expand]')?.focus({preventScroll:true});
      return;
    }
    // 跟学内嵌图在不支持原生全屏的浏览器中也要隔离键盘焦点。
    for (let host=main; host.parentElement && host.parentElement!==document.body; host=host.parentElement) {
      for (const el of host.parentElement.children) {
        if (el !== host && el instanceof HTMLElement && !el.inert) {
          el.inert = true;
          background.push(el);
        }
      }
    }
  }
  size(false);
  const fullscreen = () => size(document.fullscreenElement === main);
  const escape = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && main.classList.contains('expanded') && !document.fullscreenElement
        && !e.defaultPrevented && !isComposingKey(e)) {
      e.preventDefault();
      size(false);
    }
  };
  const reading = add(main, 'div', 'figure-reading');
  reading.id = scope+'reading';
  reading.setAttribute('aria-atomic', 'true');
  const text = add(reading, 'span');
  const detail = add(reading, 'span');
  const tools = spec.kind === 'scene' ? add(main,'div','scene-tools') : null;
  const controls = add(main, 'fieldset', 'figure-options');
  const values=bindParameters(controls,tools,spec,()=>player);
  const caption = add(main, 'div', 'figure-caption', def.caption);
  caption.id = scope+'caption';
  const bottom = add(main, 'div', 'figure-actions');
  const reset = tools ? undefined : button(bottom, '重置', () => player.reset());
  function restore(source?: FigureState) {
    if (source) initial = startingState(spec, source);
    player.pause();
    player.sync(initial);
  }
  const revert = button(bottom, '返回导出时的状态', () => restore());
  const help = add(bottom, 'details');
  add(help, 'summary', '', '操作提示');
  add(help, 'p', '', helpText.instructions);
  // 折叠的 details 内容在部分浏览器的可访问树中不可见。
  const shortcuts = add(main, 'span', '', helpText.instructions);
  shortcuts.hidden = true;
  shortcuts.id = scope+'shortcuts';
  const error = add(main, 'div');
  error.setAttribute('role', 'alert');
  let quiz:ReturnType<typeof bindPredictions>;
  function display(value: Playback) {
    quiz?.update(value);
    const { state, playing, info, error: message } = value;
    const guide = state.tour.mode === 'guide';
    if (main.dataset.mode !== state.tour.mode) {
      main.dataset.mode = state.tour.mode;
      if (goal) goal.hidden = !!spec.walk && guide;
      caption.hidden = guide;
    }
    explain(state, !!message);
    const hideReading = !!spec.nodes && guide || !(info.text || info.detail);
    if (reading.hidden !== hideReading) reading.hidden = hideReading;
    timeline.update(spec, value);
    values(state.params,state.view,!!message);
    if (message) {
      error.textContent = message;
      revert.disabled = true;
      if (reset) reset.disabled = true;
      return;
    }
    const renderer = info.renderer ?? '';
    if (main.dataset.renderer !== renderer) main.dataset.renderer = renderer;
    if (main.dataset.playing !== String(playing)) {
      main.dataset.playing = String(playing);
      reading.setAttribute('aria-live', playing ? 'off' : 'polite');
    }
    if (text.textContent !== info.text) text.textContent = info.text;
    if (detail.textContent !== (info.detail ?? '')) detail.textContent = info.detail ?? '';
  }
  const player:Player = new Player(spec, initial, canvas, gpu, create, {
    display, change: () => {}, presented: () => { main.dataset.ready = 'true'; },
  });
  player.position=timeline.position;
  if (spec.logic?.probes?.length) {
    const question=add(main,'div','probe-question'), result=add(main,'div','probe-result');
    stage.before(question);stage.after(result);
    quiz=bindPredictions(question,stage,result,spec,player);
  }
  const hide = (event: PageTransitionEvent) => { if (!event.persisted) dispose(); };
  function dispose() {
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('keydown', escape);
    document.removeEventListener('fullscreenchange', fullscreen);
    release();
    releaseGrip();
    quiz?.dispose();
    player.dispose();
  }
  document.addEventListener('fullscreenchange', fullscreen);
  window.addEventListener('keydown', escape);
  window.addEventListener('pagehide', hide);
  return { current: () => player.current(), pause: player.pause, restore, dispose };

}

export function boot(create: CreateScene) {
  start<JourneyFigure>((main, data) => bootScene(main, create, data), '暂时不能在这个浏览器中运行交互图示。');
}
