import { Hint } from '../../shared/Hint';

const STAGES: Record<string, string> = {
  snapshot: '正在收拢走过的路', model: '模型正在分析', saved: '就要好了',
};

interface BigBangProps {
  generating: boolean;
  progress: number;
  stage: string;
}

/** 生成报告时只有一个圆，走到哪一步就长到多大；写好了，它散开，报告出来。 */
export function BigBang({ generating, progress, stage }: BigBangProps) {
  return (
    <div className={`bigbang ${generating ? '' : 'done'}`}>
      <i aria-hidden="true" style={{ transform: `scale(${generating ? 0.3 + progress * 0.006 : 1})` }} />
      {generating && <p role="status">{STAGES[stage] ?? '准备中'}…<Hint id="report.meanwhile" inline>可以先去聊别的，不会打断。</Hint></p>}
    </div>
  );
}
