// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CiTask, ProjectOverview, ReleaseBuild, RuntimeConfig } from '../../types';
import { clearAdminToken, saveAdminToken } from '../../utils/admin-session';
import type { ReleaseArtifactManifest } from '../../utils/release-artifact-manifest';
import {
  ProjectReleaseHeaderSummary,
  ProjectWorkspace,
  type ProjectWorkspaceProps,
} from './ProjectWorkspace';

function build(
  version: number,
  status: ReleaseBuild['status'],
  overrides: Partial<ReleaseBuild> = {},
): ReleaseBuild {
  return {
    id: version,
    project: 'mofu',
    version,
    status,
    versionUrl: `https://mofu-v${version}.example.com`,
    publicUrl: `https://img.example.com/fe-build/mofu/${version}/`,
    createdAt: new Date(Date.UTC(2026, 7, version, 10)).toISOString(),
    activatedAt: status === 'active' ? '2026-08-23T10:00:00.000Z' : null,
    isCurrent: status === 'active',
    buildInfo: { branch: 'main', commit: `abcdef${version}`, artifactDir: 'dist', fileCount: 4 },
    ...overrides,
  };
}

const currentOverview: ProjectOverview = {
  project: 'mofu',
  displayName: 'Hachime',
  description: '发布控制台',
  routingMode: 'history',
  indexFile: 'index.html',
  accessPolicy: 'public',
  liveDomain: 'hachime.example.com',
  liveUrl: 'https://hachime.example.com',
  iconUrl: null,
  currentVersion: 7,
  currentVersionDomain: 'mofu-v7.example.com',
  currentVersionUrl: 'https://mofu-v7.example.com',
  currentStatus: 'active',
  lastBuildVersion: 7,
  lastBuildStatus: 'active',
  lastBuildAt: '2026-08-23T10:00:00.000Z',
};

const currentRuntime: RuntimeConfig = {
  project: 'mofu',
  version: 7,
  status: 'active',
  indexUrl: 'https://hachime.example.com/index.html',
  liveUrl: 'https://hachime.example.com',
  activatedAt: '2026-08-23T10:00:00.000Z',
};

const activeReleaseTask: CiTask = {
  id: 71,
  kind: 'release',
  project: 'mofu',
  releaseId: null,
  version: null,
  displayName: 'Hachime',
  repository: 'acme-labs/mofu',
  workflowRunId: '772',
  workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/772',
  status: 'in_progress',
  conclusion: null,
  createdAt: '2026-08-26T09:00:00.000Z',
  runStartedAt: '2026-08-26T09:00:02.000Z',
  completedAt: null,
  jobs: [{
    id: '501',
    name: 'Build and release',
    status: 'in_progress',
    conclusion: null,
    htmlUrl: 'https://github.com/acme-labs/mofu/actions/runs/772/job/501',
    steps: [
      { number: 1, name: '构建产物', status: 'completed', conclusion: 'success' },
      { number: 2, name: '上传产物', status: 'in_progress', conclusion: null },
    ],
  }],
};

function props(overrides: Partial<ProjectWorkspaceProps> = {}): ProjectWorkspaceProps {
  return {
    project: 'mofu',
    overview: currentOverview,
    runtime: currentRuntime,
    builds: [
      build(1, 'uploaded', { isCurrent: false }),
      build(2, 'uploaded', { isCurrent: false }),
      build(3, 'uploaded', { isCurrent: false }),
      build(4, 'uploaded', { isCurrent: false }),
      build(5, 'uploaded', { isCurrent: false }),
      build(6, 'uploaded', { isCurrent: false }),
      build(7, 'active'),
    ],
    onDispatchBuild: vi.fn(),
    onRefresh: vi.fn(),
    onSelectVersion: vi.fn(),
    onActivateVersion: vi.fn(),
    releaseTasks: [],
    onOpenRunCiActivity: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  clearAdminToken('admin-fixture');
});

