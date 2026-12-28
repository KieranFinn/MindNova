/** 独立文件共用启动入口。只把数据块作为 JSON 读取，失败提示按纯文本显示。 */
export function start<T>(mount: (main: HTMLElement, data: T) => void, fallback: string) {
  const main = document.querySelector('main');
  if (!main) return;
  try { mount(main, JSON.parse(document.getElementById('data')?.textContent ?? '{}')); }
  catch { main.textContent = fallback; }
}
