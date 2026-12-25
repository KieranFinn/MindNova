import type { CSSProperties } from 'react';
import { CapsuleMark } from './CapsuleMark';
import type { CapsuleDrag } from './useCapsuleDrag';

/** 跟着手走的那颗胶囊。到了图谱上方长成节点的样子，落进区域时缩成一点。 */
export function CapsuleGhost({ held, ghost }: Pick<CapsuleDrag, 'held' | 'ghost'>) {
  if (!held) return null;
  const { capsule, phase, over, size } = held;
  const shape = over?.kind === 'graph' ? 'as-node' : over ? 'as-seed' : '';
  return (
    <div ref={ghost} className={`capsule-ghost ${phase} ${shape}`} aria-hidden="true">
      <div className="capsule-ghost-body" style={{ width: size.width, height: size.height, '--unit': `${size.height / 66}px` } as CSSProperties}>
        <CapsuleMark />
        <span>
          <strong>{capsule.title}</strong>
          <small>{capsule.rounds ? `${capsule.rounds} 轮` : '还没聊'}</small>
        </span>
      </div>
    </div>
  );
}
