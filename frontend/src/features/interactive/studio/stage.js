import { phoneResolution, touchCamera } from './phone.js';
import Controls from 'camera-controls';
import greedy from '@d3fc/d3fc-label-layout/src/greedy.js';
import { T, $, V, tau, sin, cos, fade, blend, clamp, press, setText, font } from './geometry.js';
function labelLayer(canvas, cam) {
  const ctx = canvas.getContext('2d'),
    projected = V();
  let w, h, ratio, night, scale;
  function resize(W, H, dpr) {
    w = W;
    h = H;
    ratio = dpr;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    scale = w < 410 ? 13 : w < 605 ? 14 : 15;
  }
  function render(tags, dark) {
    night = dark;
    ctx.clearRect(0, 0, w, h);
    const boxes = [],
      parts = [];
    ctx.font = '550 ' + scale + 'px ' + font;
    for (const [txt, anchor, offset, accent] of tags) {
      if (!txt) continue;
      projected.set(...anchor).project(cam);
      let x = (w * (projected.x + 1)) / 2,
        y = (h * (1 - projected.y)) / 2;
      if (x < 0 || x > w || y < 0 || y > h) continue;
      const width = Math.ceil(ctx.measureText(txt).width) + 20,
        height = scale + 14,
        dx = offset[0] * (w < 520 ? 0.53 : 1),
        dy = offset[1] * (w < 520 ? 0.65 : 1);
      let px = clamp(x + dx - (dx < 0 ? width : 0), 4, w - width - 4),
        py = clamp(y + dy - (dy < 0 ? height : 0), 6, h - height - 6);
      boxes.push({ x: px, y: py, width, height });
      parts.push({ txt, x, y, accent });
    }
    const fit = greedy().bounds({ x: 3, y: 3, width: w - 6, height: h - 6 })(boxes);
    fit.forEach((b, i) => {
      const { txt, x, y, accent } = parts[i],
        color = accent || (night ? '#f5ecdb' : '#352e27');
      const l = clamp(b.x, 4, w - b.width - 4),
        top = clamp(b.y, 5, h - b.height - 5),
        tx = clamp(x, l + 4, l + b.width - 4),
        ty = clamp(y, top + 4, top + b.height - 4);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(tx, ty);
      ctx.lineWidth = 1;
      ctx.strokeStyle = night ? '#f2dec5bf' : '#483c34b8';
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 3.4, 0, tau);
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = '#31261f';
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(l + 1, top + 1, b.width - 2, b.height - 2, 5);
      ctx.fillStyle = night ? 'rgba(26,24,21,.92)' : 'rgba(253,250,243,.95)';
      ctx.fill();
      ctx.strokeStyle = night ? '#ffe5c52b' : '#392a1826';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, l + 10, top + b.height / 2 + 0.5);
    });
  }
  return { resize, render };
}
const { Vector2, Vector3, Vector4, Quaternion, Matrix4, Spherical, Box3, Sphere, Raycaster, MathUtils } = T;
Controls.install({
  THREE: { Vector2, Vector3, Vector4, Quaternion, Matrix4, Spherical, Box3, Sphere, Raycaster, MathUtils },
});

