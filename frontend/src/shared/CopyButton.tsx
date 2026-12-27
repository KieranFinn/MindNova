import { useEffect, useState } from 'react';

interface CopyButtonProps {
  text: () => string;
  label?: string;
  className?: string;
}

export function CopyButton({ text, label = '复制', className = 'text-button' }: CopyButtonProps) {
  const [result, setResult] = useState<'done' | 'failed' | null>(null);

  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 1600);
    return () => clearTimeout(timer);
  }, [result]);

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
