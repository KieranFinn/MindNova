import { offlineDocument, type Runtime } from '../src/features/interactive/offlineDocument';
import { add, button as control } from '../src/features/interactive/elements';
import { singlePress } from '../src/shared/keyboard';
import type { bootScene } from './standalone';
import { start } from './standalone-start';
import { choiceText, forkJourney, outcome, packet, values, type Journey, type JourneyChapter,
  type JourneyFigure, type JourneyEntry } from '../src/features/replay/sharePacket';
import { publicText } from '../src/features/replay/shareText';

type Renderer = (main: HTMLElement, data: JourneyFigure) => ReturnType<typeof bootScene>;

function button(parent: HTMLElement, text: string, action: () => void, css = '') {
  return control(parent, text, action, 'action ' + css);
}

function focus(target: HTMLElement) {
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'nearest'});
}

/** 另存时重建空白文档，只复制当前允许执行的本地程序与样式。绝不复制页面上的原始数据或旧 DOM。 */
function runtime(): Runtime {
  const js = document.currentScript?.textContent ?? '';
  const css = document.querySelector('style')?.textContent ?? '';
  const policy = document.querySelector<HTMLMetaElement>('meta[http-equiv="Content-Security-Policy"]')?.content ?? '';
  const jsHash = policy.match(/script-src 'sha256-([A-Za-z0-9+/=]+)'/)?.[1] ?? '';
  const cssHash = policy.match(/style-src 'sha256-([A-Za-z0-9+/=]+)'/)?.[1] ?? '';
  return {js, css, jsHash, cssHash};
}
function download(copy: Journey, name: string, bundle: Runtime) {
  if (!bundle.js || !bundle.css || !bundle.cssHash || !bundle.jsHash) throw Error();
  const html = offlineDocument(document.documentElement.dataset.theme ?? 'light', 'journey', copy, bundle);
  const url = URL.createObjectURL(new Blob([html], {type: 'text/html;charset=utf-8'}));
  const link = document.createElement('a');
  try {
    link.download = 'MindNova ' + name + '.html';
    link.href = url;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

function reader(main: HTMLElement, data: Journey, renderer?: Renderer) {
  const bundle = runtime();
  let { chapters } = data;
  if (data.format !== 'mindnova-journey' || data.version !== 1 || !Array.isArray(chapters) || !chapters.length) {
    throw Error();
  }
  let entries: JourneyEntry[] = chapters.map((_,i) => data.progress?.entries?.[i] ?? {});
  const identity = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
  let ownId = data.progress?.copyId;
  const anchor = location.hash.match(/^#chapter-([1-9]\d*)$/);
  let index = anchor ? Number(anchor[1])-1 : data.progress?.index ?? 0;
  if (!Number.isInteger(index) || !chapters[index]) index = 0;
  const watched = new Set<number>();
  let watch = false;
  let dispose = () => {};
  let retain = () => {};

  // 草稿只保留在当前文件的内存里，另存和分支始终只读已提交的 entries。
  type Draft = Partial<Record<'prediction' | 'note' | 'idea', string>>;
  const drafts: Draft[] = [];
  const top = add(main, 'header', 'journey-bar');
  const title = add(top, 'strong');
  const mode = add(top, 'div', 'row');
  const view = button(mode, '观看', () => { if (!watch) go(index, true); });
  const study = button(mode, '跟学', () => { if (watch) go(index, false); });
  const nav = add(main, 'nav', 'row');
  nav.setAttribute('aria-label','章节');
  const previous = button(nav, '上一步', () => go(index-1));
  const picker = add(nav, 'select');
  picker.setAttribute('aria-label','跳到章节');
  picker.onchange = () => go(Number(picker.value));
  const next = button(nav, '下一步', () => go(index+1));
  const progress = add(main,'progress');
  progress.setAttribute('aria-label','当前位置');
  const body = add(main,'div');

  function go(to: number, viewing = watch, target?: string) {
    if (!chapters[to]) return;
    dispose();
    dispose = retain = () => {};
    index = to;
    watch = viewing;
    if (watch) watched.add(index);
    title.textContent = chapters[to].publication ? 'MindNova · 演进回放' : 'MindNova · 离线片段';
    view.setAttribute('aria-pressed',String(watch));
    study.setAttribute('aria-pressed',String(!watch));
    if (picker.length !== chapters.length) {
      picker.replaceChildren();
      chapters.forEach((item,i) => add(picker,'option','',(i+1)+' / '+chapters.length+'　'+item.label).value = String(i));
      progress.max = chapters.length;
    }
    picker.value = String(index);
    previous.disabled = !index;
    next.disabled = index === chapters.length-1;
    progress.value = index + 1;
    body.replaceChildren();
    draw(body, chapters[to], entries[to]);
    const selected = target && body.querySelector<HTMLElement>(target);
    if (selected) focus(selected);
    else {
      if (!nav.contains(document.activeElement) && !top.contains(document.activeElement)) {
        body.querySelector('h2')?.focus({preventScroll:true});
      }
      window.scrollTo(0,0);
    }
  }

  function draw(main: HTMLElement, c: JourneyChapter, entry: JourneyEntry) {
    const pending: Draft = drafts[index] ??= {};
    function field(root: HTMLElement, key:keyof Draft, label:string, placeholder:string) {
      const el = add(root,'textarea');
      el.rows = 2;
      el.maxLength = 3000;
      el.setAttribute('aria-label',label);
      el.placeholder = placeholder;
      el.autocomplete = 'off';
      el.value = pending[key] ?? '';
      el.addEventListener('input',()=>{ pending[key] = el.value; });
      return el;
    }
    const seen = () => !!entry.revealed || watched.has(index) || !!entry.guesses?.length || !!entry.consulted;
    const shown = watch || !!entry.revealed;
    add(main, 'p', 'subtle', watch ? '原记录只读。切到跟学可先预测、尝试或写下自己的想法。'
      : '先自己尝试，再和记录对照。你的作答只存在这份副本中。');
    const heading = add(main, 'h2', '', c.label + (c.version ? ' · 版本 ' + c.version : ''));
    heading.tabIndex = -1;
    if (c.publication) add(main, 'p', 'edition', c.publication.provenance + '　·　' + c.publication.code + ' / ' + c.publication.revision);
    if (c.text) add(main, 'p', 'prose', c.text);
    if (c.baseline) add(main, 'p', 'metric', '初值　' + values(c.baseline));
    if (c.baselineReadings?.length) add(main, 'p', 'metric', '初值读数　' + c.baselineReadings.join('　'));
    if (c.references?.length) {
      const refs = add(main, 'div', 'row subtle');
      add(refs, 'span', '', '相关章节');
      c.references.filter(n => n > 0 && n <= index).forEach(n => button(refs,String(n),()=>go(n-1)));
    }
    c.notes?.forEach(note => add(main, 'p', 'subtle', note));
    const result = outcome(c);
    const quiz = c.kind === 'exercise' && !!c.options;
    if (quiz) {
      const split = c.fork && c.options?.length === 2;
      if (split) add(main, 'div', 'fork-question', c.fork);
      const choices = add(main, 'div', split ? 'options fork' : 'options');
      c.options!.forEach((_,n) => {
        const marked = shown && c.correct === n;
        const item = button(choices,choiceText(c,n) + (marked ? '　✓' : ''),() => {
          (entry.guesses ??= []).push({choice:n, seen:seen()});
          reveal();
        },marked ? 'right' : '');
        item.disabled = !!shown;
      });
      if (!watch) entry.guesses?.forEach((g,i) => {
        const match = c.correct === g.choice;
        add(main, 'p', 'metric', (i+1) + ' · ' + (g.seen ? '看过解析后' : '首次尝试') + '　'
          + choiceText(c,g.choice) + (match ? '　与参考答案一致' : '　与参考答案不同'));
      });
    }
    let swap: HTMLButtonElement | undefined;
    if (c.figure && (!quiz || shown)) {
      const host = add(main, 'section', 'figure-body');
      const figure = c.figure;
      const initial = c.baseline ? { ...figure.state, params:c.baseline } : figure.state;
      let original = watch;
      const state = () => original ? figure.state : entry.simulation ?? initial;
      try {
        if (!renderer) throw Error();
        const player = renderer(host, { ...figure, state: state() });
        retain = () => { if (!original) entry.simulation = player.current(); };
        dispose = () => { retain(); player.dispose(); };
        if (!watch && !quiz) {
          const tools = add(main, 'div', 'row');
          const toggle = button(tools,'查看记录现场',()=>{
            retain();
            original = !original;
            player.restore(state());
            toggle.textContent = original ? '回到我的试调' : '查看记录现场';
            record.hidden = original;
          });
          swap = toggle;
          swap.hidden = !shown;
          const record = button(tools,'记下这次试调', () => {
            player.pause();
            const { params, time } = player.current();
            const reading = publicText(host.querySelector('.figure-reading')?.textContent, 240);
            const row = {params:{...params},time,seen:seen(),reading};
            (entry.observations ??= []).push(row);
            observe(row);
            changed();
          });
          record.onkeydown = singlePress;
        }
      } catch {
        host.textContent = '当前环境无法还原画面，可查看文字与记录数据。';
      }
      if (!quiz) add(main, 'p', 'subtle', '试调由本地播放器重新计算。对照时请以原记录读数为准。');
    }
    const log = add(main,'div');
    log.setAttribute('aria-live','polite');
    function observe(o:NonNullable<JourneyEntry['observations']>[number]) {
      add(log, 'p', 'metric', [
        o.seen ? '对照后的观察' : '我的试调', values(o.params), o.time + ' 秒', o.reading,
      ].filter(Boolean).join('　'));
    }
    if (!watch) entry.observations?.forEach(observe);
    const comparison = add(main,'div');
    function reveal() {
      entry.revealed = true;
      if (quiz) { go(index,watch,'article'); return; }
      if (swap) swap.hidden = false;
      comparison.replaceChildren();
      const answer = describe(comparison, true);
      if (answer) focus(answer);
      changed();
    }
    function describe(parent:HTMLElement, visible:boolean) {
      if (!watch && entry.prediction) add(parent, 'p', 'prose', '我的预测\n' + entry.prediction);
      if (!visible && result) {
        const input = quiz ? undefined : field(parent,'prediction','我的预测',c.kind === 'experiment' ? '如果只改变一个量，你预计会怎样？' : '我会怎样回答？');
        button(parent,quiz ? '直接看解析' : '和记录对照', () => {
          if (input?.value.trim() && !entry.prediction) entry.prediction = publicText(input.value);
          delete pending.prediction;
          reveal();
        },quiz ? 'quiet' : 'primary');
      }
      const answer = visible && result ? add(parent,'article') : undefined;
      if (answer) {
        answer.tabIndex = -1;
        add(answer, 'h3', '', quiz ? '答案与解析' : c.publication ? '回看这次取舍' : '当时的记录');
        add(answer, 'p', 'prose', result);
        if (quiz && !watch) button(answer,'再答一次',()=>{
          watched.add(index);
          entry.revealed = false;
          go(index,watch,'.options button');
        });
      }
      if (c.publication && (!result || visible)) {
        const evidence = add(parent,'details');
        add(evidence, 'summary', '', '材料与依据');
        c.publication.basis.forEach(item => add(evidence, 'p', 'subtle', item));
      }
      if (c.figure && (visible || !quiz && c.kind !== 'experiment')) {
        const details = add(parent,'details');
        add(details, 'summary', '', '图解数据与版本');
        details.ontoggle = () => {
          if (details.open && !details.querySelector('pre')) add(details, 'pre', '', JSON.stringify(c.figure,null,2));
        };
      }
      return answer;
    }
    describe(comparison,shown);
    if (!watch) {
      const notes = add(main,'div');
      notes.setAttribute('aria-live','polite');
      function append(text:string) {
        if (!notes.childElementCount) add(notes, 'h3', '', '我的观察');
        add(notes, 'p', 'prose', text);
      }
      entry.notes?.forEach(append);
      const note = field(main,'note','添加观察','写下新发现或下一次要验证的问题');
      const record = button(main,'追加观察',() => {
        const text=publicText(note.value);
        if (!text) return;
        (entry.notes ??= []).push(text);
        append(text);
        note.value = pending.note = '';
        record.disabled = true;
        changed();
        focus(note);
      });
      record.disabled = !note.value.trim();
      note.oninput = () => { record.disabled = !note.value.trim(); };
    }
    const foot = add(main,'footer');
    const actions = add(foot, 'div', 'row');
    if (index+1 < chapters.length) button(actions,'继续下一步',()=>go(index+1),'primary');
    if (!watch) button(actions,'另存进度', () => save());
    const branch = add(foot,'details');
    add(branch, 'summary', '', '从这里开始我的探索');
    add(branch, 'p', 'subtle', '仅保留前 ' + (index+1) + ' 步及对应个人记录。后面的章节不会写入新文件。');
    const idea = field(branch,'idea','分支问题','接下来我想探索……');
    button(branch,'另存独立分支', () => save(publicText(idea.value) || '从这里继续探索'));
    const status = add(foot, 'p', 'subtle');
    status.setAttribute('role','status');
    function changed() {
      forget.hidden = false;
      status.textContent = '';
    }
    function save(topic?: string) {
      try {
        retain();
        const mine = entries.map((e,i) => watched.has(i) ? {...e, consulted:true} : e);
        const copy = topic ? forkJourney(chapters,mine,index,topic,identity())
          : packet(chapters,{index,entries:mine,copyId:ownId ??= identity()});
        download(copy, topic ? '独立分支' : '我的跟学', bundle);
        forget.hidden = false;
        status.textContent = '已请求保存到本机。请保留新文件。';
      } catch { status.textContent = '无法另存，请在支持下载的浏览器中打开本文件。'; }
    }
    const forget = add(foot, 'details');
    forget.hidden = !ownId && !watched.size && !entries.some(e => Object.keys(e).length);
    add(forget, 'summary', '', '清除本页个人记录');
    add(forget, 'p', 'subtle', '清空本页的作答、试调、笔记和个人分支。已下载的文件和作者原件不受影响。');
    button(forget, '确认清空', () => {
      const first = chapters.findIndex(item => item.kind === 'personal');
      if (first > 0) chapters = chapters.slice(0,first);
      entries = chapters.map(() => ({}));
      drafts.length = 0;
      ownId = undefined;
      watched.clear();
      go(0,false);
    });
    add(foot, 'p', 'subtle', '仅本地运行。另存会包含已提交的个人记录，关闭前请保存。答案只在界面隐藏。');
  }
  go(index);
}

export function bootJourney(renderer?: Renderer) {
  start<Journey>((main, data) => reader(main, data, renderer),
    '此版本无法交互。可在禁用脚本的环境中打开原文件，展开文字与数据。');
}
