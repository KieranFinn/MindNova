// 轻量二维入口。绘制坐标是 CSS 像素，尺寸、像素密度与主题由宿主维护。
(() => {
  // 表单保留在本地。成功后只替换时间轴，不重建画布、镜头和监听器。
  function parameters(parent, spec, rebuild) {
    const form = document.createElement('div');
    form.className = 'mn-tools mn-inputs';
    const make = (name,text) => {
      const el = document.createElement(name);
      if (text) el.textContent = text;
      return el;
    };
    const fields = spec.fields.slice(0,6).map(field => {
      const title = String(field.label || field.key);
      const label = make('label',title);
      const select = Array.isArray(field.options);
      const input = make(select ? 'select' : 'input');
      const list = Array.isArray(field.value);
      if (select) {
        for (const item of field.options) input.add(new Option(item.label,item.value));
      } else {
        input.type = 'text';
        input.autocomplete = 'off';
        input.maxLength = 512;
        if (list) label.className = 'mn-values';
      }
      input.setAttribute('aria-label',title);
      input.value = list ? field.value.join(', ') : String(field.value);
      const initial = input.value;
      label.append(input);
      form.append(label);
      return {field,input,initial,list,select,title};
    });
    const apply = make('button',spec.applyLabel || '重新演示'), reset = make('button','重置');
    apply.type = reset.type = 'button';
    apply.className = 'mn-primary';
    const message = make('div');
    message.setAttribute('role','alert');
    form.append(apply,reset,message);
    parent.append(form);
    function read() {
      const data = Object.create(null);
      for (const {field,input,list,select,title} of fields) {
        const text = input.value.trim();
        if (select) { data[field.key] = text; continue; }
        const pieces = list ? text.split(/\s*[,，]\s*|\s+/) : [text];
        const numbers = pieces.map(Number);
        if (list && (pieces.length < (field.minCount || 1) || pieces.length > (field.maxCount || 64))) {
          throw Error(title + '需要 ' + (field.minCount || 1) + ' 至 ' + (field.maxCount || 64) + ' 个数。');
        }
        if (pieces.some((s,i)=> !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s) || !Number.isFinite(numbers[i])
            || (field.integer && !Number.isSafeInteger(numbers[i])) || numbers[i]<field.min || numbers[i]>field.max)) {
          const range = field.min != null && field.max != null ? field.min + ' 至 ' + field.max + ' 的' : '有效';
          throw Error(title + '请填写' + range + (field.integer ? '整数' : '数字') + (list ? '，用逗号或空格隔开。' : '。'));
        }
        data[field.key] = list ? numbers : numbers[0];
      }
      const plan=spec.build(data);
      for (const {input} of fields) input.dataset.applied=input.value;
      return plan;
    }
    function submit() {
      try {
        const next = read();
        rebuild(next);
        message.textContent = '';
      } catch (e) { message.textContent = e.message || '请检查输入。'; }
    }
    apply.onclick = submit;
    reset.onclick = () => {
      for (const {input,initial} of fields) input.value = initial;
      submit();
    };
    form.addEventListener('keydown',e=>{
      if (e.key==='Enter' && !e.isComposing && e.target.tagName==='INPUT') {
        e.preventDefault();
        submit();
      }
    });
    return read();
  }
  function plot(config) {
    const host = document.querySelector('main') || document.body;
    const editable = Array.isArray(config.fields) && typeof config.build === 'function';
    let opts = editable ? parameters(host,config,rebuild) : config;
    const canvas = document.createElement('canvas'),
      stage = document.createElement('div'),
      player = document.createElement('div');
    stage.className = 'mn-stage';
    player.id = 'mn-player';
    canvas.setAttribute('aria-label', String(opts.title || '动态图解'));
    canvas.style.cssText =
      'display:block;width:100%;height:' + Math.max(160, Math.min(540, Number(opts.height) || 320)) + 'px';
    stage.append(canvas);
    if (document.documentElement.hasAttribute('data-mn-phone')) {
      canvas.setAttribute('aria-description','双指平移或缩放，双击复位。');
    }
    host.prepend(stage, player);
    const ctx = canvas.getContext('2d');
    canvas.dataset.mnPlot = '';
    let w, h, ratio, colors, track;
    // 旧图有时在画布底部另画一条相同字幕。只检查当前实例的末尾文字，
    // 必须原文完全一致且仍有独立横条路径才收起。位图和原始脚本不变。
    const fill = ctx.fillText.bind(ctx);
    let tail, baseline, clip = '';
    ctx.fillText = (text,x,y,...args) => {
      fill(text,x,y,...args);
      if (typeof text === 'string' && y > h * .88 && x < w * .15 && ctx.textAlign === 'left') {
        if (!tail) baseline = y;
        tail += text;
      } else tail = '';
    };
    function footer(caption) {
      if (typeof caption !== 'string' || caption.length < 10 || tail !== caption || !Number.isFinite(baseline) || baseline > h) return '';
      const inside = y => ctx.isPointInPath(w * .1 * ratio,y * ratio) && ctx.isPointInPath(w * .9 * ratio,y * ratio);
      if (!inside(baseline) || inside(h * .86)) return '';
      let top = baseline;
      while (top > h * .86 && inside(top)) top -= 2;
      return 'inset(0 0 ' + Math.ceil(h - top + 1) + 'px)';
    }
    function resize() {
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      const phone = document.documentElement.hasAttribute('data-mn-phone');
      const limited = phone && (navigator.hardwareConcurrency <= 4 || navigator.deviceMemory <= 4);
      ratio = Math.min(devicePixelRatio || 1, limited ? 1.5 : 2, phone ? Math.sqrt(900000/(w*h)) : 2);
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      colors = MN.colors();
      if (track) track.explain(paint(track.position, track.elapsedMs / 1000));
    }
    function paint(t, seconds) {
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      try {
        ctx.font = '14px system-ui';
        ctx.fillStyle = ctx.strokeStyle = colors.ink;
        tail = '';
        const caption = opts.draw(ctx, w, h, t, colors, seconds);
        const next = footer(caption);
        if (clip !== next && canvas.style.clipPath === clip) {
          canvas.style.clipPath = next;
          clip = canvas.style.clipPath;
        }
        return caption;
      } finally {
        ctx.restore();
      }
    }
    resize();
    function rebuild(next) {
      const steps = next.steps ?? next.actions?.length;
      if (!Number.isSafeInteger(steps) || steps < 0 || typeof next.draw !== 'function') throw Error('演示缺少有效步骤。');
      const rate = track?.speed;
      const repeat = host.querySelector('.mn-repeat')?.value;
      const uniform = host.querySelector('.mn-rhythm')?.getAttribute('aria-pressed') === 'false';
      opts = next;
      track = MN.timeline(steps + 1, (i, u, t, seconds) => paint(t, seconds), opts);
      if (rate) track.speed = rate;
      const mode = host.querySelector('.mn-repeat');
      if (repeat && Array.from(mode.options).some(o=>o.value===repeat)) {
        mode.value = repeat;
        mode.dispatchEvent(new Event('change'));
      }
      if (uniform) host.querySelector('.mn-rhythm')?.click();
    }
    rebuild(opts);
    MN.onTheme(resize);
    new ResizeObserver(() => {
      if (w !== canvas.clientWidth || h !== canvas.clientHeight) resize();
    }).observe(canvas);
    return !editable ? track : {
      play:()=>track.play(), pause:()=>track.pause(), seek:t=>track.seek(t), explain:data=>track.explain(data),
      get position(){return track.position;}, get elapsedMs(){return track.elapsedMs;},
      get durationMs(){return track.durationMs;},
      get speed(){return track.speed;}, set speed(v){track.speed=v;},
    };
  }
  window.Studio = Object.freeze({ plot });
})();
