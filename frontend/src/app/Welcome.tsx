import { Nova } from '../shared/Nova';
import { Skeleton } from '../shared/Thinking';

interface WelcomeProps {
  loading: boolean;
  error: string;
  hasRegions: boolean;
  onOpenRegions: () => void;
  onRetry: () => void;
}

/** 没有打开任何节点时的中间区域。 */
export function Welcome({ loading, error, hasRegions, onOpenRegions, onRetry }: WelcomeProps) {
  if (loading) return <main className="welcome-panel"><Skeleton lines={5} label="正在打开…" /></main>;
  if (error) {
    return (
      <main className="welcome-panel">
        <div className="center-state error-text" role="alert">
          {error}<button className="button secondary" onClick={onRetry}>重新读取</button>
        </div>
      </main>
    );
  }
  return (
    <main className="welcome-panel">
      <Nova mode="idle" energy={0.55} className="welcome-nova" />
      <div className="welcome-content">
        <h1>一个问题，<br /><em>两条独立路径。</em></h1>
        <p>从任何一条完整回答分叉，新分支记得来时的路，却不会和别的分支互相干扰。走得够远之后，再回头看看自己是怎么走过来的。</p>
        <button className="button primary" onClick={onOpenRegions}>
          {hasRegions ? '选择研究区域' : '创建第一个研究区域'}
        </button>
      </div>
    </main>
  );
}
