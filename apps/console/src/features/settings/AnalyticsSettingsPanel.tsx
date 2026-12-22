import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { ProjectAnalyticsConfig } from '../../types';

const DEFAULT_CONFIG: ProjectAnalyticsConfig = {
  enabled: true,
  collectEngagement: true,
  collectVitals: true,
  collectErrors: true,
  collectAutoEvents: true,
};

const ITEMS: readonly { key: keyof Omit<ProjectAnalyticsConfig, 'enabled'>; title: string; detail: string }[] = [
  { key: 'collectEngagement', title: '页面参与度', detail: '记录真实前台活跃停留时长、最大滚动阅读深度与跳出率。' },
  { key: 'collectVitals', title: 'Web 性能指标（Core Web Vitals）', detail: '采集 TTFB、FCP、LCP、CLS 与 INP，用于版本与灰度性能对比。' },
  { key: 'collectErrors', title: '轻量前端 JS 异常', detail: '捕获未处理的运行时异常与 Promise 拒绝（自动去敏并按会话限流）。' },
  { key: 'collectAutoEvents', title: '自动交互信号', detail: '自动记录外链点击、文件下载与代码块复制（不采集剪贴板正文）。' },
];

export function AnalyticsSettingsPanel({
  config,
  busy,
  onSave,
}: {
  config?: ProjectAnalyticsConfig;
  busy: boolean;
  onSave: (next: ProjectAnalyticsConfig) => Promise<void>;
}) {
  const baseline = { ...DEFAULT_CONFIG, ...config };
  const [draftOverride, setDraftOverride] = useState<ProjectAnalyticsConfig | null>(null);
  const draft = draftOverride ?? baseline;
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const dirty = (Object.keys(DEFAULT_CONFIG) as (keyof ProjectAnalyticsConfig)[]).some(
    (key) => draft[key] !== baseline[key],
  );

  async function save() {
    try {
      setError(null);
      setSaved(false);
      await onSave(draft);
      setDraftOverride(null);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存采集配置失败');
    }
  }

  return (
    <section aria-label="数据采集设置" className="mb-8 border-b border-edge/15 pb-8">
      <header className="mb-4">
        <h3 className="text-base font-semibold text-ink">数据采集开关</h3>
        <p className="mt-1 text-xs leading-5 text-ink-secondary">
          控制 Hachime 托管注入到此项目 HTML 的内置统计能力；保存后对新打开的页面立即生效，尊重浏览器 DNT/GPC。
        </p>
      </header>

      <div className="divide-y divide-edge/10 rounded-xl border border-edge/15 bg-panel">
        <label className="flex cursor-pointer items-start justify-between gap-4 px-4 py-3.5">
          <div>
            <span className="block text-sm font-medium text-ink">启用本项目数据采集</span>
            <span className="mt-0.5 block text-xs text-ink-tertiary">关闭后不再向此项目注入任何内置统计脚本。</span>
          </div>
          <input
            type="checkbox"
            checked={draft.enabled}
            disabled={busy}
            onChange={(event) => {
              setSaved(false);
              setDraftOverride({ ...draft, enabled: event.target.checked });
            }}
            className="mt-1 h-4 w-4 accent-current"
          />
        </label>

        {ITEMS.map((item) => (
          <label
            key={item.key}
            className={`flex items-start justify-between gap-4 px-4 py-3.5 ${draft.enabled ? 'cursor-pointer' : 'opacity-45'}`}
          >
            <div>
              <span className="block text-sm font-medium text-ink">{item.title}</span>
              <span className="mt-0.5 block text-xs text-ink-tertiary">{item.detail}</span>
            </div>
            <input
              type="checkbox"
              checked={draft[item.key]}
              disabled={busy || !draft.enabled}
              onChange={(event) => {
                setSaved(false);
                setDraftOverride({ ...draft, [item.key]: event.target.checked });
              }}
              className="mt-1 h-4 w-4 accent-current"
            />
          </label>
        ))}
      </div>

      {error ? <p role="alert" className="mt-3 text-xs text-danger-text">{error}</p> : null}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-xs text-ink-tertiary">
          {dirty ? '采集配置有未保存修改' : saved ? '采集配置已保存' : '与当前采集配置一致'}
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            className="mofu-btn-ghost h-9 px-3 text-xs"
            disabled={!dirty || busy}
            onClick={() => {
              setDraftOverride(null);
              setError(null);
              setSaved(false);
            }}
          >
            还原
          </button>
          <button
            type="button"
            className="mofu-btn-primary h-9 px-3.5 text-xs"
            disabled={!dirty || busy}
            onClick={() => void save()}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            保存采集设置
          </button>
        </div>
      </div>
    </section>
  );
}
