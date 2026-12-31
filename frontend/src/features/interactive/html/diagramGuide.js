// 仅在隔离图解中运行。旧图保留原文，无法判断含义的句子只排版，不推断结论。
function sortGuide(text, start, end) {
  const compare = text.match(/^比较 (?:arr\[\d+\]=)?(-?\d+(?:\.\d+)?) 与\s*(?:pivot|基准)\s*(-?\d+(?:\.\d+)?)\s*：/);
  const choice = text.match(/选(?:末尾)?\s*(-?\d+(?:\.\d+)?)(?:（\w+）)?\s*作基准/);
  const pivot = choice?.[1] ?? compare?.[2];
  if (end || text.includes('排序完成'))
    return ['数字已经从小到大排好了','每次先确定一个数的位置，再分别排好它两边的数。这就是快速排序。'];
  if (start && pivot)
    return ['怎样把这排数从小到大排好？','先用 ' + pivot + ' 当分界线，把数分成两组。这个数叫“基准”' + (text.includes('pivot') ? '，图上写作 pivot。' : '。')];
  if (text.includes('首元素作基准')) return ['先把第一个数移到末尾','用它当分界线，把较小和较大的数分开。这个数叫“基准”。'];
  if (choice) return ['这次用 ' + pivot + ' 当分界线','只整理图中选出的这一段。已经放对位置的数不用再动。'];
  if (compare) {
    const n = compare[1];
    return [+n === +pivot ? '又遇到一个 ' + pivot : '把 ' + n + ' 和 ' + pivot + ' 比一比',
      +n === +pivot ? '这里约定相等的数也放左边，两个数值相同，仍是两根柱子。' :
      '比 ' + pivot + ' 小或相等的往左放，比它大的先留在原地。'];
  }
  if (/换入 ≤基准区|归入.*pivot|已在左区|收入左区/.test(text))
    return ['左边又多了一个数','这组数都不大于基准。接下来只要继续检查剩下的数。'];
  if (/把(?:基准| pivot )\s*-?\d+ 换到|^扫描完：基准/.test(text))
    return ['把分界线放到两组之间','左边的数都不比它大，右边的数都比它大，所以它的位置定下来了。'];
  if (/基准最终位置|基准已归位/.test(text))
    return ['这个数的位置定下来了','两边的数不用再跨过它。接下来在每一边重复刚才的分组。'];
  if (/只剩 1 个元素/.test(text)) return ['这一小组只剩一个数','没有别的数需要和它比较，这一组就排好了。'];
}

function drainGuide(text, start, end) {
  if (start) return ['冲走的污水，在哪里变干净？','先看马桶的弯管。冲水负责把污物送走，净化要等水流到处理厂。'];
  if (end && !text) return ['冲走和洗干净，分两段完成','管道把污水送到处理厂。厂里分出污泥、净化水，水达标后才能排放或回用。'];
  if (/虹吸/.test(text)) return ['看水怎样越过弯管','水填满弯管后，往下流的水会带着前面的水和污物一起走。这叫虹吸。'];
  if (/通气立管/.test(text)) return ['水为什么能顺着管道往下走？','横管有点斜，水会往低处流。旁边的管子让空气进出，保护弯管里挡臭气的水。'];
  if (/水封/.test(text)) return ['为什么弯管里还留着水？','这段水堵住了臭气回来的路，叫作“水封”。'];
  if (/市政污水管网/.test(text)) return ['水流出楼房后去了哪里？','跟着水流看，它经过能打开检修的井，汇入城里收集污水的大管道。'];
  if (/格栅.*沉砂/.test(text)) return ['到了处理厂，先拦住大块杂物','格栅像一排梳子，拦下纸巾和塑料。沉砂池让重的砂石沉到池底。'];
  if (/微生物.*分解/.test(text)) return ['看那些沉不下去的脏东西','有些脏东西溶在水里，捞不出来。微生物能把其中一些当作食物，分解掉。'];
  if (/二次沉淀/.test(text)) return ['为什么还要再沉一次？','让聚成团的微生物沉到底部，上面较清的水就能流到下一步。'];
  if (/消毒.*达标/.test(text)) return ['水和污泥最后分开走','水经过滤、消毒，达标后才能排放或回用。分出来的污泥还要单独处理。'];
}

