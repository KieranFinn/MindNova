// 受限预览内运行，触屏事件不穿透到会话，也不访问宿主文档。
const phone = /Android/i.test(navigator.userAgent);
if (phone) document.documentElement.dataset.mnPhone = '';

function fitPhoneStage(stage, row) {
  const host = stage.parentElement;
  if (!host || row.parentElement !== host ||
      !(stage.matches('#studio > .exhibit') || stage.querySelector('canvas[data-mn-plot]'))) return;
  host.dataset.mnView = '';
  // 控制栏换行会改变同级画布高度，下一帧再写布局，避免在尺寸通知内触发另一轮通知。
  let raf = 0;
  const size = new ResizeObserver(() => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const px = Math.ceil(row.getBoundingClientRect().height);
      if (px > 0) host.style.setProperty('--mn-bar-height', px + 'px');
    });
  });
  size.observe(row);
  return () => { size.disconnect(); cancelAnimationFrame(raf); };
}

// 第一指保留原图的点击、拖动。第二指落下后接管这一组触点，
// 同帧两指合并计算，避免等距移动变成先缩再放，抬起一指也不突然旋转。
function bindPinch(stage, on, zoomAt, singles) {
  const touches = new Map();
  let previous, raf = 0;
  function pair() {
    const [a,b] = touches.values();
    return { x:(a.clientX+b.clientX)/2, y:(a.clientY+b.clientY)/2,
      span:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY) };
  }
  function update() {
    raf = 0;
    if (!previous || touches.size !== 2) return;
    const p = pair(), r = stage.getBoundingClientRect(), last = previous;
    previous = p;
    zoomAt(last.span > 4 && p.span > 4 ? p.span/last.span : 1,
      last.x-r.left-r.width/2,last.y-r.top-r.height/2,p.x-last.x,p.y-last.y);
  }
  function consume(e) {
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
  }
  on(stage,'pointerdown',e=>{
    if (e.pointerType !== 'touch') return;
    if (touches.size >= 2 || (previous && touches.size === 1)) return consume(e);
    touches.set(e.pointerId,e);
    if (touches.size !== 2) return;
    consume(e);
    singles.clear();
    previous = pair();
    stage.dataset.mnDragging = '';
    for (const id of touches.keys()) if (e.isTrusted) stage.setPointerCapture(id);
  },true);
  on(stage,'pointermove',e=>{
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId,e);
    if (!previous) return;
    consume(e);
    if (!raf && touches.size === 2) raf = requestAnimationFrame(update);
  },true);
  function clear() {
    cancelAnimationFrame(raf);
    raf = 0;
    touches.clear();
    previous = null;
    delete stage.dataset.mnDragging;
  }
  for (const name of ['pointerup','pointercancel','lostpointercapture']) on(stage,name,e=>{
    if (!touches.has(e.pointerId)) return;
    // 转移到容器时，被接管的子画布也会收到 lostpointercapture。
    if (name === 'lostpointercapture' && e.target !== stage && stage.hasPointerCapture(e.pointerId)) return;
    if (previous) {
      if (raf) { cancelAnimationFrame(raf); update(); }
      consume(e);
    }
    touches.delete(e.pointerId);
    if (!touches.size) clear();
  },true);
  on(window,'blur',clear);
}
