import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, EyeOff } from 'lucide-react';

export function CopyValue({ label, value, secret = false }: { label: string; value: string; secret?: boolean }) {
  const [visible, setVisible] = useState(!secret);
  const [status, setStatus] = useState<'idle' | 'copied' | 'manual'>('idle');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (status === 'manual') {
      field.current?.focus();
      field.current?.select();
    }
    if (status !== 'copied') return;
    const timer = window.setTimeout(() => setStatus('idle'), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
    } catch {
      setVisible(true);
      setStatus('manual');
    }
  }

  return <div>
    <div className="mb-1.5 flex items-center justify-between gap-3 text-xs font-medium text-ink-secondary">
      {label}
      <span role="status" className={status === 'manual' ? 'text-warning-text' : 'text-success-text'}>
        {status === 'manual' ? '请手动复制选中的内容' : status === 'copied' ? '已复制' : ''}
      </span>
    </div>
    <div className="flex min-w-0 items-center rounded-xl border border-edge/15 bg-canvas px-1.5">
      <input ref={field} aria-label={label} readOnly value={value} autoComplete="off" spellCheck={false}
        type={visible ? 'text' : 'password'} onFocus={e => e.target.select()}
        className="h-11 min-w-0 flex-1 rounded-lg bg-transparent px-2 font-mono text-[13px] text-ink" />
      {secret && <button type="button" className="mofu-icon-button" onClick={() => { setStatus('idle'); setVisible(!visible); }}
        aria-label={(visible ? '隐藏' : '显示') + label}>{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>}
      <button type="button" className="mofu-icon-button" onClick={() => void copy()} aria-label={'复制' + label} title={'复制' + label}>
        {status === 'copied' ? <Check size={16} className="text-success-text" /> : <Copy size={16} />}
      </button>
    </div>
  </div>;
}
