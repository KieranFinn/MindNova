import { onPhone } from '../../shared/shell';

/** 手机使用原生选择器直接跳组，避免翻页键把定位和切换范围挤出屏幕。 */
export function MapPages({ page, pages, onPick, predicted = false }: {
  page: number; pages: number; onPick: (page: number) => void; predicted?: boolean;
}) {
  if (pages < 2) return null;
  const label = predicted ? '预测' : '';
  if (onPhone) return (
    <select className="scope-pages" aria-label={label + '分组'} value={page} onChange={event => onPick(Number(event.target.value))}>
      {Array.from({ length: pages }, (_, index) => <option key={index} value={index}>{index + 1}/{pages}</option>)}
    </select>
  );
  return <div className="scope-pages">
    <button type="button" aria-label={'上一组' + label} disabled={!page} onClick={() => onPick(page - 1)}>‹</button>
    <span>{page + 1}/{pages}</span>
    <button type="button" aria-label={'下一组' + label} disabled={page === pages - 1} onClick={() => onPick(page + 1)}>›</button>
  </div>;
}
