import { useLeaving } from '../shared/Linger';

export function Scrim({ onClose }: { onClose: () => void }) {
  return <button className={`drawer-scrim ${useLeaving() ? 'leaving' : ''}`} aria-label="关闭抽屉" onClick={onClose} />;
}

export function Notice({ text, onClose, onFind }: { text: string; onClose: () => void; onFind?: () => void }) {
  const leaving = useLeaving();
  return (
    <div className={`global-error ${leaving ? 'leaving' : ''}`} role={leaving ? undefined : 'alert'}>
      <span>{text}</span>
      {onFind && <button className="find-draft" onClick={onFind}>找回草稿</button>}
      <button onClick={onClose} aria-label="关闭提示">×</button>
    </div>
  );
}
