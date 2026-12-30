import { onPhone } from '../../shared/shell';
import { useId } from 'react';
import type { Opportunity, Reading } from '../../shared/types';
import { useTarget, type Target } from './AnalysisAccess';

interface ReportOfferProps {
  item: Opportunity;
  onDismiss: () => void;
  onGenerate: (target: Target) => void;
}

/** 展开即可看到本次实际材料。这里只展示普通文本，不执行题干、回答或图里的脚本。 */
export function ReportOffer({ item, onGenerate, onDismiss }: ReportOfferProps) {
  const description = useId();
  const target = useTarget('report');
  if (!target) return null;
  const entries = [...item.data.前因, ...item.data.先后两侧];
  const includes = [
    entries.some((entry) => entry.这次作答) && '题干、所选与题设答案及解析',
    entries.some((entry) => entry.这次实验) && '实验参数与记录的输出',
  ].filter(Boolean).join('、');
  const disclosure = <div id={description} className="muted">
        点击生成后，将对照线索、本区域的思路名称与问答节选{includes && '和' + includes}{target.note}
      </div>;
  return (
    <section className="insight-offer" aria-label="本区域有一组值得核对的材料">
      <div className="insight-offer-head">
        {item.fits
          ? <button className="text-button" type="button" aria-describedby={description} onClick={() => onGenerate(target)}>
              ✦ 生成 Big Bang
            </button>
          : <strong>对照材料超出当前模型预算</strong>}
        <button className="icon-button" onClick={onDismiss} title="忽略这组对照" aria-label="忽略这组对照">×</button>
      </div>
      <p>{item.reason}</p>
      {(!onPhone || includes) && disclosure}
      <details>
        <summary>查看发送内容</summary>
        {onPhone && !includes && disclosure}
        {item.data.前因.map((row, i) => <Entry key={'lead-' + i} row={row} title="前因" />)}
        {item.data.先后两侧.map((row, i) => <Entry key={'side-' + i} row={row} title={i ? '第二处' : '第一处'} />)}
      </details>
    </section>
  );
}

function Entry({ row, title }: { row: Reading; title: string }) {
  const data = row.这次作答 ?? row.这次实验;
  return (
    <div className="insight-material">
      <strong>{title} · {row.所在思路}</strong>
      <p>{row.问题}</p>
      <p className="muted">{row.回答节选}</p>
      {data && Object.entries(data).map(([name, value]) => (
        <p key={name}>{name} · {typeof value === 'string' ? value : JSON.stringify(value)}</p>
      ))}
    </div>
  );
}