// 有些旧二维图只有画在位图里的短标签。沿用标签的实际坐标，找不到时不猜位置。
function followLabel(canvas, notify) {
  if (!(canvas instanceof HTMLCanvasElement) || (!cameras.has(canvas) && !canvas.hasAttribute('data-mn-plot'))) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const original = ctx.fillText, hits = new Map();
  let pending = false;
  function draw(text,x,y,...args) {
    original.call(ctx,text,x,y,...args);
    if (typeof text !== 'string' || text.length > 14) return;
    const word = text.match(/^(?:基准|pivot)$|虹吸|通气立管|水封|检查井|格栅|微生物|二次沉淀|消毒/)?.[0];
    if (!word || hits.has(word)) return;
    const m = ctx.getTransform();
    if (m.b || m.c) return;
    const metrics = ctx.measureText(text);
    const px = x + (metrics.actualBoundingBoxRight - metrics.actualBoundingBoxLeft) / 2;
    const py = y + metrics.actualBoundingBoxDescent;
    hits.set(word, [(m.a*px+m.e)/canvas.width, (m.d*py+m.f)/canvas.height]);
    if (!pending) {
      pending = true;
      // 先完成本帧及其讲解，再按本帧目标查坐标。倒拖时不能沿用上一步的目标。
      queueMicrotask(()=>{ pending=false; notify(hits); hits.clear(); });
    }
  }
  ctx.fillText = draw;
  return () => { if (ctx.fillText === draw) ctx.fillText = original; };
}

