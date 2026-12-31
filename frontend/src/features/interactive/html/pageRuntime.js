/* 本文件只作为静态文本随受限的子文档装载，不在对话窗口执行。 */
(() => {
  'use strict';
  const root = window;
  const host = root.parent;
  const key = location.pathname.slice(1);
  const now = performance.now.bind(performance);
  const later = root.setTimeout.bind(root);
  const cancel = root.clearTimeout.bind(root);
  const frame = root.requestAnimationFrame.bind(root);
  const unframe = root.cancelAnimationFrame.bind(root);
  const listen = root.addEventListener.bind(root);
  const post = host.postMessage.bind(host);
  const send = (action, value) => post({ channel: 'mindnova-page', key, action, value }, '*');
  const lock = (object, name, value) => {
    try { Object.defineProperty(object, name, { value, writable: false, configurable: false }); } catch {}
  };
  const deny = event => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // 沙箱和原生导航策略在全程生效。再关闭可能发起传输或申请设备权限的接口。
  for (const api of ['webkit','RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceGatherer',
      'WebTransport','WebSocket','EventSource','Worker','SharedWorker','WebAssembly','BroadcastChannel',
      'XMLHttpRequest','PaymentRequest','showOpenFilePicker','showSaveFilePicker','showDirectoryPicker',
      'openDatabase','indexedDB','caches','speechSynthesis','webkitSpeechRecognition','Notification']) {
    lock(root, api, undefined);
  }
  for (const api of ['clipboard','mediaDevices','geolocation','credentials','serviceWorker','share','usb',
      'serial','bluetooth','hid','getUserMedia','webkitGetUserMedia','storage','gpu','sendBeacon']) {
    lock(Navigator.prototype, api, undefined);
    lock(navigator, api, undefined);
  }
  lock(root, 'open', () => null);
  lock(root, 'close', () => {});
  lock(root, 'print', () => {});
  lock(document, 'write', () => {});
  lock(document, 'writeln', () => {});
  lock(document, 'open', () => document);
  lock(document, 'execCommand', () => false);
  for (const event of ['dragover','drop','dragenter','dragstart']) listen(event, deny, true);
  listen('paste', event => { if (event.clipboardData?.files?.length) deny(event); }, true);
  listen('click', event => {
    if (event.target?.closest?.('input[type=file]')) return deny(event);
    const a = event.target?.closest?.('a,area');
    if (!a) return;
    event.preventDefault();
    const href = a.getAttribute('href');
    if (href?.startsWith('#') && href.length > 1) {
      try { document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView(); } catch {}
    }
  }, true);
  let touched = false;
  const touch = event => {
    if (touched || !event.isTrusted) return;
    touched = true;
    send('touched');
  };
  for (const event of ['pointerdown','keydown','input','change']) listen(event, touch, true);
  listen('submit', event => event.preventDefault(), true);
  listen('keydown', event => { if (event.key === 'Escape') send('escape'); }, true);
  // 一页一份临时存储，兼容题库的进度与错题逻辑。永远不读宿主的 localStorage。
  function memory() {
    const data = new Map();
    let length = 0;
    return Object.freeze({
      get length() { return data.size; },
      key: position => Array.from(data.keys())[Number(position)] ?? null,
      getItem: name => data.get(String(name)) ?? null,
      setItem(name, value) {
        name = String(name);
        value = String(value);
        const delta = value.length - (data.get(name)?.length || 0) + (data.has(name) ? 0 : name.length);
        if (delta + length > 262144 || (data.size >= 1024 && !data.has(name))) {
          throw new DOMException('临时存储已满', 'QuotaExceededError');
        }
        data.set(name, value);
        length += delta;
      },
      removeItem(name) {
        name = String(name);
        if (data.has(name)) length -= data.get(name).length + name.length;
        data.delete(name);
      },
      clear() { data.clear(); length = 0; }
    });
  }
  lock(root, 'localStorage', memory());
  lock(root, 'sessionStorage', memory());

  let visible = false, halted = false, warned = false, next = 0, checks = 0, start = 0;
  const jobs = new Map();
  document.documentElement.dataset.mnPaused = 'true';
  const notice = () => {
    if (!warned && !halted) { warned = true; send('problem'); }
  };
  const stop = () => {
    if (halted) return;
    halted = true;
    for (const job of jobs.values()) job.clear(job.token);
    jobs.clear();
    send('budget');
  };
  // 在事件循环有机会执行下一项任务后才归零；Promise 链也共用这份预算。
  function guard() {
    if (halted) throw new RangeError('页面已暂停');
    if (!checks) {
      start = now();
      later(() => { checks = 0; }, 0);
    }
    if ((++checks & 127) === 0 && (checks > 2500000 || now() - start > 110)) {
      stop();
      throw new RangeError('页面计算超时');
    }
  }
  lock(root, '__MN_GUARD__', guard);
  function schedule(job) {
    if (halted || !visible || job.token !== null) return;
    if (job.paint) job.token = frame(job.run);
    else {
      job.due = now() + job.remaining;
      job.token = later(job.run, job.remaining);
    }
  }
  function register(fn, milliseconds, repeat, paint, args) {
    if (typeof fn !== 'function' || halted) return 0;
    if (jobs.size >= 384) { stop(); return 0; }
    const id = ++next;
    const delay = Math.max(repeat ? 16 : 4, Math.min(3600000, Number(milliseconds) || 0));
    const job = {
      paint, remaining:delay, due:0, clear: paint ? unframe : cancel, token: null,
      run(time) {
        job.token = null;
        if (!visible || halted || !jobs.has(id)) return;
        if (!repeat) jobs.delete(id);
        else job.remaining = delay;
        try {
          guard();
          fn.apply(root, paint ? [time] : args);
        } finally {
          if (repeat && jobs.has(id)) schedule(job);
        }
      }
    };
    jobs.set(id, job);
    schedule(job);
    return id;
  }
  function remove(id) {
    const job = jobs.get(Number(id));
    if (!job) return;
    job.clear(job.token);
    jobs.delete(Number(id));
  }
  lock(root, 'setTimeout', (fn, ms, ...args) => register(fn, ms, false, false, args));
  lock(root, 'setInterval', (fn, ms, ...args) => register(fn, ms, true, false, args));
  lock(root, 'requestAnimationFrame', fn => register(fn, 0, false, true, []));
  for (const name of ['cancelAnimationFrame','clearTimeout','clearInterval']) lock(root, name, remove);
  lock(root, 'webkitRequestAnimationFrame', root.requestAnimationFrame);
  lock(root, 'webkitCancelAnimationFrame', remove);
  let height = 0, measuring = false;
  const themed = '__MN_THEMED__' === 'true';
  function measure() {
    if (measuring || !visible || halted || !document.body) return;
    measuring = true;
    frame(() => {
      measuring = false;
      if (!visible || !document.body) return;
      const body = document.body, box = body.getBoundingClientRect(), style = getComputedStyle(body);
      // 不能用根文档 scrollHeight 作为最小高度，否则全屏再退出会留下整段空白。
      const content = Math.max(box.height, body.scrollHeight) + Math.max(0, parseFloat(style.marginTop) || 0)
        + Math.max(0, parseFloat(style.marginBottom) || 0);
      // 由会话按预览类型限制展开高度。
      const value = Math.max(96, Math.ceil(content));
      if (themed) document.documentElement.toggleAttribute('data-mn-long', value > 3200);
      if (Math.abs(value - height) > 2 || (themed && value > height)) { height = value; send('height', height); }
    });
  }
  listen('message', event => {
    const data = event.data;
    if (event.source !== host || data?.channel !== 'mindnova-visibility' || data.key !== key) return;
    document.documentElement.toggleAttribute('data-mn-expanded', data.expanded === true);
    document.documentElement.toggleAttribute('data-mn-fullscreen', themed && data.fullscreen === true);
    const active = data.visible === true;
    if (visible === active) return;
    visible = active;
    document.documentElement.toggleAttribute('data-mn-paused', !active);
    const at = now();
    for (const job of jobs.values()) {
      if (visible) schedule(job);
      else if (job.token !== null) {
        // 查看源码、隐藏停靠项和切换窗口都冻结倒计时。恢复时只等待剩余部分。
        if (!job.paint) job.remaining = Math.max(4, job.due - at);
        job.clear(job.token);
        job.token = null;
      }
    }
    if (visible) measure();
  });
  listen('error', notice);
  listen('unhandledrejection', notice);
  listen('securitypolicyviolation', notice);
  listen('DOMContentLoaded', () => {
    send('ready');
    if (document.body) {
      const observer = new ResizeObserver(measure);
      observer.observe(document.body);
      let changes = 0, scheduled = false;
      const mutations = new MutationObserver(records => {
        for (const record of records) changes += record.addedNodes.length;
        if (changes > 28000) { stop(); mutations.disconnect(); return; }
        if (scheduled || halted) return;
        scheduled = true;
        later(() => {
          scheduled = false;
          changes = 0;
          if (document.getElementsByTagName('*').length > 22000) { stop(); mutations.disconnect(); }
        }, 180);
      });
      mutations.observe(document.body, { childList: true, subtree: true });
    }
    measure();
  }, { once: true });
  listen('load', measure);
  listen('resize', measure);
})();
