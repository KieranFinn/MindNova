'use strict';
const $ = name => document.getElementById(name);
const db = JSON.parse($('data').textContent);
const kinds = { native: 'macOS', video: '浏览器', console: '命令行' };
const states = { passed: '通过', failed: '未通过', cancelled: '中断', observed: '含故障演练', incomplete: '部分未验证', skipped: '跳过', timedOut: '超时', interrupted: '已中断', unverified: '未验证' };
const modes = { live: '真实 API', replay: '模型回放', stress: '压力测试', mac: 'macOS', android: 'Android WebView', local: '本机检查' };
const fmt = new Intl.DateTimeFormat('zh-CN', { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false });
const n = v => new Intl.NumberFormat('zh-CN').format(v);
const host = db.directory + '/';
const all = [], byId = new Map();
const list = $('list'), main = $('main'), view = $('viewer'), query = $('query');
const controls = { source: $('source'), medium: $('medium') };
let cue = {}, current, visible = [], scope = 'focus', nextFrame = 0, play, setRate, time = 0, picture = 0;
const mobile = () => matchMedia('(max-width:970px)').matches;
const pathFor = (folder, name) => host + folder + '/' + encodeURIComponent(name);
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text !== null && text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function action(text, fn, cls) {
  const b = el('button', text, cls);
  b.type = 'button'; b.addEventListener('click', fn); return b;
}
function link(text, href) {
  const a = el('a', text);
  a.href = href; a.rel = 'noopener'; a.target = '_blank';
  return a;
}
function stamp(seconds) {
  const v = Math.max(0, Math.floor(seconds));
  return Math.floor(v / 60) + ':' + String(v % 60).padStart(2, '0');
}
function poster(item) {
  const img = el('img');
  img.alt = ''; img.width = 126; img.height = 84; img.loading = 'lazy';
  img.src = item.cover ? pathFor('截图', item.cover) : pathFor('媒体', item.poster);
  return img;
}
for (const run of db.runs) {
  const common = [run.name, run.title, run.note, modes[run.mode]].join(' ');
  const headline = run.rank < 999 || run.title !== run.name;
  for (const [i, item] of run.items.entries()) {
    const log = item.kind === 'console' ? run.logs.find(line => line.key === item.id) : null;
    const status = item.state || run.status;
    const primary = run.featured ? run.featured === item.id : i === 0;
    const rank = primary ? run.rank : 999;
    const label = (primary && headline) ? run.title : item.kind === 'console' && log === run.logs[0] ? run.title + ' · 命令输出' : item.title;
    const index = [common, label, item.title, item.tag, kinds[item.kind], log?.command, log?.events.map(e => e[1]).join('')].join(' ').toLowerCase();
    const row = { run, item, log, label, index, rank, status: item.kind === 'console' && log === run.logs[0] ? run.status : status };
    all.push(row); byId.set(item.id, row);
  }
}
$('version').textContent = db.version;
$('totals').textContent = n(db.counts.video + db.counts.native) + ' 段录像　' + n(db.counts.console) + ' 份日志　' + n(db.counts.pictures) + ' 张截图';
$('acceptance').hidden = !db.acceptance;
const picks = all.filter(row => row.rank < 999).sort((a, b) => a.rank - b.rank);
const options = ['focus', 'final', 'all', 'failed'];
const notes = {
  focus: '从核心流程开始，可随时换到全部记录。',
  final: '只列验收批次。Android 录像来自系统 WebView，Windows 和 Android 完整安装包尚待验证。',
  all: '按开始时间倒序，包含开发中的失败、修复与复测。',
  failed: '含故障注入、修复前的测试和启动失败。请与新版验收分开看。'
};
function urlFor(id) {
  const params = new URLSearchParams({ id, view: scope });
  if (cue.id === id && cue.find) params.set('find', cue.find);
  if (cue.id === id && cue.at > 0) params.set('t', String(cue.at));
  if (query.value.trim()) params.set('q', query.value.trim());
  for (const name of Object.keys(controls)) if (controls[name].value !== 'all') params.set(name, controls[name].value);
  return '#' + params.toString();
}
function sync() {
  try { history.replaceState(null, '', urlFor(current?.item.id || '')); } catch {}
}
function changeScope(next) {
  scope = next;
  query.value = '';
  for (const sel of Object.values(controls)) sel.value = 'all';
  filter(); sync();
}
function entry(row) {
  const { item, run, status } = row;
  const a = el('a', null, 'entry');
  a.dataset.id = item.id; a.href = urlFor(item.id);
  if (current === row) a.setAttribute('aria-current', 'true');
  a.title = row.label + ' · ' + run.name;
  a.addEventListener('click', e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    show(row);
    if (mobile()) { main.scrollIntoView({ block:'start' }); $('title').focus({ preventScroll:true }); }
  });
  const thumb = el('span', null, 'thumb');
  thumb.setAttribute('aria-hidden', 'true');
  thumb.append(item.poster ? poster(item) : el('span', '>_'), el('time', stamp(item.seconds)));
  const copy = el('span', null, 'textcol');
  const meta = el('small');
  const mark = item.kind === 'native' ? kinds.native : run.mode === 'local' ? kinds[item.kind] : modes[run.mode];
  meta.append(el('span', mark));
  if (run.stage === 'final') meta.append(el('span', '验收'));
  else if (run.mode === 'local' || run.mode === 'mac') meta.append(el('span', fmt.format(new Date(run.at)).split(' ').at(-1)));
  else if (item.kind === 'console') meta.append(el('span', '日志'));
  meta.append(el('span', states[status] || '已保存', 'status ' + status));
  copy.append(el('strong', row.label), meta); a.append(thumb, copy);
  return a;
}
function movement() {
  const i = visible.indexOf(current);
  $('prev').disabled = i <= 0;
  $('next').disabled = i + 1 >= visible.length;
}
function filter() {
  const words = query.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const src = controls.source.value, kind = controls.medium.value;
  visible = (scope === 'focus' ? picks : all).filter(({ run, item, status, index }) =>
    (scope !== 'final' || run.stage === 'final') &&
    (scope !== 'failed' || ['failed', 'cancelled', 'timedOut', 'interrupted'].includes(status)) &&
    (src === 'all' || run.mode === src || (src === 'mac' && item.kind === 'native')) &&
    (kind === 'all' || item.kind === kind) && words.every(k => index.includes(k)));
  $('total').textContent = n(visible.length) + ' 条';
  $('list-note').textContent = notes[scope];
  for (const b of $('filters').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.filter === scope));
  const fragment = document.createDocumentFragment();
  for (const row of visible) fragment.append(entry(row));
  if (!visible.length) {
    const no = el('div', null, 'empty');
    no.append(el('p', '没有匹配的测试。'), action('清空筛选并查看全部', () => changeScope('all')));
    fragment.append(no);
  }
  list.replaceChildren(fragment); list.scrollTop = 0;
  movement();
}
function consolePlayer(row) {
  const shell = el('div', null, 'shell'), log = row.log, events = log.events;
  const pre = el('pre'); pre.tabIndex = 0;
  const bar = el('div', null, 'transport');
  const slider = el('input');
  slider.type = 'range'; slider.min = '0'; slider.max = String(Math.max(.01, log.seconds)); slider.step = '.01';
  slider.name = 'position'; slider.setAttribute('aria-label', '命令回放进度');
  const total = Math.max(Number(slider.max), events.at(-1)?.[0] || 0), timeLabel = el('span');
  slider.max = String(total);
  let playing = false, cursor = 0, text = '', then = 0;
  const button = action('重播', () => play());
  function render(to, follow) {
    if (to < time) { cursor = 0; text = ''; }
    time = Math.max(0, Math.min(to, total));
    const before = cursor;
    while (cursor < events.length && events[cursor][0] <= time) text += events[cursor++][1];
    if (before !== cursor || !cursor) {
      pre.textContent = text || (events.length ? '等待第一条命令输出…' : '本次命令没有产生文本输出。');
      if (follow) pre.scrollTop = pre.scrollHeight;
    }
    slider.value = String(time);
    timeLabel.textContent = stamp(time >= total ? Math.ceil(total) : time) + ' / ' + stamp(Math.ceil(total));
    if (time >= total) playing = false;
    button.textContent = playing ? '暂停' : time >= total ? '重播' : '播放';
  }
  function tick(at) {
    if (!playing) return;
    const dt = Math.max(0, at - then) / 1000;
    then = at;
    render(time + dt * Number($('speed').value), true);
    if (playing) nextFrame = requestAnimationFrame(tick);
  }
  play = () => {
    cancelAnimationFrame(nextFrame);
    playing = !playing;
    if (time >= total) render(0, true);
    then = performance.now();
    render(time, true);
    if (playing) nextFrame = requestAnimationFrame(tick);
  };
  setRate = () => {};
  slider.oninput = () => render(Number(slider.value), true);
  const jump = action('下一行', () => render(events[cursor]?.[0] ?? total, true));
  bar.append(button, slider, timeLabel, jump);
  shell.append(el('h2', '$ ' + log.command), pre, bar); view.append(shell);
  render(total, true);
  const word = cue.id === row.item.id && cue.find;
  const offset = word ? text.indexOf(word) : -1;
  if (offset >= 0) {
    const from = text.lastIndexOf('\n', offset) + 1, to = text.indexOf('\n', offset);
    const end = to < 0 ? text.length : to;
    const mark = el('mark', text.slice(from, end));
    pre.replaceChildren(text.slice(0, from), mark, text.slice(end));
    pre.scrollTop += mark.getBoundingClientRect().top - pre.getBoundingClientRect().top - pre.clientHeight * .38;
    pre.setAttribute('aria-label', '已定位到 ' + word);
  }
}
function movie(row) {
  const file = row.item, player = el('video');
  player.controls = false; player.playsInline = true; player.preload = 'metadata';
  player.setAttribute('aria-label', row.label); player.setAttribute('aria-describedby', 'description');
  player.poster = file.cover ? pathFor('截图', file.cover) : pathFor('媒体', file.poster);
  const formats = [[file.file,'video/mp4'], [file.original,'video/webm']].filter(p => p[0]);
  let misses = 0;
  for (const [name, mime] of formats) {
    const source = el('source'); source.type = mime; source.src = pathFor('媒体', name);
    source.addEventListener('error', () => {
      if (++misses === formats.length && player.isConnected) view.append(el('p','无法载入画面，请用下方的链接直接打开 MP4。','warning'));
    });
    player.append(source);
  }
  play = () => { if (player.paused) player.play().catch(() => {}); else player.pause(); };
  const start = action('', () => play(), 'begin');
  const cover = poster(file);
  cover.loading = 'eager'; cover.fetchPriority = 'high'; cover.width = file.width; cover.height = file.height;
  const caption = el('span', '播放录像　' + stamp(Math.ceil(file.seconds)));
  start.append(cover, caption);
  start.setAttribute('aria-label', '播放录像 · ' + row.label);
  player.addEventListener('playing', () => {
    const focused = start === document.activeElement;
    player.controls = true;
    start.remove();
    if (focused) player.focus({ preventScroll:true });
  }, { once:true });
  view.append(player, start);
  setRate = () => { player.playbackRate = Number($('speed').value); };
  player.addEventListener('loadedmetadata', () => {
    if (current !== row) return;
    setRate();
    if (cue.id === file.id && cue.at > 0 && cue.at < player.duration) {
      player.currentTime = cue.at;
      player.addEventListener('seeked', () => {
        start.classList.add('at');
        caption.textContent = '从 ' + stamp(cue.at) + ' 播放';
      }, { once: true });
    }
  });
  setRate();
  if (!file.chapters) return;
  const buttons = file.chapters.map(step => action(stamp(step.time) + '  ' + step.name, () => {
    cue = { id: file.id, at: step.time }; sync();
    player.currentTime = step.time; player.play().catch(() => {});
  }));
  $('chapters').append(...buttons);
  player.ontimeupdate = () => {
    let active = -1;
    file.chapters.forEach((s, i) => { if (s.time <= player.currentTime) active = i; });
    buttons.forEach((b, i) => b.setAttribute('aria-current', String(i === active)));
  };
}
function pic(index) {
  const shots = current.run.pictures;
  picture = (index + shots.length) % shots.length;
  const selected = shots[picture];
  const target = pathFor('截图', selected.file);
  $('large').src = $('full').href = target;
  $('large').alt = selected.title;
  $('picture-title').textContent = (picture + 1) + ' / ' + shots.length + '　' + selected.title;
  $('left').disabled = $('right').disabled = shots.length < 2;
  if (!$('zoom').open) $('zoom').showModal();
}
function attachments(row) {
  const { run, item } = row;
  const links = $('links'), shots = $('gallery'), logs = $('logrows');
  logs.replaceChildren(); shots.replaceChildren(); links.replaceChildren();
  $('logs').open = false;
  if (item.original) links.append(link('浏览器原片 WebM ↗', pathFor('媒体', item.original)));
  for (const r of run.reports) {
    links.append(link(r.title + ' · ' + (states[r.status] || '报告') + ' ↗', pathFor('报告', r.path + '.html')),
      link('JSON ↗', pathFor('报告', r.path + '.json')));
  }
  const siblings = run.items.filter(m => m.kind !== 'console');
  if (siblings.length > 1) links.append(action('本组 ' + siblings.length + ' 段录像', () => {
    changeScope('all'); query.value = run.name; filter(); sync();
    if (mobile()) $('catalog').scrollIntoView();
  }));
  for (const l of run.logs) {
    const unit = el('div', null, 'log-unit'), tools = el('div', null, 'log-actions');
    tools.append(el('span', l.title), action('按时间回放', () => { show(byId.get(l.key)); main.scrollIntoView(); }),
      link('打开日志 ↗', pathFor('日志', l.key + '.txt')), link('时间戳 ↗', pathFor('日志', l.key + '.jsonl')));
    const text = el('pre', l.events.map(e => e[1]).join('') || '没有文本输出。'); text.tabIndex = 0;
    unit.append(tools, text); logs.append(unit);
  }
  for (const [idx, shot] of run.pictures.entries()) {
    const b = action('', () => pic(idx));
    const img = el('img'); img.alt = ''; img.width = 240; img.height = 160; img.loading = 'lazy';
    img.src = pathFor('截图', shot.file);
    b.title = shot.title;
    b.append(img, el('span', shot.title)); shots.append(b);
  }
}
function show(row, update = true) {
  if (!row) return;
  const { run, item, status } = row;
  if (update) cue = {};
  current = row; time = 0; cancelAnimationFrame(nextFrame);
  view.querySelector('video')?.pause();
  view.replaceChildren(); $('chapters').replaceChildren();
  $('title').textContent = row.label;
  $('mode').textContent = [modes[run.mode], kinds[item.kind]].filter((v,i,a) => a.indexOf(v) === i).join(' · ');
  $('date').textContent = fmt.format(new Date(run.at));
  $('status').textContent = states[status] || status;
  $('status').className = status;
  const log = item.kind === 'console';
  $('file').href = log ? pathFor('日志', item.id + '.txt') : pathFor('媒体', item.file);
  $('file').textContent = log ? '日志 ↗' : '打开 MP4 ↗';
  const note = (run.featured === item.id && run.note) || (log ? '已显示完整输出。点“重播”按实际时间播放，也可以拖到指定位置。'
    : (item.tag + '　·　' + run.name));
  $('description').textContent = note + (item.trailingCaptures
    ? '　最后一次章节记录后还有 ' + item.trailingCaptures + ' 帧，已按时间接在末尾。' : '');
  document.title = row.label + ' · MindNova 测试回放';
  if (log) consolePlayer(row); else movie(row);
  attachments(row); movement();
  list.querySelector('[aria-current]')?.removeAttribute('aria-current');
  const active = list.querySelector('[data-id="' + item.id + '"]');
  active?.setAttribute('aria-current', 'true');
  if (update) sync();
}
function move(delta) {
  const index = visible.indexOf(current);
  const row = visible[index + delta];
  if (row) { show(row); if (!mobile()) list.querySelector('[aria-current]')?.scrollIntoView({ block:'nearest' }); }
}
function restoreState() {
  const url = new URLSearchParams(location.hash.slice(1));
  cue = { id: url.get('id'), at: Number(url.get('t')), find: url.get('find')?.slice(0, 280) };
  scope = options.includes(url.get('view')) ? url.get('view') : picks.length ? 'focus' : 'all';
  query.value = url.get('q') || '';
  for (const [key, control] of Object.entries(controls)) { control.value = url.get(key) || 'all'; if (!control.value) control.value = 'all'; }
  filter();
  show(byId.get(url.get('id')) || visible[0] || picks[0] || all[0], false);
  const active = list.querySelector('[aria-current]');
  if (active && !mobile()) list.scrollTop = active.offsetTop - list.offsetTop - list.clientHeight * .32;
}
function search() { if (scope === 'focus') scope = 'all'; filter(); sync(); }
query.oninput = search;
for (const control of Object.values(controls)) control.onchange = search;
for (const b of $('filters').querySelectorAll('button')) b.onclick = () => changeScope(b.dataset.filter);
$('speed').onchange = () => setRate?.();
$('prev').onclick = () => move(-1); $('next').onclick = () => move(1);
$('close').onclick = () => $('zoom').close();
$('left').onclick = () => pic(picture - 1); $('right').onclick = () => pic(picture + 1);
window.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
  if ($('zoom').open) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); pic(picture - 1); }
    if (e.key === 'ArrowRight') { e.preventDefault(); pic(picture + 1); }
    return;
  }
  if (['INPUT','TEXTAREA','SELECT','VIDEO'].includes(e.target.tagName)) return;
  if (e.key === '/') { e.preventDefault(); query.focus(); }
  if (e.key.toLowerCase() === 'k') { e.preventDefault(); play?.(); }
});
for (const id of ['catalog', 'main']) {
  const link = document.querySelector('a[href="#' + id + '"]');
  link?.addEventListener('click', e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    $(id).scrollIntoView({ block: 'start' });
    (id === 'main' ? $('title') : query).focus({ preventScroll: true });
  });
}
window.addEventListener('hashchange', () => {
  if (location.hash !== '#catalog' && location.hash !== '#main') restoreState();
});
restoreState();
