// 只在主题图的隔离文档中与 diagramKit 一起装载。旧画布保留原页面的点选与旋转。
const cameras = new WeakMap();
// 每个沙箱只有一条讲解时间轴，倒拖、重放与暂停重绘都使用同一时刻。
let sceneTime = 0;
function cameraPath(options, initial) {
  if (!Array.isArray(options.shots)) return null;
  const shots = options.shots.slice(0,128).filter(s => s && Number.isFinite(s.at) &&
    Array.isArray(s.target) && s.target.length===3 && s.target.every(Number.isFinite))
    .map(({at,target,zoom,yaw,pitch}) => ({
      at, target, zoom: Number.isFinite(zoom) ? Math.max(.2,Math.min(8,zoom)) : initial.zoom,
      yaw:Number.isFinite(yaw) ? yaw : initial.yaw,
      pitch:Number.isFinite(pitch) ? Math.max(-1.57,Math.min(1.57,pitch)) : initial.pitch,
    })).sort((a,b)=>a.at-b.at);
  if (shots.length < 2) return null;
  return t => {
    const next = shots.findIndex(s => s.at > t);
    if (next < 0) return shots[shots.length-1];
    if (next === 0) return shots[0];
    const a=shots[next-1], b=shots[next];
    const r=(t-a.at)/(b.at-a.at), u=r*r*(3-2*r);
    const mix=(x,y)=>x+(y-x)*u, angle=b.yaw-a.yaw;
    return {
      target:a.target.map((x,i)=>mix(x,b.target[i])), zoom:mix(a.zoom,b.zoom),
      yaw:a.yaw+u*Math.atan2(Math.sin(angle),Math.cos(angle)), pitch:mix(a.pitch,b.pitch),
    };
  };
}
function camera(canvas, draw, options = {}) {
  if (!(canvas instanceof HTMLCanvasElement || canvas instanceof SVGSVGElement) || !canvas.parentElement)
    throw new TypeError('需要已挂载的画布或 SVG');
  const legacy = draw == null;
  if (!legacy && typeof draw !== 'function') throw new TypeError('需要视角绘制函数');
  cameras.get(canvas)?.destroy();
  const flat = options.mode === '2d';
  const parent = canvas.parentElement;
  const stage = parent.matches('.mn-stage') && parent.children.length === 1 ? parent : canvas;
  const old = { tabindex:stage.getAttribute('tabindex'), translate:canvas.style.translate, scale:canvas.style.scale };
  const controller = new AbortController();
  const on = (target, name, fn, capture = false) => target.addEventListener(name, fn,
    { signal: controller.signal, capture, passive:false });
  const clamp = (a,b,c) => Math.max(b,Math.min(a,c));
  const limit = Math.PI / 2 - .001;
  const initial = {
    yaw: Number.isFinite(options.yaw) ? options.yaw : 0,
    pitch: clamp(Number(options.pitch) || 0, -limit, limit),
    zoom: clamp(Number(options.zoom) || 1, .2, 8), x:0, y:0, target:[0,0,0],
  };
  const path = !legacy && cameraPath(options,initial);
  let following = !!path;
  let view = {...initial}, pan = flat, disposed = false;
  const bar = document.createElement('div');
  bar.className = 'mn-camera';
  bar.setAttribute('role','group');
  bar.setAttribute('aria-label','画布视角');
  const hint = document.createElement('span');
  const percent = document.createElement('span');
  percent.className = 'mn-zoom';
  bar.append(hint);
  const button = (text, title, action) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = text;
    el.title = title;
    el.setAttribute('aria-label', title);
    on(el,'click',action);
    bar.append(el);
    return el;
  };
  function mode() {
    hand.setAttribute('aria-pressed', String(pan));
    stage.dataset.mnDrag = pan ? 'pan' : legacy ? 'native' : 'rotate';
    hint.textContent = pan ? '拖动平移 · ⌘ 滚轮缩放' : '⇧ 拖动平移 · ⌘ 滚轮缩放';
    if (phone && legacy) { stage.title = '双指平移或缩放，双击复位'; return; }
    stage.title = (pan ? '拖动平移' : (legacy ? '保留图中原有拖动操作' : '拖动旋转')) +
      '，按住 Option 或 Shift 拖动平移，双击复位';
  }
  const previousTitle = stage.getAttribute('title');
  const follow = path && button('跟随','跟随讲解', () => { setFollow(!following); redraw(); });
  function setFollow(active) {
    if (!follow) return;
    following = active;
    follow.setAttribute('aria-pressed', String(active));
  }
  setFollow(following);
  const hand = button('平移','平移', () => { pan = !pan; mode(); });
  if (flat) hand.remove();
  button('−','缩小', () => zoomAt(1/1.25));
  bar.append(percent);
  button('+','放大', () => zoomAt(1.25));
  button('复位',legacy ? '复位平移和缩放' : '复位视角', () => reset());
  stage.after(bar);
  if (stage.tabIndex < 0) stage.tabIndex = 0;
  mode();

  // 旧二维页有时只设置 CSS 尺寸，却按视口宽高绘制到默认的 300 × 150 位图。
  // 仅接管未指定像素尺寸的标准画布。自绘页一旦自行改变位图尺寸就交还控制。
  let autoPixels = flat && !legacy && stage !== canvas && canvas instanceof HTMLCanvasElement
    && !canvas.hasAttribute('width') && !canvas.hasAttribute('height');
  let ownedWidth = 300, ownedHeight = 150;
  function fitPixels() {
    if (!autoPixels) return;
    if (canvas.width !== ownedWidth || canvas.height !== ownedHeight) {
      autoPixels = false;
      return;
    }
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const ratio = Math.min(devicePixelRatio || 1, 3, Math.sqrt(4000000 / (w * h)));
    const pw = Math.max(1, Math.round(w * ratio)), ph = Math.max(1, Math.round(h * ratio));
    if (pw !== ownedWidth || ph !== ownedHeight) {
      canvas.width = ownedWidth = pw;
      canvas.height = ownedHeight = ph;
    }
    ctx.setTransform(pw/w,0,0,ph/h,0,0);
    return ctx;
  }
  let checkedSize = false, fit = null, transformed = false;
  function redraw() {
    if (disposed) return;
    const width = stage.clientWidth, height = stage.clientHeight;
    if (following) view = {...path(sceneTime),x:0,y:0};
    const { yaw, pitch, x, y, target } = view;
    const specified = Number.isFinite(options.worldWidth) && options.worldWidth > 0;
    const zoom = view.zoom * (specified ? width/options.worldWidth :
      fit ? Math.min(.87*width/fit.w,.76*height/fit.h) : 1);
    const label = Math.round(view.zoom*100) + '%';
    if (percent.textContent !== label) percent.textContent = label;
    function transform() {
      // 不改原来的绘制函数、画布像素和 transform 属性。复位时还原页面自己的样式。
      canvas.style.translate = x || y ? x+'px '+y+'px' : old.translate;
      canvas.style.scale = view.zoom !== 1 ? String(view.zoom) : old.scale;
      transformed = true;
    }
    if (legacy) return transform();
    // 世界坐标以 CSS 像素为单位，y 轴向上，z 轴朝向观察者。
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    let samples=0, maxX=0, maxY=0, usesView=false;
    const measure = !checkedSize && !specified && !path && width>0 && height>0;
    function project(a,b,c = 0) {
      a -= target[0]; b -= target[1]; c -= target[2];
      const z = c*cy-a*sy;
      const px=a*cy+c*sy, py=b*cp-z*sp;
      if (measure || flat) samples++;
      if (measure) {
        maxX=Math.max(maxX,Math.abs(px));
        maxY=Math.max(maxY,Math.abs(py));
      }
      return {x:width/2+x+px*zoom, y:height/2+y-py*zoom, z:b*sp+z*cp};
    }
    const origin = project(0,0,0);
    samples=0;
    const ctx = fitPixels();
    draw({yaw, pitch, width, height, project, ...(ctx ? {ctx} : {}), target:[...target],
      get x(){usesView=true;return origin.x-width/2;},
      get y(){usesView=true;return origin.y-height/2;},
      get zoom(){usesView=true;return zoom;},
    });
    // 有些二维图只读取宽高自行绘制。接管未使用的视角，避免重复缩放。
    if (flat && !usesView && !samples && !path) transform();
    if (measure) {
      checkedSize = true;
      // 米等小单位被当成像素时，只按首帧定标一次，避免运动时画面追着包围盒抖动。
      if (samples >= 24 && maxX>0 && maxY>0 && maxX*zoom<width*.1 && maxY*zoom<height*.1) {
        fit = {w:maxX*2,h:maxY*2};
        redraw();
      }
    }
  }
  const points = new Map();
  function clear() {
    for (const id of points.keys()) if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    points.clear();
    delete stage.dataset.mnDragging;
  }
  function reset() { clear(); setFollow(false); view = {...initial}; redraw(); }
  function move(dx,dy,rotate) {
    setFollow(false);
    if (rotate) {
      view.yaw += dx*.008;
      view.pitch = clamp(view.pitch+dy*.008,-limit,limit);
    } else {
      view.x += dx;
      view.y += dy;
    }
    redraw();
  }
  function zoomAt(factor, x=0, y=0, dx=0, dy=0) {
    setFollow(false);
    const zoom = clamp(view.zoom*factor,.2,8);
    const ratio = zoom/view.zoom;
    view.x = x+(view.x-x)*ratio+dx;
    view.y = y+(view.y-y)*ratio+dy;
    view.zoom = zoom;
    redraw();
  }
  function local(e) {
    const rect = stage.getBoundingClientRect();
    return {x:e.clientX-rect.left-rect.width/2,y:e.clientY-rect.top-rect.height/2};
  }
  const take = e => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (phone) bindPinch(stage, on, zoomAt, points);
  on(stage,'pointerdown',e => {
    if (e.button !== 0 && e.button !== 1 || points.size >= 2) return;
    const translate = pan || e.shiftKey || e.altKey || e.button === 1;
    if (legacy && !translate && !points.size) return;
    if (!e.isPrimary && !points.size) return;
    take(e);
    stage.focus({preventScroll:true});
    if (e.isTrusted) stage.setPointerCapture(e.pointerId);
    points.set(e.pointerId,{...local(e), translate});
    stage.dataset.mnDragging = '';
  },true);
  on(stage,'pointermove',e => {
    const before = points.get(e.pointerId);
    if (!before) return;
    take(e);
    const p = local(e);
    const dx = p.x-before.x, dy = p.y-before.y;
    if (!dx && !dy) return;
    const other = points.size === 2 && [...points.values()].find(v=>v!==before);
    if (other) {
      const distance = v => Math.hypot(v.x-other.x,v.y-other.y);
      const from = distance(before);
      zoomAt(from>1 ? distance(p)/from : 1,(before.x+other.x)/2,(before.y+other.y)/2,dx/2,dy/2);
    } else {
      move(dx,dy,!legacy && !before.translate && !e.shiftKey && !e.altKey);
    }
    Object.assign(before,p);
  },true);
  for (const name of ['pointerup','pointercancel','lostpointercapture']) on(stage,name,e=>{
    if (!points.delete(e.pointerId)) return;
    if (!points.size) delete stage.dataset.mnDragging;
    if (name !== 'lostpointercapture') take(e);
  },true);
  on(window,'blur',clear);
  on(stage,'dblclick',e => { take(e); reset(); },true);
  on(stage,'wheel',e => {
    // 行内的普通滚动留给对话，避免旧图自己吞掉滚轮。
    e.stopImmediatePropagation();
    if (!(e.metaKey || e.ctrlKey || e.altKey || document.documentElement.hasAttribute('data-mn-expanded'))) return;
    e.preventDefault();
    const p = local(e);
    const delta = e.deltaY*(e.deltaMode === 2 ? stage.clientHeight : e.deltaMode ? 16 : 1);
    zoomAt(Math.exp(clamp(-delta*.005,-.5,.5)),p.x,p.y);
  },true);
  let pinch = 1;
  on(stage,'gesturestart',e => { take(e); pinch = e.scale || 1; },true);
  on(stage,'gesturechange',e => {
    if (points.size === 2 || !Number.isFinite(e.scale) || e.scale<=0) return;
    take(e);
    const p = local(e);
    zoomAt(e.scale/pinch,p.x,p.y);
    pinch = e.scale;
  },true);
  on(stage,'keydown',e=>{
    if (e.target!==stage || e.ctrlKey || e.metaKey || e.isComposing) return;
    const dx = +(e.key==='ArrowRight') - +(e.key==='ArrowLeft');
    const dy = +(e.key==='ArrowDown') - +(e.key==='ArrowUp');
    if (dx || dy) move(dx*20,dy*20,!legacy && !pan && !e.shiftKey && !e.altKey);
    else if (e.key==='Home' || e.key==='0') reset();
    else if (e.key==='+' || e.key==='=') zoomAt(1.25);
    else if (e.key==='-') zoomAt(.8);
    else return;
    take(e);
  });
  if (legacy) on(document,'click',e=>{
    if (e.target.closest?.('button:is(#resetView,#resetAll,[data-mn-reset-view])')) reset();
  },true);
  const resize = new ResizeObserver(redraw);
  if (!legacy) {
    resize.observe(stage);
    on(window,'mindnova-themechange',redraw);
  }
  function destroy() {
    if (disposed) return;
    clear();
    controller.abort();
    resize.disconnect();
    bar.remove();
    delete stage.dataset.mnDrag;
    if (transformed) {canvas.style.translate=old.translate;canvas.style.scale=old.scale;}
    for (const [key,val] of [['tabindex',old.tabindex],['title',previousTitle]]) {
      if (val===null) stage.removeAttribute(key);
      else stage.setAttribute(key,val);
    }
    disposed = true;
    cameras.delete(canvas);
  }
  const api = { redraw, reset, destroy };
  cameras.set(canvas,api);
  redraw();
  return api;
}
document.addEventListener('DOMContentLoaded',()=>{
  for (const canvas of document.querySelectorAll('.mn-stage > :is(canvas,svg):only-child')) {
    if (!cameras.has(canvas) && !canvas.hasAttribute('data-mn-static')) camera(canvas);
  }
},{once:true});
