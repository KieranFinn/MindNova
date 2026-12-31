import { defaultTreeAdapter as dom, html, parse, serializeOuter, type DefaultTreeAdapterTypes as T } from 'parse5';
import { instrument } from './instrument';
import runtime from './pageRuntime.js?raw';
import { diagramSpacing, initialTheme, pageStyle } from './pageStyle';
import diagramSkin from './diagramSkin.css?raw';
import phoneSkin from './diagramPhone.css?raw';
import phone from './diagramPhone.js?raw';
import diagramTempo from './diagramTempo.js?raw';
import diagramGuide from './diagramGuide.js?raw';
import diagramKit from './diagramKit.js?raw';
import diagramCamera from './diagramCamera.js?raw';
import themeRuntime from './themeRuntime.js?raw';
import type { ThemeId } from '../../../shared/theme';

const strip = new Set(['base', 'frame', 'frameset', 'iframe', 'portal', 'fencedframe', 'object', 'embed',
  'applet', 'link', 'bgsound', 'noembed', 'noscript']);
const blockedAttributes = new Set(['nonce', 'integrity', 'target', 'formtarget', 'action', 'formaction',
  'srcdoc', 'download', 'ping', 'autofocus', 'autoplay', 'capture', 'is']);
const address = new Set(['src', 'href', 'poster', 'background', 'codebase', 'manifest', 'lowsrc', 'longdesc']);
const executable = /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script(?:1\.[0-9])?|module|text\/(?:jscript|livescript))$/;
const isElement = (node: T.ChildNode): node is T.Element => 'tagName' in node;
const attr = (el: T.Element, name: string) => el.attrs.find(a => a.name.toLowerCase() === name)?.value;
const content = (el: T.Element) => el.childNodes.map(node => 'value' in node ? node.value : '').join('');
const scriptMode = (el: T.Element) => (attr(el, 'type') || '').trim().toLowerCase().split(';')[0].trim();

export function build(source: string, theme: ThemeId = 'light', themed = false, library = '') {
  if (source.length > 460800) throw new RangeError('size');
  const doc = parse(source);
  const root = doc.childNodes.find(isElement);
  if (root?.tagName !== 'html') throw new Error('page');
  const head = root.childNodes.find(node => isElement(node) && node.tagName === 'head') as T.Element | undefined;
  if (!head) throw new Error('head');
  const guard = '__mn' + Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16)).join('');
  const trusted = (runtime.replace('__MN_GUARD__', guard).replace('__MN_THEMED__', String(themed)) + '\n' + themeRuntime
    + (themed ? "\n(() => {\n'use strict';\n" + phone + '\n' + diagramCamera + '\n' + diagramTempo + '\n' + diagramGuide + '\n' + diagramKit + '\n})();\n' + library : '')).replace(/\r\n?/g, '\n');
  const scripts: string[] = [trusted];
  const handlers = new Set<string>();
  let limited = false, invalid = false, nodes = 0;
  const checkpoint = (value: string, kind: 'handler' | 'module' | 'script') => {
    try {
      return instrument(value, guard, kind, themed);
    } catch (error) {
      if (error instanceof RangeError) throw error;
      invalid = true;
      return '';
    }
  };
  function clean(container: T.ParentNode, depth: number) {
    if (depth > 130) throw new RangeError('depth');
    container.childNodes = container.childNodes.filter(node => {
      if (++nodes > 24000) throw new RangeError('elements');
      if (!isElement(node)) return true;
      const tag = node.tagName.toLowerCase();
      if (strip.has(tag)) {
        if (tag !== 'noscript' && tag !== 'noembed' && tag !== 'base') limited = true;
        return false;
      }
      if (tag === 'meta' && (attr(node, 'http-equiv') != null || attr(node, 'charset') != null)) return false;
      if (tag === 'script') {
        if (attr(node, 'src') !== undefined || attr(node, 'href') !== undefined || node.namespaceURI !== html.NS.HTML) {
          limited = true;
          return false;
        }
        const mode = scriptMode(node);
        if (!mode || executable.test(mode)) {
          const safe = checkpoint(content(node), mode === 'module' ? 'module' : 'script');
          if (!safe.trim()) return false;
          scripts.push(safe);
          node.childNodes = [];
          dom.insertText(node, safe);
        } else if (mode === 'importmap' || mode === 'speculationrules') {
          limited = true;
          return false;
        }
      }
      if (tag === 'input' && /^(?:file|password)$/i.test(attr(node, 'type') ?? '')) {
        limited = true;
        node.attrs.push({ name: 'disabled', value: '' });
      }
      node.attrs = node.attrs.filter(a => {
        const name = a.name.toLowerCase(), value = a.value.trim();
        if (blockedAttributes.has(name) || name === 'autocomplete') return false;
        if (name.startsWith('on')) {
          if (!/^on[a-z]+$/.test(name) || name === 'onbeforeunload' || name === 'onunload') return false;
          const code = checkpoint(a.value, 'handler');
          if (!code.trim()) return false;
          a.value = code;
          handlers.add(code);
        }
        if (name === 'srcset' || name === 'imagesrcset') { limited = true; return false; }
        if (address.has(name) && value && !value.startsWith('#')) {
          if (/^data:(?:image|audio|video|font)\//i.test(value) && tag !== 'a' && tag !== 'area') return true;
          if (tag !== 'a' && tag !== 'area') limited = true;
          return false;
        }
        return true;
      });
      if (['input', 'textarea', 'form'].includes(tag)) node.attrs.push({ name: 'autocomplete', value: 'off' });
      if (tag === 'template' && 'content' in node) clean(node.content as T.DocumentFragment, depth + 1);
      clean(node, depth + 1);
      return true;
    });
  }
  clean(doc, 0);
  if (scripts.length > 64 || handlers.size > 96) throw new RangeError('scripts');
  // 第一段脚本是系统自己的。序列化后只允许哈希与已检查正文完全相符的可执行块。
  const install = dom.createElement('script', html.NS.HTML, []);
  dom.insertText(install, trusted);
  root.attrs = root.attrs.filter(item => item.name !== 'data-mn-theme');
  root.attrs.push({ name:'data-mn-theme', value: initialTheme(theme) });
  const base = dom.createElement('style', html.NS.HTML, [{ name:'data-mn-base', value:'' }]);
  dom.insertText(base, pageStyle + (themed ? diagramSpacing + diagramSkin + phoneSkin : ''));
  const charset = dom.createElement('meta', html.NS.HTML, [{ name: 'charset', value: 'utf-8' }]);
  for (const el of [install, base, charset]) {
    el.parentNode = head;
    head.childNodes.unshift(el);
  }
  const page = '<!DOCTYPE html>' + serializeOuter(root);
  if (new TextEncoder().encode(page).length > 1048576) throw new RangeError('size');
  const payload = JSON.stringify({ html: page, scripts, handlers: [...handlers] });
  return { payload, limited, invalid };
}
