import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CopyButton } from '../../../shared/CopyButton';
import { singlePress } from '../../../shared/keyboard';
import { perFrame } from '../../../shared/motion';
import { THEMES } from '../../../shared/theme';
import { useEvent } from '../../../shared/useEvent';
import { openPage, type Page } from './page';
import { DockSurface, DockToggle, useDockItem, type Placement } from '../Dock';
import { useExpansion } from '../Viewport';
import { StudioLesson, type LessonRef } from '../StudioLesson';
import './preview.css';

type Props = { source: string; title?: string; themed?: boolean; studio?: boolean; lesson?: LessonRef };

// 只发送固定外观编号。子文档既拿不到宿主的样式表、偏好内容，也不需要访问宿主窗口。
function appearance(node: HTMLElement | null) {
  const id = node?.ownerDocument.documentElement.dataset.theme;
  return THEMES.find(item => item.id === id)?.id ?? 'light';
}

// 阅读长对话时只保留最近浏览的未操作页面，不能把正在作答的表单自动回收。
const resident = new Map<Element, () => void>();
function usePageVisibility(full: boolean, touched: boolean, placement: Placement) {
  const holder = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [shown, setShown] = useState(false);
  const [inFront, setInFront] = useState(false);
  const [keep, setKeep] = useState(false);
  useEffect(() => {
    const box = holder.current;
    if (!box) return;
    const root = box.closest('.message-scroll');
    const fit = () => {
      if (root?.clientHeight) box.style.setProperty('--inline-limit', Math.max(180, root.clientHeight - 84) + 'px');
    };
    const area = new ResizeObserver(fit);
    if (root) { fit(); area.observe(root); }
    const warm = new IntersectionObserver(entries => setNear(entries[entries.length - 1].isIntersecting),
      { root, rootMargin: '260px 0px' });
    const visible = new IntersectionObserver(entries => setShown(entries[entries.length - 1].isIntersecting));
    const page = box.ownerDocument;
    const listen = () => setInFront(!page.hidden);
    listen();
    page.addEventListener('visibilitychange', listen);
    warm.observe(box);
    visible.observe(box);
    return () => {
      area.disconnect();
      warm.disconnect();
      visible.disconnect();
      page.removeEventListener('visibilitychange', listen);
    };
  }, []);
  const live = near || shown || full || placement.pinned || placement.moving;
  useEffect(() => {
    const box = holder.current;
    if (!box) return;
    if (live) setKeep(true);
    else if (keep && !touched) {
      resident.set(box, () => setKeep(false));
      while (resident.size > 5) {
        const first = resident.keys().next().value;
        if (!first) break;
        resident.get(first)?.();
        resident.delete(first);
      }
    }
    return () => { resident.delete(box); };
  }, [keep, live, touched]);
  const active = inFront && (full || (placement.pinned ? placement.visible : shown));
  return { holder, present: live || keep || touched, active };
}

