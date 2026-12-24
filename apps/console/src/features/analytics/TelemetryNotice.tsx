import { RefreshCw } from 'lucide-react';
import { ApiError } from '../../utils/api';

export function TelemetryNotice({ title, error, mismatch, schema, retry }: {
  title: string;
  error?: unknown;
  mismatch?: boolean;
  schema?: boolean;
  retry?: () => void;
}) {
  const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
  const message = denied ? '当前会话已失效或没有访问权限，请重新登录。'
    : error ? '暂时无法读取数据，请稍后重试。'
    : mismatch ? '返回的统计范围与当前选择不一致，请检查服务端版本并刷新。'
    : schema ? '统计表或字段缺失，请先运行服务端数据库迁移。'
    : '访问统计未启用。';
  const failed = Boolean(error || mismatch || schema);
  return (
    <div role={failed ? 'alert' : 'status'} className="my-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-edge/15 bg-panel p-4 text-sm">
      <div>
        <p className="font-medium text-ink">{title}</p>
        <p className="mt-1 text-xs leading-5 text-ink-secondary">{message}</p>
      </div>
      {retry && failed && !denied && <button type="button" onClick={retry} className="mofu-btn-ghost min-h-11 px-3 text-xs">
        <RefreshCw size={14} />重试
      </button>}
    </div>
  );
}
