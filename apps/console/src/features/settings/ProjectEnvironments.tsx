import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ChevronRight, Loader2, LockKeyhole, Plus } from 'lucide-react';
import { ApiError, request } from '../../utils/api';
import { useLocale } from '../../i18n/locale';

type Environment = { project: string; label: string };
type EnvironmentList = {
  parentProject: string;
  environment: Environment | null;
  environments: Environment[];
};

function validationMessage(project: string, label: string) {
  if (!label) return null;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(label)) return '请使用小写字母、数字和分隔用的短横线。';
  if (/^(?:prod|production)$|(?:^|-)v[0-9]+$|(?:^|-)pv-[a-f0-9]{24}$/.test(label)
    || /^pv-[a-f0-9]{24}$/.test(`${project}-${label}`)) return '此标识已保留，请换一个。';
  if (project.length + label.length + 1 > 63) return '完整项目名不能超过 63 个字符，请缩短标识。';
  return null;
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.outcomeUnknown) return '创建结果尚未确认。请先刷新环境列表，再决定是否重试。';
    if (error.status === 409) return '环境、项目名或域名已被占用。请检查已有项目或更换标识。';
    if (error.status === 404) return '找不到项目或服务端还不支持环境。请核对项目和服务端版本。';
    if (error.status === 400) return '环境标识无效，请修改后重试。';
  }
  return '无法处理环境请求。请检查网络和管理员权限。';
}

function useEnvironmentList(project: string, enabled: boolean) {
  return useQuery({
    queryKey: ['project-environments', project],
    enabled, retry: false, staleTime: 30_000, refetchOnWindowFocus: false,
    queryFn: ({ signal }) => request<EnvironmentList>(
      `/releases/projects/${encodeURIComponent(project)}/environments`, { signal, redirect: 'error' },
    ),
  });
}

// Only mounted for an explicit environment in the project overview. Project
// names, including names ending in -stg or -pre, are never evidence of a link.
export function EnvironmentIdentity({ project, canRead }: { project: string; canRead: boolean }) {
  useLocale();
  const query = useEnvironmentList(project, canRead);
  const parent = query.data?.parentProject;
  const target = query.data?.environment;
  const matched = canRead && !query.error && target?.project === project &&
    typeof parent === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(parent) &&
    typeof target.label === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(target.label) &&
    project === parent + '-' + target.label;
  return <div className="mb-3 flex min-w-0 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5">
    <span className="inline-flex items-center gap-1.5 font-medium">
      <LockKeyhole size={13} aria-hidden="true" />私密环境
    </span>
    {matched ? <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
      <Link className="break-all font-mono underline underline-offset-4" to={`/projects/${parent}`}
        aria-label={`返回生产项目 ${parent}`}>{parent}</Link>
      <ChevronRight aria-hidden="true" size={12} className="shrink-0 text-ink-tertiary" />
      <code className="break-all">{target.label}</code>
    </span> : <code className="break-all">{project}</code>}
    <span className="text-ink-secondary">发布仅影响此环境。环境站点跟随版本切换，版本预览保持不变。</span>
    {canRead && !query.isPending && !matched && <button type="button" className="min-h-10 underline" disabled={query.isFetching}
      onClick={() => void query.refetch()}>重新确认所属项目</button>}
  </div>;
}

export function ProjectEnvironments({ project }: { project: string }) {
  return <EnvironmentPanel key={project} project={project} />;
}

function EnvironmentPanel({ project }: { project: string }) {
  useLocale();
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [label, setLabel] = useState('');
  const hint = useId();
  const endpoint = `/releases/projects/${encodeURIComponent(project)}/environments`;
  const queryKey = ['project-environments', project];
  const list = useEnvironmentList(project, expanded);
  const create = useMutation({
    mutationFn: (value: string) => request<Environment>(endpoint, {
      method: 'POST', body: JSON.stringify({ label: value }),
    }),
    retry: false,
    onSuccess: async () => {
      setLabel('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey }),
        queryClient.invalidateQueries({ queryKey: ['project-overviews'] }),
      ]);
    },
  });
  const invalid = validationMessage(project, label);
  const autoName = `${project}-${label}`;
  const uncertain = create.error instanceof ApiError && create.error.outcomeUnknown;
  const data = list.data;

  return <details className="group mt-7 border-y border-edge/15" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 text-sm font-medium">
      <ChevronRight aria-hidden="true" className="h-4 w-4 transition-transform group-open:rotate-90" />
      高级设置 · 独立环境
    </summary>
    {expanded && <div className="space-y-4 pb-5 text-sm">
      {list.isPending && <p role="status">正在读取环境…</p>}
      {(list.error || create.error) && <div className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-danger-text">{errorMessage(list.error || create.error)}</p>
        <button type="button" className="mofu-btn-ghost" disabled={list.isFetching} onClick={async () => {
          const result = await list.refetch();
          if (result.isSuccess) {
            if (uncertain) void queryClient.invalidateQueries({ queryKey: ['project-overviews'] });
            create.reset();
          }
        }}>刷新环境列表</button>
      </div>}
      {data && !list.error && (data.environment ? <>
        <p className="leading-6 text-ink/70">这是独立的私有环境。若要新增其他环境，请返回生产项目。</p>
        <Link className="break-all font-mono underline underline-offset-4" to={`/projects/${encodeURIComponent(data.parentProject)}/settings/runtime`}>
          {data.parentProject}
        </Link>
      </> : <>
        <p className="max-w-2xl leading-6 text-ink/70">创建后可独立发布和灰度，生产站点不变。环境需要授权链接，访问不计入内置统计。</p>
        {data.environments.length > 0 && <ul className="divide-y divide-edge/15">
          {data.environments.map(item => <li key={item.project} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <Link className="break-all font-mono underline underline-offset-4" to={`/projects/${encodeURIComponent(item.project)}`}>{item.project}</Link>
            <code className="break-all text-xs text-ink/70">{`hachime deploy --project ${item.project}`}</code>
          </li>)}
        </ul>}
        <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          if (label && !invalid && !create.isPending && !uncertain) create.mutate(label);
        }}>
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 flex-[1_1_200px] font-medium">
              环境标识
              <input className="mofu-field mt-2" autoComplete="off" placeholder="stg" value={label}
                disabled={create.isPending || uncertain} aria-describedby={hint} aria-invalid={Boolean(invalid)}
                onChange={event => { setLabel(event.target.value); create.reset(); }} />
            </label>
            <button type="submit" className="mofu-btn-primary min-h-11"
              disabled={!label || Boolean(invalid) || create.isPending || uncertain}>
              {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              创建环境
            </button>
          </div>
          <p id={hint} className={`break-all text-xs leading-5 ${invalid ? 'text-danger-text' : 'text-ink/70'}`}>
            {invalid || (label ? `新项目名为 ${autoName}。不会复制生产版本、口令策略或脚本。` : '例如 stg 或 pre。仅给普通项目加上后缀不会创建私密环境。')}
          </p>
          {create.isSuccess && <p role="status" className="break-all text-xs">{`已创建 ${create.data.project}，等待首次发布。`}</p>}
        </form>
      </>)}
    </div>}
  </details>;
}