export const HtmlPreview = memo(function HtmlPreview({ source, title, themed = false, studio = false, lesson }: Props) {
  const label = title || 'HTML 交互页面';
  const { props, occupied, full, leave, toggle, failed } = useExpansion(label);
  const dialog = props.ref;
  const frame = useRef<HTMLIFrameElement>(null);
  const [sourceView, setSource] = useState(false);
  const [study, setStudy] = useState(false);
  const [touched, setTouched] = useState(false);
  useLayoutEffect(()=>{
    setSource(false);
    setTouched(false);
    setStudy(false);
    resize(410);
  },[source]);
  const placement = useDockItem(label, 'html');
  const { holder, present, active } = usePageVisibility(full, touched, placement);
  useLayoutEffect(() => {
    if (placement.pinned) setTouched(true);
  }, [placement.pinned, source]);
  const [revision, restart] = useState(0);
  const [height, resize] = useState(410);
  const [page, show] = useState<Page | null>(null);
  const [ready, markReady] = useState(false);
  const [note, warn] = useState('');
  const [error, fail] = useState('');
  const running = active && !sourceView;

  useLayoutEffect(() => {
    show(null);
    markReady(false);
    warn('');
    fail('');
    if (!present) return;
    const controller = new AbortController();
    const { signal } = controller;
    openPage(source, signal, appearance(holder.current), themed, studio).then(value => {
      if (!signal.aborted) show(value);
    }).catch(cause => {
      if (!signal.aborted) {
        fail(cause instanceof Error && /[\u4e00-\u9fa5]/.test(cause.message) ? cause.message : '未能打开页面，已保留源码。');
        setSource(true);
      }
    });
    return () => controller.abort();
  }, [source, revision, present, holder, themed, studio]);

  const visibility = useEvent(() => {
    if (page) frame.current?.contentWindow?.postMessage({
      channel: 'mindnova-visibility', key: page.key, visible: running, theme: appearance(frame.current),
      expanded: themed && (full || placement.pinned), fullscreen: studio && full,
    }, '*');
  });
  useLayoutEffect(() => {
    if (!page) return;
    const fit = perFrame((height: number) => resize(height));
    const listen = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow || !event.data
        || (event.origin && event.origin !== 'null' && event.origin !== 'mindnova-preview://isolated')
        || event.data.channel !== 'mindnova-page' || event.data.key !== page.key) return;
      const { action, value } = event.data;
      if (action === 'ready') {
        markReady(true);
        warn(current => current === '页面未响应，可重新加载或查看源码。' ? '' : current);
        visibility();
      }
      else if (action === 'escape') leave();
      else if (action === 'touched') setTouched(true);
      else if (action === 'height' && !dialog.current?.matches(':modal') && Number.isFinite(value)) {
        // 主题图随对话滚动。限制异常长页和依赖视口高度的布局能撑开的空间。
        fit(Math.round(Math.max(96, Math.min(themed ? 3200 : 850, value))));
      } else if (action === 'problem') warn('部分脚本或资源未能运行，可以查看源码。');
      else if (action === 'budget') {
        fail('页面计算超出限制，已停止运行。');
        show(null);
        setSource(true);
      }
    };
    const element = frame.current?.ownerDocument.documentElement;
    const changes = new MutationObserver(visibility);
    if (element) changes.observe(element, { attributes: true, attributeFilter: ['data-theme'] });
    window.addEventListener('message', listen);
    return () => { changes.disconnect(); window.removeEventListener('message', listen); fit.cancel(); };
  }, [page, visibility, leave, themed]);
  // 切源码或滚出视区只通知暂停，保留该页面已收到、待下一帧应用的高度。
  useLayoutEffect(visibility, [page, running, visibility, full, placement.pinned]);
  useEffect(() => {
    if (!page || ready) return;
    const timer = window.setTimeout(() => warn('页面未响应，可重新加载或查看源码。'), 6500);
    return () => window.clearTimeout(timer);
  }, [page, ready]);

  const reset = () => {
    setSource(false);
    setTouched(false);
    restart(n => n + 1);
  };
  const message = error || (failed && '窗口暂时不能展开。') || note || page?.note;
  return <div className="html-answer" ref={holder} style={full && !placement.pinned ? { height: occupied } : undefined}>
    <DockSurface placement={placement}>
    <dialog {...props} className="html-page" data-studio={studio && !sourceView || undefined} data-study={study || undefined}>
      <div className="html-bar">
        <span className="html-page-title" title={label}>{label}</span>
        <div className="html-tools" onKeyDown={singlePress}>
          {sourceView && <CopyButton text={() => source} label="复制源码" />}
          {!error && <button type="button" className="text-button" aria-pressed={sourceView}
            onClick={() => setSource(!sourceView)}>{sourceView ? '返回预览' : '源码'}</button>}
          {(!sourceView || error) && <button type="button" className="text-button"
            title="重新打开页面，清空本次输入" onClick={reset}>{error ? '重试' : '重新开始'}</button>}
          {!full && <DockToggle placement={placement} />}
          {studio && full && lesson && !sourceView &&
            <button type="button" className="text-button studio-study-toggle" aria-expanded={study}
              onClick={() => setStudy(!study)}>{study ? '收起学习' : '学习'}</button>}
          <button data-expand="" type="button" className="text-button" onClick={toggle} aria-expanded={full}>
            {full ? '退出全屏' : '全屏'}
          </button>
        </div>
      </div>
      {message && <div className="html-notice" role="status">{message}</div>}
      <div className="html-surface" data-themed={themed || undefined} data-source={sourceView || undefined}
        style={!full && !placement.pinned ? { height: Math.max(height, sourceView ? 340 : 0) } : undefined}>
        {!page && !sourceView && <div className="html-loading" role="status">正在准备页面…</div>}
        {page && <iframe key={page.key} ref={frame} hidden={sourceView} title={label}
          sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'; payment 'none'"
          src={page.url} onLoad={visibility} />}
        {sourceView && <pre tabIndex={0}><code>{source}</code></pre>}
      </div>
      {page && ready && lesson && !sourceView &&
        <StudioLesson key={page.key} frame={frame} pageKey={page.key} {...lesson} />}
    </dialog>
    </DockSurface>
  </div>;
});