export function makeScene(canvas, factory) {
  let showing = -1;
  const host = canvas.parentElement,
    scene = new T.Scene(),
    cam = new T.OrthographicCamera(-5, 5, 3, -3, 0.05, 110);
  const mobile = document.documentElement.hasAttribute('data-mn-phone') ? phoneResolution() : null;
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: !mobile?.limited, powerPreference: 'low-power' });
  renderer.setClearColor(0, 0);
  cam.position.set(-9, 5, 18);
  const ctl = new Controls(cam, canvas);
  ctl.smoothTime = 0.18;
  ctl.draggingSmoothTime = 0.065;
  ctl.minZoom = 0.62;
  ctl.maxZoom = 3.6;
  ctl.minPolarAngle = 0.25;
  ctl.maxPolarAngle = 2.65;
  ctl.dollyToCursor = true;
  const notes = labelLayer($('#overlay'), cam),
    act = Controls.ACTION;
  if (mobile) touchCamera(canvas, ctl, act);
  const hemi = new T.HemisphereLight(0xfff5e6, 0xa8baba, 1.42),
    main = new T.DirectionalLight(0xffefd3, 2.04),
    cold = new T.DirectionalLight(0xaccfff, 1.65);
  main.position.set(-6, 8, 7);
  cold.position.set(3, 4, -7);
  scene.add(hemi, main, cold);
  let w = 0,
    h = 0,
    scale = 1,
    follows = true,
    pan = false,
    time = 0,
    seconds = 0,
    last = 0,
    raf = 0,
    dirty = true;
  const story = factory(scene),
    chapters = story.chapters,
    shots = story.shots;
  let step = 0;

  function view(t) {
    let a = shots[0],
      b = shots.at(-1);
    for (let i = 1; i < shots.length; i++) {
      b = shots[i];
      if (t <= b[0]) break;
      a = b;
    }
    const k = a === b ? 1 : fade(a[0], b[0], t);
    return a.slice(1).map((value, i) => blend(value, b[i + 1], k));
  }
  function frameCam(p, smooth = false) {
    const [x, y, z, zoom, az, el] = p;
    ctl.setLookAt(x + 19 * sin(az) * cos(el), y + 19 * sin(el), z + 19 * cos(az) * cos(el), x, y, z, smooth);
    ctl.zoomTo(zoom, smooth);
  }
  function schedule() {
    dirty = true;
    if (!raf) raf = requestAnimationFrame(draw);
  }
  function draw(now) {
    raf = 0;
    const interval = last ? (now - last) / 1000 : 0;
    const dt = last ? clamp(interval, 0, 0.1) : 0.016;
    last = now;
    if (!w || !h) return;
    if (follows) frameCam(view(time));
    const moved = ctl.update(dt);
    if (dirty || moved) {
      dirty = false;
      if (mobile?.sample(interval)) renderer.setPixelRatio(mobile.ratio(w,h));
      const dark = getComputedStyle(document.documentElement).colorScheme === 'dark';
      const { tags, caption } = story.update(time, step, cam.zoom, dark, w, seconds);
      renderer.render(scene, cam);
      notes.render(tags, dark);
      const at = caption?.at;
      if (Array.isArray(at) && at.length === 3 && at.every(Number.isFinite)) {
        const p = V(...at).project(cam);
        track.explain({ ...caption, at: Math.abs(p.z) <= 1 ? [(p.x + 1) / 2, (1 - p.y) / 2] : null });
      } else track.explain(caption);
    }
    if (moved && !raf) raf = requestAnimationFrame(draw);
  }
  function resize() {
    w = host.clientWidth;
    h = host.clientHeight;
    if (!w || !h) return;
    scale = Math.min(devicePixelRatio || 1, 2, Math.sqrt(1700000 / (w * h)));
    const span = Math.max(story.span, (story.minHeight * w) / h);
    cam.left = -span / 2;
    cam.right = span / 2;
    cam.top = (span * h) / w / 2;
    cam.bottom = -cam.top;
    cam.updateProjectionMatrix();
    renderer.setPixelRatio(mobile ? mobile.ratio(w,h) : scale);
    renderer.setSize(w, h, false);
    notes.resize(w, h, scale);
    schedule();
  }
  function manual() {
    follows = false;
    press('#follow', false);
    schedule();
  }
  function setPan(on) {
    pan = on;
    ctl.mouseButtons.left = on ? act.TRUCK : act.ROTATE;
    ctl.touches.one = on ? act.TOUCH_TRUCK : act.TOUCH_ROTATE;
    press('#pan', on);
  }
  ctl.addEventListener('controlstart', manual);
  ctl.addEventListener('control', manual);
  ctl.addEventListener('wake', schedule);
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!document.documentElement.hasAttribute('data-mn-expanded') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.stopImmediatePropagation();
        return;
      }
      manual();
    },
    { capture: true, passive: true }
  );
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.shiftKey || e.altKey) ctl.mouseButtons.left = act.TRUCK;
    },
    true
  );
  window.addEventListener('pointerup', () => setPan(pan));
  $('#follow').onclick = () => {
    if (follows) {
      manual();
      return;
    }
    follows = true;
    press('#follow', true);
    schedule();
  };
  $('#pan').onclick = () => setPan(!pan);
  $('#reset').onclick = () => {
    manual();
    setPan(false);
    frameCam(view(0), true);
    schedule();
  };
  canvas.ondblclick = $('#reset').onclick;
  $('#plus').onclick = () => {
    manual();
    ctl.zoomTo(cam.zoom * 1.22, true);
    schedule();
  };
  $('#minus').onclick = () => {
    manual();
    ctl.zoomTo(cam.zoom / 1.22, true);
    schedule();
  };
  MN.onTheme(schedule);
  const scrub = $('nav');
  let track;
  chapters.forEach((title, i) => {
    const b = document.createElement('button');
    const number = document.createElement('b');
    number.textContent = String(i + 1).padStart(2, '0');
    b.append(number, String(title));
    b.onclick = () => {
      const active = $('.mn-go').getAttribute('aria-label') === '暂停';
      track.seek(i + 0.38);
      if (active) track.play();
    };
    scrub.append(b);
  });
  const fmt = (n) => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0');
  track = MN.timeline(
    chapters.length + 1,
    (i, f, t, elapsed) => {
      time = t;
      seconds = elapsed;
      step = Math.min(i, chapters.length - 1);
      const mode = $('.mn-repeat');
      if (
        mode &&
        mode.value === 'segment' &&
        f === 0 &&
        t > 0 &&
        showing === t - 1 &&
        $('.mn-go').getAttribute('aria-label') === '暂停'
      )
        step = showing;
      if (showing !== step) {
        [...scrub.children].forEach((el, j) => {
          el.classList.toggle('current', step === j);
          el.setAttribute('aria-current', step === j ? 'step' : 'false');
        });
        showing = step;
      }
      const clock = $('#time');
      if (clock && track) setText(clock, fmt(seconds) + ' / ' + fmt(track.durationMs / 1000));
      $('.mn-playbar input').style.setProperty('--val', (time / chapters.length) * 100 + '%');
      schedule();
    },
    story.timing ?? story.ms
  );
  const clock = document.createElement('span');
  clock.id = 'time';
  $('.mn-repeat').before(clock);
  $('.mn-transport').append($('.toolbar'));
  track.seek(0);
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(host);
  resize();
  story.wire(schedule);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      last = 0;
      schedule();
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.target.closest('input,button,select,textarea') || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.code === 'Space') {
      e.preventDefault();
      $('.mn-go').click();
    }
    if (['ArrowRight', 'ArrowLeft'].includes(e.code)) {
      e.preventDefault();
      track.seek(time + (e.code === 'ArrowRight' ? 0.12 : -0.12));
    }
  });
  return track;
}