describe('ProjectWorkspace', () => {
  it('offers mobile debugging on private builds that have never been live', () => {
    saveAdminToken('admin-fixture');
    const previewId = 'a1'.repeat(12);
    const staged = build(8, 'uploaded', { previewId, versionUrl: 'https://pv-' + previewId + '.example.com' });
    const workspace = (item: ReleaseBuild) => <ProjectWorkspace {...props({ selectedVersion: 8, builds: [item, build(7, 'active')] })} />;
    const view = render(workspace(staged));
    expect(screen.getByRole('button', { name: '手机调试' })).toBeTruthy();
    view.rerender(workspace({ ...staged, activatedAt: staged.createdAt }));
    expect(screen.queryByRole('button', { name: '手机调试' })).toBeNull();
    view.rerender(workspace({ ...staged, versionUrl: 'https://mofu-v8.example.com' }));
    expect(screen.queryByRole('button', { name: '手机调试' })).toBeNull();
  });

  it('shows the selected GitLab pipeline and artifacts without offering GitHub actions', () => {
    const projectUrl = 'https://git.example:8443/gitlab/team/web/mofu';
    const pipelineUrl = `${projectUrl}/-/pipelines/115`;
    const buildInfo = {
      deploySource: 'gitlab', gitBranch: 'release/2026', gitCommit: 'fbee3320f1b7',
      gitlab: {
        serverUrl: 'https://git.example:8443/gitlab', repository: 'team/web/mofu',
        projectUrl, pipelineId: '115', pipelineUrl,
      },
    };
    render(<ProjectWorkspace {...props({
      overview: { ...currentOverview, deploySource: 'gitlab' },
      builds: [build(7, 'active', { deploySource: 'gitlab', buildInfo })],
      releaseTasks: [{ ...activeReleaseTask, version: 7 }],
    })} />);
    const detail = within(screen.getByTestId('project-build-detail'));
    expect(detail.getByText('GitLab CI')).toBeTruthy();
    expect(detail.getByText('release/2026')).toBeTruthy();
    expect(detail.getByText('fbee332')).toBeTruthy();
    const pipeline = detail.getByRole('link', { name: /流水线 #115/ });
    expect(pipeline.getAttribute('href')).toBe(pipelineUrl);
    expect(pipeline.getAttribute('rel')).toContain('noreferrer');
    expect(detail.queryByText('构建过程')).toBeNull();
    expect(screen.queryByText(/Run #772/)).toBeNull();
    expect(screen.queryByRole('button', { name: '构建新版本' })).toBeNull();
  });

  it('distinguishes an ordinary project with a similar suffix from a registered environment', () => {
    const project = 'demo-stg';
    const scope = { project, environmentIdentity: <span>declared parent</span> };
    const view = render(<ProjectWorkspace {...props({ ...scope, overview: { ...currentOverview, project } })} />);
    expect(screen.queryByText('declared parent')).toBeNull();
    view.rerender(<ProjectWorkspace {...props({ ...scope, overview: { ...currentOverview, project, isEnvironment: true } })} />);
    expect(screen.getByText('declared parent')).toBeTruthy();
  });

  it('distinguishes unavailable release data from a confirmed first deployment', () => {
    const empty = { overview: null, runtime: null, builds: [] };
    const view = render(<ProjectReleaseHeaderSummary {...empty} releaseStatus="error" />);
    const summary = () => within(screen.getByRole('region', { name: '项目发布摘要' }));
    expect(summary().queryByText('未上线')).toBeNull();
    expect(summary().getByText('项目工作台加载失败')).toBeTruthy();
    view.rerender(<ProjectReleaseHeaderSummary {...empty} releaseStatus="ready" />);
    expect(summary().getByText('未上线')).toBeTruthy();
    expect(summary().getByText('还没有线上版本')).toBeTruthy();
  });

  it('moves production and project context into the compact page header summary', () => {
    const onOpenSettings = vi.fn();
    render(
      <ProjectReleaseHeaderSummary
        overview={currentOverview}
        runtime={currentRuntime}
        builds={[build(7, 'active')]}
        liveUrl="https://hachime.example.com"
        context={{
          accessPolicy: 'public',
          routingMode: 'history',
          enabledDomainCount: 1,
          domainCount: 2,
          enabledScriptCount: 3,
          scriptCount: 4,
        }}
        onOpenSettings={onOpenSettings}
      />,
    );

    const summary = screen.getByRole('region', { name: '项目发布摘要' });
    expect(within(summary).getByText('v7')).toBeTruthy();
    expect(within(summary).getByText('线上运行正常')).toBeTruthy();
    expect(within(summary).getByText('history 路由 · 无需口令 · 1/2 域名 · 3/4 脚本')).toBeTruthy();
    // The public live entry shares only the console origin and retains opener protection.
    const live = within(summary).getByRole('link', { name: 'hachime.example.com' });
    expect(live.getAttribute('rel')).toBe('noopener');
    expect(live.getAttribute('referrerpolicy')).toBe('strict-origin');
    expect(live.getAttribute('target')).toBe('_blank');
    fireEvent.click(within(summary).getByRole('button', { name: '打开项目配置' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it('starts directly with build tasks and keeps the next action in the task header', () => {
    const onDispatchBuild = vi.fn();
    render(<ProjectWorkspace {...props({ onDispatchBuild })} />);

    expect(screen.queryByRole('region', { name: '项目发布摘要' })).toBeNull();
    const taskRail = screen.getByTestId('project-build-task-list');
    const action = screen.getByRole('button', { name: '构建新版本' });
    expect(taskRail.contains(action)).toBe(true);
    fireEvent.click(action);
    expect(onDispatchBuild).toHaveBeenCalledOnce();
  });

  it('keeps all supplied build tasks and routes selection through the controlled callback', () => {
    const onSelectVersion = vi.fn();
    const builds = Array.from({ length: 12 }, (_, index) => build(index + 1, index === 6 ? 'active' : 'uploaded', {
      isCurrent: index === 6,
    }));
    render(<ProjectWorkspace {...props({ builds, onSelectVersion })} />);

    const taskList = screen.getByRole('list', { name: '构建任务' });
    expect(within(taskList).getAllByRole('listitem')).toHaveLength(12);
    expect(within(taskList).getByText('v2')).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看全部历史' })).toBeTruthy();

    fireEvent.click(within(taskList).getByText('v5'));
    expect(onSelectVersion).toHaveBeenCalledWith(5);
  });

  it('keeps previews usable but stops publishing when current sources disagree', () => {
    const onActivateVersion = vi.fn(), onPublish = vi.fn();
    render(<ProjectWorkspace {...props({
      selectedVersion: 3, runtime: { ...currentRuntime, version: 6 }, onActivateVersion, onPublish,
    })} />);
    const detail = within(screen.getByRole('region', { name: 'v3 构建详情' }));
    expect(detail.getByRole('link', { name: '预览此版本' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '刷新生产状态' })).toBeTruthy();
    expect(detail.getByRole('button', { name: '切换到 v3' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: '发布新版本' })).toHaveProperty('disabled', true);
  });

  it('distinguishes a live canary from staged builds without changing actual activation history', () => {
    const candidate = { ...build(8, 'uploaded', { previewId: 'd'.repeat(24), versionLabel: 'Dawn' }), legacyPreview: false };
    const staged = { ...build(6, 'uploaded', { previewId: 'e'.repeat(24) }), legacyPreview: false };
    const previous = build(5, 'uploaded', { activatedAt: '2026-08-23T10:00:00.000Z' });
    const view = (enabled: boolean, offline = false) => {
      const release = props({
        builds: [candidate, build(7, 'active'), staged, previous], selectedVersion: 8,
        overview: { ...currentOverview, rolloutEnabled: true, rolloutCandidateVersion: 8, accessPolicy: offline ? 'offline' : 'public' },
        rolloutPolicy: {
          project: 'mofu', revision: 1, buildMode: 'stage', enabled, candidateBuildId: 8, candidateBuild: candidate,
          rules: { schemaVersion: 1, groups: [{ id: 'sample', name: '10%', enabled: true, action: 'candidate', match: 'all',
            conditions: [{ source: 'percentage', percent: 10 }] }] },
        },
      });
      return <><ProjectReleaseHeaderSummary {...release} /><ProjectWorkspace {...release} /></>;
    };
    const { rerender } = render(view(true));
    const timeline = () => within(screen.getByRole('list', { name: '构建任务' }));
    const detail = () => within(screen.getByRole('region', { name: 'Dawn 构建详情' }));
    expect(screen.getByText('版本 Dawn · 尚未全量')).toBeTruthy();
    expect(timeline().getByText('尚未全量')).toBeTruthy();
    expect(timeline().getByText('待上线')).toBeTruthy();
    expect(timeline().getByText('曾上线')).toBeTruthy();
    expect(detail().getByText('尚未全量')).toBeTruthy();
    rerender(view(false));
    expect(screen.getByText('版本 Dawn · 待上线')).toBeTruthy();
    expect(detail().getByText('待上线')).toBeTruthy();
    rerender(view(true, true));
    expect(screen.queryByText(/尚未全量/)).toBeNull();
    expect(detail().getByText('待上线')).toBeTruthy();
  });

  it('offers full release for an older staged build, keeping preview and canary actions distinct', () => {
    const earlier = { ...build(3, 'uploaded', { previewId: 'b'.repeat(24), versionLabel: 'spring' }), legacyPreview: false };
    const onOpenRollout = vi.fn();
    const onActivateVersion = vi.fn();
    render(<ProjectWorkspace {...props({ selectedVersion: 3, builds: [build(7, 'active'), earlier], onOpenRollout, onActivateVersion })} />);
    const detail = within(screen.getByRole('region', { name: 'spring 构建详情' }));
    expect(detail.getByText('待上线')).toBeTruthy();
    expect(detail.queryByRole('button', { name: /回滚/ })).toBeNull();
    expect(detail.getByRole('link', { name: '预览此版本' })).toBeTruthy();
    fireEvent.click(detail.getByRole('button', { name: '设为灰度候选' }));
    expect(onOpenRollout).toHaveBeenCalledWith(earlier.id);
    expect(onActivateVersion).not.toHaveBeenCalled();
    fireEvent.click(detail.getByRole('button', { name: '全量发布 spring' }));
    expect(onActivateVersion).toHaveBeenCalledWith(earlier);
  });

  it.each([null, undefined, 'invalid', '123'])('does not infer rollback from version order alone (%s)', activatedAt => {
    const earlier = { ...build(3, 'uploaded'), activatedAt } as ReleaseBuild;
    render(<ProjectWorkspace {...props({ selectedVersion: 3, builds: [build(7, 'active'), earlier] })} />);
    const detail = within(screen.getByRole('region', { name: 'v3 构建详情' }));
    expect(detail.getByText('已上传')).toBeTruthy();
    expect(detail.getByRole('button', { name: '切换到 v3' })).toBeTruthy();
    expect(detail.queryByRole('button', { name: /回滚/ })).toBeNull();
  });

  it('keeps rollback and preview actions in the selected build header', () => {
    const earlier = build(3, 'uploaded', { activatedAt: '2026-08-04T00:00:00.000Z' });
    render(<ProjectWorkspace {...props({ selectedVersion: 3, builds: [build(7, 'active'), earlier] })} />);

    const detail = screen.getByRole('region', { name: 'v3 构建详情' });
    expect(within(detail).getByText('曾上线')).toBeTruthy();
    expect(within(detail).getByRole('button', { name: '回滚到 v3' })).toBeTruthy();
    expect(within(detail).getByRole('link', { name: '预览此版本' }).getAttribute('href')).toBe(
      'https://mofu-v3.example.com',
    );
    expect(within(detail).getByRole('link', { name: '预览此版本' }).getAttribute('rel')).toBe('noreferrer');
    expect(within(detail).getByRole('link', { name: '预览此版本' }).getAttribute('referrerpolicy')).toBeNull();
    expect(within(detail).queryByText('From')).toBeNull();
    expect(within(detail).queryByText('To')).toBeNull();
  });

  it('keeps a protected preview private and lets an offline project revoke existing access', () => {
    const builds = [build(7, 'active', { versionUrl: 'https://pv-1234567890abcdef12345678.example.org/' })];
    const view = render(<ProjectWorkspace {...props({ builds })} />);
    expect(screen.queryByRole('link', { name: '预览此版本' })).toBeNull();
    expect(screen.getByRole('button', { name: '预览此版本' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '管理 v7 预览' })).toBeTruthy();
    view.rerender(<ProjectWorkspace {...props({ builds, overview: { ...currentOverview, accessPolicy: 'offline' } })} />);
    expect(screen.queryByRole('button', { name: '预览此版本' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '管理 v7 预览' }));
    expect(screen.queryByRole('button', { name: /生成分享链接/ })).toBeNull();
    expect(screen.getByRole('button', { name: '撤销全部访问' })).toBeTruthy();
  });

  it('shows full build details for the version already in production', () => {
    render(<ProjectWorkspace {...props({ selectedVersion: 7 })} />);

    const detail = screen.getByRole('region', { name: 'v7 构建详情' });
    expect(within(detail).getByText('当前线上版本')).toBeTruthy();
    expect(within(detail).getByRole('button', { name: /当前线上版本/ }).hasAttribute('disabled')).toBe(true);
    expect(within(detail).getByRole('button', { name: '构建过程' })).toBeTruthy();
    expect(within(detail).getByRole('button', { name: /构建产物/ })).toBeTruthy();
  });

  it('associates the selected version with its exact CI Run', () => {
    const versionTask: CiTask = {
      ...activeReleaseTask,
      id: 73,
      releaseId: 3,
      version: 3,
      workflowRunId: '703',
      workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/703',
      status: 'completed',
      conclusion: 'success',
      completedAt: '2026-08-26T09:04:00.000Z',
    };
    render(
      <ProjectWorkspace
        {...props({
          selectedVersion: 3,
          releaseTasks: [versionTask],
          activityPanel: <section aria-label="v3 CI">精确版本 CI 过程</section>,
        })}
      />,
    );

    const detail = screen.getByRole('region', { name: 'v3 构建详情' });
    expect(within(detail).getByText(/Run #703/)).toBeTruthy();
    expect(screen.getByRole('region', { name: 'v3 CI' })).toBeTruthy();
  });

  it('uses no green or teal utility classes for success states', () => {
    const html = renderToString(<ProjectWorkspace {...props()} />);

    expect(html).not.toMatch(/green|teal|emerald/);
  });

  it('keeps rollout controls and the large project context out of the build workspace', () => {
    render(<ProjectWorkspace {...props()} />);

    expect(screen.queryByText('灰度发布')).toBeNull();
    expect(screen.queryByRole('heading', { name: '项目上下文' })).toBeNull();
    expect(screen.getByTestId('project-build-task-list')).toBeTruthy();
    expect(screen.getByTestId('project-build-detail')).toBeTruthy();
  });

  it('shows CI execution as the primary selected-build content', () => {
    render(
      <ProjectWorkspace
        {...props({
          activityPanel: <section aria-label="Hachime CI 执行记录">完整 Run、Job 和 Step</section>,
        })}
      />,
    );

    const detail = screen.getByTestId('project-build-detail');
    expect(within(detail).getByRole('region', { name: 'Hachime CI 执行记录' })).toBeTruthy();
  });

  it('switches from CI process to the selected version resource manifest', () => {
    const artifactManifest: ReleaseArtifactManifest = {
      project: 'mofu',
      version: 7,
      uploadedAt: '2026-08-23T09:59:00.000Z',
      outputDirectory: 'dist',
      files: [
        { path: 'index.html', url: 'https://img.example.com/fe-build/mofu/7/index.html', kind: 'html' },
        { path: 'assets/index.js', url: 'https://img.example.com/fe-build/mofu/7/assets/index.js', kind: 'javascript' },
        { path: 'assets/index.css', url: 'https://img.example.com/fe-build/mofu/7/assets/index.css', kind: 'stylesheet' },
        { path: 'favicon.svg', url: 'https://img.example.com/fe-build/mofu/7/favicon.svg', kind: 'image' },
      ],
    };
    render(<ProjectWorkspace {...props({ selectedVersion: 7, artifactManifest })} />);

    fireEvent.click(screen.getByRole('button', { name: /构建产物/ }));

    const artifact = screen.getByRole('region', { name: 'v7 构建产物' });
    expect(within(artifact).getByText('index.html')).toBeTruthy();
    expect(within(artifact).getByText('assets/index.js')).toBeTruthy();
    expect(within(artifact).getByText('assets/index.css')).toBeTruthy();
    expect(within(artifact).getByText('favicon.svg')).toBeTruthy();
    expect(within(artifact).getByText('4 项资源')).toBeTruthy();
  });

  it('clears the resource filter when switching builds', () => {
    const firstManifest: ReleaseArtifactManifest = {
      project: 'mofu',
      version: 7,
      uploadedAt: '2026-08-23T09:59:00.000Z',
      outputDirectory: 'dist',
      files: [
        { path: 'index.html', url: 'https://img.example.com/fe-build/mofu/7/index.html', kind: 'html' },
        { path: 'assets/old.js', url: 'https://img.example.com/fe-build/mofu/7/assets/old.js', kind: 'javascript' },
      ],
    };
    const nextManifest: ReleaseArtifactManifest = {
      project: 'mofu',
      version: 6,
      uploadedAt: '2026-08-22T09:59:00.000Z',
      outputDirectory: 'dist',
      files: [
        { path: 'assets/new.css', url: 'https://img.example.com/fe-build/mofu/6/assets/new.css', kind: 'stylesheet' },
      ],
    };
    const view = render(
      <ProjectWorkspace {...props({ selectedVersion: 7, artifactManifest: firstManifest })} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /构建产物/ }));
    const filter = screen.getByRole('searchbox', { name: '筛选版本资源' });
    fireEvent.change(filter, { target: { value: 'old.js' } });
    expect(screen.queryByText('index.html')).toBeNull();

    view.rerender(
      <ProjectWorkspace {...props({ selectedVersion: 6, artifactManifest: nextManifest })} />,
    );

    expect((screen.getByRole('searchbox', { name: '筛选版本资源' }) as HTMLInputElement).value).toBe('');
    expect(screen.getByText('assets/new.css')).toBeTruthy();
  });

  it('shows the active release Job and Step inline and opens the complete CI activity', () => {
    const onOpenRunCiActivity = vi.fn();
    render(
      <ProjectWorkspace
        {...props({
          activeReleaseTask,
          activityTask: activeReleaseTask,
          releaseTasks: [activeReleaseTask],
          onOpenRunCiActivity,
        })}
      />,
    );

    const progress = screen.getByRole('region', { name: 'Hachime 当前构建进度' });
    expect(screen.getByRole('region', { name: '版本分配中 构建详情' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'v7 构建详情' })).toBeNull();
    expect(within(progress).getByText('正在执行 · 上传产物')).toBeTruthy();
    expect(within(progress).getByText('Build and release')).toBeTruthy();
    expect(within(progress).getByText('上传产物')).toBeTruthy();
    expect(within(progress).getByText('Run #772')).toBeTruthy();

    const taskList = screen.getByRole('list', { name: '构建任务' });
    const pendingTask = within(taskList).getByRole('button', { name: /版本分配中.*Run #772/ });
    fireEvent.click(pendingTask);
    expect(onOpenRunCiActivity).toHaveBeenCalledWith(activeReleaseTask, pendingTask);

    onOpenRunCiActivity.mockClear();
    const openButton = within(progress).getByRole('button', { name: '打开 Hachime 完整 CI 活动' });
    fireEvent.click(openButton);
    expect(onOpenRunCiActivity).toHaveBeenCalledWith(activeReleaseTask, openButton);
  });
});


it('updates release summaries when the policy loads or becomes unavailable', () => {
  const view = render(<ProjectReleaseHeaderSummary {...props({ buildMode: null })} />);
  expect(screen.getByText(/可以开始下一次构建。发布策略尚未确认/)).toBeTruthy();
  view.rerender(<ProjectReleaseHeaderSummary {...props({ buildMode: 'stage' })} />);
  expect(screen.getByText(/可以开始下一次构建。构建成功后生成候选版本/)).toBeTruthy();
  view.rerender(<ProjectReleaseHeaderSummary {...props({ buildMode: 'immediate' })} />);
  expect(screen.getByText(/可以开始下一次构建。构建成功后会自动上线/)).toBeTruthy();
  view.rerender(<ProjectReleaseHeaderSummary {...props({ buildMode: null })} />);
  expect(screen.queryByText(/可以开始下一次构建。构建成功后会自动上线/)).toBeNull();
});

it('does not claim an offline release is healthy or offer links to its disabled gateway', () => {
  const overview = { ...currentOverview, accessPolicy: 'offline' as const };
  const release = props({ overview, selectedVersion: 7, builds: [build(7, 'active', { versionUrl: 'https://demo-v7.example.com' })] });
  render(<>
    <ProjectReleaseHeaderSummary overview={overview} runtime={currentRuntime} builds={release.builds} />
    <ProjectWorkspace {...release} />
  </>);
  const summary = screen.getByRole('region', { name: '项目发布摘要' });
  expect(within(summary).queryByRole('link')).toBeNull();
  expect(within(summary).queryByText('线上运行正常')).toBeNull();
  expect(within(summary).getByText('已下线')).toBeTruthy();
  expect(screen.queryByRole('link', { name: '预览此版本' })).toBeNull();
  expect(screen.getByText('当前保留版本')).toBeTruthy();
});

it('hides the header live URL before a first activation and rejects non-site links', () => {
  const { rerender } = render(<ProjectReleaseHeaderSummary overview={{ ...currentOverview, currentVersion: null, currentStatus: null }}
    runtime={null} builds={[build(1, 'uploaded')]} />);
  expect(screen.queryByRole('link')).toBeNull();
  rerender(<ProjectReleaseHeaderSummary overview={currentOverview} runtime={currentRuntime} builds={[build(7, 'active')]} liveUrl="javascript:void(0)" />);
  expect(screen.queryByRole('link')).toBeNull();
});

it('offers only explicit cleanup recovery when deletion stops midway, even with a cached live build', () => {
  const retry = vi.fn();
  render(<ProjectWorkspace {...props({
    overview: { ...currentOverview, lastBuildStatus: 'deleting' },
    onPublish: vi.fn(), onResumeCleanup: retry,
  })} />);
  expect(screen.getByRole('status').textContent).toContain('待清理');
  expect(screen.queryByRole('button', { name: /发布新版本|灰度|回滚|切换到/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '继续清理' }));
  expect(retry).toHaveBeenCalledTimes(1);
});
