import { Nova } from '../../shared/Nova';

const STAGES: Record<string, string> = {
  snapshot: '正在收拢走过的路', model: '模型正在分析，寻找其中的线索', saved: '就要成形了',
};

interface BigBangProps {
  generating: boolean;
  progress: number;
  stage: string;
  nodeCount: number;
  rounds: number;
}

/** 生成报告时：所有对话化成微尘往中间聚，进度走到哪，核就聚到多亮；报告写好的那一刻炸开。 */
export function BigBang({ generating, progress, stage, nodeCount, rounds }: BigBangProps) {
  return (
    <div className={`bigbang ${generating ? 'gathering' : 'bursting'}`}>
      <Nova mode={generating ? 'gather' : 'burst'} energy={0.4 + progress * 0.006} />
      {generating && (
        <p role="status">
          <strong className="pulse">{STAGES[stage] ?? '准备中'}…</strong>
          <span>{nodeCount} 个节点、{rounds} 轮对话。可以先去聊别的，不会打断。</span>
        </p>
      )}
    </div>
  );
}