// 在绘制目标时取得同一个变换矩阵。像素密度、平移和旋转都不需要模型再算一遍。
let guideTarget;
function focus(ctx, x, y) {
  if (!guideTarget || !(ctx instanceof CanvasRenderingContext2D) || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const m = ctx.getTransform(), {canvas} = ctx;
  const px = (m.a*x + m.c*y + m.e) / canvas.width, py = (m.b*x + m.d*y + m.f) / canvas.height;
  guideTarget(canvas,[px,py]);
}

function makeGuide(mount, make, options) {
  const root = make('div','mn-note mn-guide'), look = make('strong'), why = make('span');
  const pin = make('i','mn-guide-pin');
  const details = make('details','mn-guide-details'), summary = make('summary'), source = make('div');
  summary.textContent = '查看原讲解';
  details.append(summary,source);
  pin.setAttribute('aria-hidden','true');
  root.setAttribute('role','group');
  root.setAttribute('aria-label','当前讲解');
  root.append(look,why,pin);
  root.hidden = pin.hidden = details.hidden = true;
  mount.append(root);
  let releasePhone, graphic, bounds, at, last, lesson, target, drawn, drawing;
  const moved = [];
  const intro = mount.parentElement?.querySelector(':scope > div.intro, :scope > p.intro');
  const introText = intro && !intro.hidden && !intro.children.length && intro.textContent.length <= 100 ? intro.textContent.trim() : '';
  if (introText) {
    const mark = document.createComment('');
    intro.before(mark);
    moved.push([intro,mark]);
    details.append(intro);
  }
  function begin() { drawing = true; drawn = null; }
  guideTarget = (canvas,xy) => {
    if (graphic ? canvas !== graphic : !canvas.closest('.mn-stage')) return;
    drawn = xy;
    if (!drawing) { at = xy; point(); }
  };
  const legacy = /快速排序|马桶.*污水/.test(document.title) || document.querySelector('main > .code')?.textContent.includes('分区不变量');
  const unwatch = legacy && followLabel(document.querySelector('.mn-stage > canvas'), hits=>{
    if (!target || !root.isConnected) return;
    at = hits.get(target) ?? (target === '基准' ? hits.get('pivot') : null);
    pin.classList.toggle('mn-guide-label',!!at);
    point();
  });
  const set = (el, value) => { if (el.textContent !== value) el.textContent = value; };
  const clean = s => typeof s === 'string' ? s.trim() : '';
  function point() {
    if (!at || !at.every(Number.isFinite) || !graphic || root.hidden) { pin.hidden = true; return; }
    const box = graphic.getBoundingClientRect(), clip = bounds.getBoundingClientRect();
    const x = box.left + at[0] * box.width, y = box.top + at[1] * box.height;
    pin.hidden = x < clip.left + 12 || x > clip.right - 12 || y < clip.top + 12 || y > clip.bottom - 12;
    if (pin.hidden) return;
    const origin = root.getBoundingClientRect();
    pin.style.transform = 'translate(' + (x-origin.left) + 'px,' + (y-origin.top) + 'px)';
  }
  const resize = new ResizeObserver(point);
  const style = new MutationObserver(point);
  function attach(stage, image, row) {
    if (!stage || stage.contains(mount) || mount.contains(stage)) return;
    stage.before(mount);
    row.after(details);
    if (phone) releasePhone = fitPhoneStage(stage, row);
    graphic = image;
    if (graphic) {
      bounds = graphic.parentElement;
      resize.observe(graphic);
      resize.observe(root);
      style.observe(graphic,{attributes:true,attributeFilter:['style']});
    }
    point();
  }
  function extra() {
    if (moved.length || !mount.parentElement) return;
    // 只折叠与快排有关的静态补充段。输入反馈、读数和控件留在原位。
    for (const el of mount.parentElement.querySelectorAll(':scope > p.mn-note, :scope > .code')) {
      if (!/^(?:分区不变量|因果要点).*(?:pivot|基准)/.test(el.textContent.trim()) || el.children.length) continue;
      const mark = document.createComment('');
      el.before(mark);
      moved.push([el,mark]);
      details.append(el);
    }
  }
  function show(data, start, end) {
    drawing = false;
    const input = (start && (options?.intro || introText)) || data;
    const xy = drawn || input?.at;
    const next = Array.isArray(xy) && xy.length === 2 && xy.every(v=>Number.isFinite(v) && v>=0 && v<=1) ? xy : null;
    const key = typeof input === 'string' ? [input,start,end].join('\n') : null;
    if (key && last === key) {
      if (!target && (at || next)) { at = next; point(); }
      return;
    }
    last = key;
    let title = clean(input?.look), reason = clean(input?.why);
    const raw = clean(input);
    target = null;
    if (pin.classList.contains('mn-guide-label')) pin.classList.remove('mn-guide-label');
    let original = clean(input?.original);
    if (raw || (end && lesson === 'flush' && !title && !reason)) {
      if (start) {
        lesson = /(?:^区间 \[.*选.*作基准|^比较 .* 与 pivot .*：|^采用首元素作基准)/.test(raw)
          && !/降序|从大到小/.test(document.title + raw) ? 'sort'
          : /水箱.*弯道.*虹吸/.test(raw) && /马桶.*污水/.test(document.title) ? 'flush' : '';
      }
      let parts;
      if (lesson === 'sort') {
        parts = sortGuide(raw,start,end);
        if (start) extra();
        if (!end && !/只剩|全部位置/.test(raw)) target = '基准';
      } else if (lesson === 'flush') {
        parts = drainGuide(raw,start,end);
        target = raw.includes('通气立管') ? '通气立管' : raw.match(/虹吸|水封|检查井|格栅|微生物|二次沉淀|消毒/)?.[0];
      }
      if (parts) {
        [title,reason] = parts;
        original = raw;
      } else {
        const cut = raw.search(/[，。！？：；]/);
        if (cut >= 4 && cut <= 22 && raw.length-cut > 4) {
          title = raw.slice(0,cut) + (/[！？]/.test(raw[cut]) ? raw[cut] : '');
          reason = raw.slice(cut+1).trim();
        } else reason = raw;
      }
    }
    if (look.textContent === title && why.textContent === reason && source.textContent === original) {
      if (at || next) { at = next; point(); }
      return;
    }
    set(look,title);
    set(why,reason);
    set(source,original);
    look.hidden = !title;
    why.hidden = !reason;
    root.hidden = !title && !reason;
    details.hidden = !original && details.children.length <= 2;
    at = next;
    point();
  }
  function dispose() {
    guideTarget = null;
    if (unwatch) unwatch();
    releasePhone?.();
    resize.disconnect();
    style.disconnect();
    moved.forEach(([el,mark])=>mark.replaceWith(el));
    details.remove();
    root.remove();
  }
  return { root, begin, show, attach, dispose, get hasIntro(){return !!(options?.intro || introText || lesson);},
    get title(){return look.textContent;}, get reason(){return why.textContent;} };
}
