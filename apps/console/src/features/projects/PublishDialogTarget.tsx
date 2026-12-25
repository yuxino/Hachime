import { ArrowRight, ArrowUpRight, Check, Globe, LockKeyhole, PowerOff } from 'lucide-react';
import type { ProjectOverview, ReleaseBuild } from '../../types';
import { isProjectOffline } from '../../utils/project-list-state';
import { getProjectLivePage, getProjectPreview, isPrivatePreview, projectPageUrl } from '../../utils/project-preview';
import { isPreviewId, releaseLabel } from '../../utils/release-identity';
import { MobileDebug } from './MobileDebug';
import { PreviewActions } from './PreviewActions';

type Target = { project?: ProjectOverview; slug: string };

export function PublishDialogTarget({ project, slug, previewOnly, onPreviewChange, local }: Target & {
  previewOnly?: boolean;
  onPreviewChange?: (value: boolean) => void;
  local?: boolean;
}) {
  const offline = project && isProjectOffline(project);
  const domain = projectPageUrl(project?.liveUrl)?.host;
  const mode = previewOnly ? '本次不上线，下次仍按项目设置发布。'
    : project?.buildMode === 'stage' ? '保留为候选，不切换线上版本。'
    : !project || project.buildMode === 'immediate' ? '默认切换到新版本。'
    : '发布方式未返回，请先核对项目设置。';
  const access = !project ? '首次发布默认公开。若启用组织登录，访客仍需验证。'
    : offline ? '站点已暂停访问。'
    : project.isEnvironment ? (project.accessPolicy === 'passcode' ? '私密环境，另需口令。' : '私密环境，需授权访问。')
    : project.accessPolicy === 'passcode' ? '口令访问'
    : project.accessPolicy === 'public' ? '无需口令，仍可能要求组织登录。'
    : '访问策略未知';
  const Icon = offline ? PowerOff : previewOnly || project?.isEnvironment || project?.accessPolicy === 'passcode' ? LockKeyhole : Globe;

  return <section aria-label="发布目标" className="flex items-start gap-2.5 rounded-xl bg-raised px-3.5 py-3 text-xs leading-5">
    <Icon size={16} className="mt-0.5 shrink-0 text-ink-secondary" aria-hidden="true" />
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        {slug && <p className="min-w-0 break-all font-medium">{slug}{domain && <span className="text-ink-secondary"> · {domain}</span>}</p>}
        {onPreviewChange && (previewOnly || project?.buildMode !== 'stage') && <label className="flex cursor-pointer items-center gap-1.5 font-medium">
          <input type="checkbox" className="size-4 accent-ink" checked={!!previewOnly} onChange={e => onPreviewChange(e.target.checked)} />
          本次仅预览
        </label>}
      </div>
      <p className="text-ink-secondary">{mode}</p>
      <p className="text-ink-secondary">{previewOnly && !offline
        ? local ? '预览需要授权，已有的口令和组织登录仍然生效。' : '预览需要授权。公开存储地址仍可能被直接访问。'
        : access}</p>
    </div>
  </section>;
}

type ResultProps = Target & {
  build: ReleaseBuild;
  onOpen: (project: string, version?: number, previewId?: string) => void;
};

export function PublishDialogResult({ project, slug, build, onOpen }: ResultProps) {
  const sameSite = !build.project || build.project === slug;
  const current = sameSite && build.status === 'active' && build.isCurrent === true;
  const candidate = sameSite && build.status === 'uploaded' && build.isCurrent === false && !build.activatedAt;
  const offline = project && isProjectOffline(project);
  const live = current && !offline ? getProjectLivePage({
    currentVersion: build.version, currentStatus: build.status, liveUrl: build.liveUrl ?? null,
    isEnvironment: project?.isEnvironment,
  }, true) : null;
  const preview = !offline && sameSite ? getProjectPreview({
    currentVersion: build.version, currentVersionUrl: build.versionUrl || null, currentStatus: build.status,
  }) : null;
  const description = current ? '已切换到新版本'
    : candidate ? '候选版本尚未上线。预览后到版本详情上线。'
    : '请在项目的版本记录中核对当前状态。';

  return <div className="space-y-4 p-5 sm:p-6">
    <div role="status" className="flex items-start gap-3">
      {(current || candidate) && <Check size={24} className="shrink-0 text-success-text" aria-hidden="true" />}
      <div className="min-w-0">
        <p className="break-all text-base font-semibold">{slug}{sameSite && ' · ' + releaseLabel(build)}</p>
        <p className="mt-1 text-sm leading-6 text-ink-secondary">{description}</p>
      </div>
    </div>
    {offline ? <p className="text-sm text-ink-secondary">站点已下线，恢复访问后可预览。</p>
      : live && !isPrivatePreview(live.href) ? project?.isEnvironment
        ? <PreviewActions project={slug} version={null} href={live.href} className="mofu-btn-primary min-h-11 w-full">
          打开环境站点 <ArrowUpRight size={16} aria-hidden="true" />
        </PreviewActions>
        : <a href={live.href} target="_blank" rel="noopener noreferrer" className="mofu-btn-primary min-h-11 w-full px-3">
          <span className="shrink-0">打开站点</span><span className="truncate font-mono">{live.domain}</span>
          <ArrowUpRight className="shrink-0" size={16} aria-hidden="true" />
        </a>
      : preview && (isPrivatePreview(preview.href) || (!candidate && !project?.isEnvironment)) ?
        <div className="flex flex-wrap items-center gap-2">
          <PreviewActions project={slug} version={preview.version} href={preview.href} versionLabel={releaseLabel(build)}
            manage={candidate} className="mofu-btn-primary min-h-11 flex-auto px-3">
            预览此版本 <ArrowUpRight size={16} aria-hidden="true" />
          </PreviewActions>
          <MobileDebug project={slug} build={build} className="mofu-btn-ghost min-h-11 flex-auto px-3" />
        </div>
      : sameSite && <p className="text-sm text-ink-secondary">未返回可用地址，请到项目设置核对域名。</p>}
    <button type="button" className="mofu-btn-ghost min-h-11 w-full"
      onClick={() => sameSite ? onOpen(slug, build.version, isPreviewId(build.previewId) ? build.previewId : undefined) : onOpen(slug)}>
      {sameSite ? '查看版本' : '打开项目'} <ArrowRight size={16} aria-hidden="true" />
    </button>
  </div>;
}
