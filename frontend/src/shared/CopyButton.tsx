import { useFeedback } from './useFeedback';

interface CopyButtonProps {
  text: () => string;
  label?: string;
  className?: string;
}

export function CopyButton({ text, label = '复制', className = 'text-button' }: CopyButtonProps) {
  const [result, setResult] = useFeedback<'done' | 'failed'>();

  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text());
          setResult('done');
        } catch {
          setResult('failed');
        }
      }}
    >
      {result === 'done' ? '已复制' : result === 'failed' ? '复制失败' : label}
    </button>
  );
}
