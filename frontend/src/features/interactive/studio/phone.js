// 保留 camera-controls 的正交相机双指缩放和平移。一个手势结束前不切回单指旋转。
export function touchCamera(canvas, ctl, actions) {
  ctl.touches.two = actions.TOUCH_ZOOM_TRUCK;
  const fingers = new Set();
  let paired = false;
  canvas.setAttribute('aria-description','单指旋转，开启平移后单指移动。双指平移或缩放，双击复位。');
  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    fingers.add(e.pointerId);
    paired = fingers.size > 1;
    if (e.isTrusted) canvas.setPointerCapture(e.pointerId);
  }, true);
  canvas.addEventListener('pointermove', e => {
    if (paired && fingers.size === 1 && fingers.has(e.pointerId)) e.stopPropagation();
  }, true);
  const up = e => { if (fingers.delete(e.pointerId) && !fingers.size) paired = false; };
  canvas.addEventListener('pointerup', up, true);
  canvas.addEventListener('pointercancel', up, true);
  window.addEventListener('blur', () => { fingers.clear(); paired = false; ctl.cancel(); });
}

// 只调整 WebGL 渲染分辨率。文字叠层、投影坐标和逻辑时间始终使用原来的尺寸。
export function phoneResolution() {
  const limited = navigator.hardwareConcurrency <= 4 || navigator.deviceMemory <= 4;
  const ceiling = limited ? 1.5 : 2;
  let level = ceiling, slow = 0, fast = 0;
  return {
    limited,
    ratio: (w,h) => Math.min(devicePixelRatio || 1, level, Math.sqrt((limited ? 480000 : 900000)/(w*h))),
    sample(dt) {
      // 前后台切换、暂停和拖动进度偶发的长间隔不参与估计。
      if (dt >= .25 || dt <= 0) { slow = fast = 0; return false; }
      slow = dt > .034 ? slow + 1 : 0;
      fast = dt < .021 ? fast + 1 : 0;
      if (slow >= 10 && level > 1) level -= .25;
      else if (fast >= 120 && level < ceiling) level += .25;
      else return false;
      slow = fast = 0;
      return true;
    },
  };
}
