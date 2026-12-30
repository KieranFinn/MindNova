import { useEffect, useLayoutEffect, useRef } from 'react';
import { crowded } from './useQuiet';
import { EvidenceLinks } from './EvidenceLinks';
import { afterReading } from '../../shared/afterReading';
import { CapsuleMark } from '../capsule/CapsuleMark';
import type { Inspiration, Preview } from './useInspiration';
import { Perch } from '../companion/Companion';
import { choose } from '../companion/roam';
import '../../styles/inspiration.css';

/** 独立于全局队列，不参与计数、排序、拖放或删除。 */
export function IdeaChip({ offer }: { offer: NonNullable<Inspiration['offer']> }) {
  const element = useRef<HTMLDivElement>(null);
  // 首帧就让出真实清单的空间。只推迟本次显示，不记为查看或忽略。
  useLayoutEffect(() => {
    const rail = element.current?.parentElement;
    if (rail && crowded(rail)) offer.defer();
  });
  useEffect(() => {
    const row = element.current;
    if (row) return afterReading(row, offer.shown, { ratio: 0.65, ms: 600, focus: true });
  }, [offer]);
  return <div className="idea-chip" ref={element}>
    <button type="button" className="idea-open" onClick={() => { choose('idea'); offer.open(); }}
      aria-label={'在本对话预览追问 · ' + offer.title} title={offer.title + ' · 预览本节点追问'}>
      <Perch place="idea"><CapsuleMark /></Perch><span>{offer.title}</span>
    </button>
    <button type="button" className="idea-dismiss" onClick={offer.dismiss} aria-label="忽略这条灵感" title="忽略这条灵感">×</button>
  </div>;
}

/** 点开之后才展示出处。点击证据进入原区域的相应回放，绝不自动引用材料。 */
export function IdeaNote({ preview }: { preview: Preview }) {
  const { idea, filled } = preview;
  return <div className="idea-note">
    <details>
      <summary>灵感追问 · 查看依据</summary>
      <div className="idea-explanation">
        <strong>{idea.title}</strong>
        <p>{idea.why}</p>
        <EvidenceLinks rows={idea.evidence} replay={preview.replay} />
        {idea.check && <p>{idea.check}</p>}
        <div className="idea-feedback">
          <button className="text-button" onClick={preview.reject} type="button">判断不对</button>
          <button className="text-button" onClick={preview.dismiss} type="button">忽略这条灵感</button>
        </div>
      </div>
    </details>
    <button type="button" className="text-button" onClick={preview.close}
      title={filled ? '保留草稿，作为普通问题发送' : '收起预设提问'}>{filled ? '解除关联' : '收起'}</button>
  </div>;
}
