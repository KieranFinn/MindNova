import styles from './stage.css';
import responsive from './responsive.css';
import skeleton from './stage.html';
import { makeScene } from './stage.js';
import { section } from './shield.js';
import { $, group, paint, cube, ellipsoid, pipe, tube, clamp } from './geometry.js';

// 只有随应用打包的常量参与模板解析。讲解、标题和标签均以纯文本展示。
function mount(factory, basic) {
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', () => mount(factory, basic), { once: true });
    return;
  }
  const style = document.createElement('style');
  style.textContent = styles + '\n' + responsive;
  document.head.append(style);
  const template = document.createElement('template');
  template.innerHTML = skeleton;
  document.body.replaceChildren(template.content);
  if (basic) {
    $('#studio').classList.add('basic');
    $('#world').setAttribute('aria-label', '三维场景，拖动旋转，按 Shift 拖动平移，使用加减按钮缩放');
  }
  try {
    return makeScene($('#world'), factory);
  } catch (error) {
    const note = $('#oops');
    note.hidden = false;
    note.textContent = /webgl/i.test(String(error))
      ? '此设备无法启动 WebGL 2，暂时不能显示三维场景。'
      : '场景初始化失败，请检查图解源码。';
    throw error;
  }
}

function scene(opts) {
  return mount((root) => {
    const chapters = Array.isArray(opts.chapters) && opts.chapters.length ? opts.chapters.slice(0, 8) : ['演示'];
    const shots = Array.isArray(opts.shots)
      ? opts.shots
          .filter((a) => Array.isArray(a) && a.length === 7 && a.every(Number.isFinite))
          .sort((a, b) => a[0] - b[0])
      : [];
    if (!shots.length) shots.push([0, 0, 0, 0, 1, -0.35, 0.24]);
    const tags = [];
    const api = {
      root,
      group: (x, y, z) => group(root, x, y, z),
      box: (x, y, z, w, h, d, color) => cube(root, paint(color), x, y, z, w, h, d),
      ball: (x, y, z, r, color) => ellipsoid(root, paint(color), x, y, z, r, r, r),
      rod: (a, b, r, color) => pipe(root, paint(color), a, b, r),
      path: (points, r, color) => tube(root, paint(color), points, r),
      label: (text, at, offset = [28, -30]) => tags.push([String(text), at, offset]),
    };
    opts.init?.(api);
    return {
      chapters,
      shots,
      span: clamp(Number(opts.span) || 12, 1, 90),
      minHeight: clamp(Number(opts.minHeight) || 6, 1, 90),
      timing: { intro:document.documentElement.hasAttribute('data-mn-phone') ? opts.intro : undefined, actions:opts.actions, totalMs:opts.totalMs, stepMs:opts.stepMs, ms:opts.ms || 3500 },
      wire() {},
      update(t, step, zoom, dark, width, seconds) {
        tags.length = 0;
        const caption = opts.update?.(t, api, step, seconds);
        return { tags, caption: (t === 0 && opts.intro) || (caption ?? opts.captions?.[step] ?? chapters[step]) };
      },
    };
  }, true);
}

window.Studio = Object.freeze({
  ...window.Studio,
  scene,
  shield: (options) => mount((root) => section(root, options || {}), false),
});
