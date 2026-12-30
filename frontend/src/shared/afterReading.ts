/** 只在所在页面可见、内容没被侧栏或模态窗口挡住时计算停留时间。 */
export function canRead(row:Element) {
  const page = row.ownerDocument;
  return !page.hidden && row.isConnected && !row.closest('[inert],[aria-hidden="true"]')
    && (row.closest('dialog:modal') || !page.querySelector('dialog:modal'))
    && getComputedStyle(row).visibility === 'visible';
}

/** 露出足够面积并持续停留才算看过。离开窗口后重新计时，读过即解除观察。 */
export function afterReading(row: Element, seen: () => void, { ratio = 0.6, ms = 700, focus = false } = {}) {
  const page = row.ownerDocument;
  const events = new AbortController();
  const { signal } = events;
  let enough = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const readable = () => enough && !signal.aborted && (!focus || page.hasFocus()) && canRead(row);
  const restart = () => {
    clearTimeout(timer);
    if (readable()) timer = setTimeout(() => {
      if (!readable()) return;
      stop();
      seen();
    }, ms);
  };
  const watch = new IntersectionObserver(entries => {
    enough = entries[entries.length - 1].intersectionRatio >= ratio;
    restart();
  }, { threshold: ratio });
  function stop() {
    clearTimeout(timer);
    events.abort();
    watch.disconnect();
  }
  page.addEventListener('visibilitychange', restart, { signal });
  page.addEventListener('close', restart, { capture: true, signal });
  if (focus) {
    window.addEventListener('focus', restart, { signal });
    window.addEventListener('blur', restart, { signal });
  }
  watch.observe(row);
  return stop;
}
