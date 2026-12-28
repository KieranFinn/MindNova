/** 图解和独立文件共用。内容一律按文本插入，元素跟随所属页面。 */
export function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, css = '', text = '') {
  const el = parent.ownerDocument.createElement(tag);
  if (css) el.className = css;
  if (text) el.textContent = text;
  return parent.appendChild(el);
}

export function button(parent: HTMLElement, label: string, action: (event: MouseEvent) => void, css = '') {
  const el = add(parent, 'button', css, label);
  el.type = 'button';
  el.onclick = action;
  return el;
}

export function title(el: HTMLElement, name: string) {
  if (el.title === name) return;
  el.title = name;
  el.setAttribute('aria-label', name);
}
