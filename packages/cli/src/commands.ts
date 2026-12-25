import { describeBuild, isPreviewId, previewHint, publicOrigin, releaseTime, type VersionInfo } from './version-label.js';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import process from 'node:process';
import { getCliConfigPath, maskToken, normalizeApiBaseUrl, readCliConfig, writeCliConfig } from './config.js';
import type { AccessPolicyFlag, DeploySource, ParsedArgs } from './types.js';

export class AdminRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type AdminRequestHelper = <T>(
  apiBaseUrl: string,
  adminToken: string,
  endpoint: string,
  init?: RequestInit,
) => Promise<T>;

export type AdminContext = {
  apiBaseUrl: string;
  adminToken: string;
  request: AdminRequestHelper;
};

export function printCliHelp() {
  console.log(`hachime — 轻量前端静态发布与管理 CLI

用法:
  hachime deploy [dir] [选项]        部署当前目录或构建目录（无需 OSS 密钥）
  hachime login [选项]               配置服务端地址与 Token（保存到 ~/.hachime/config.json）
  hachime ls                         查看所有已托管项目与线上状态
  hachime versions [project]         查看项目的历史构建版本
  hachime rollback [project] [ver]   回到上次上线的版本，或切换到指定版本
  hachime pass [project] <on|off|offline>  切换口令门禁 / 公开 / 下线状态
  hachime rm [project] [--force]     删除项目并清理关联版本文件
  hachime init [--project NAME] [--dir dist]  为可信 main 分支生成 GitHub Actions 发布工作流

兼容 CI 命令:
  hachime reserve / release / fail-pending
  GitLab CI 和 GitHub Actions 可直接运行 hachime deploy dist --project demo-site

常用选项:
  --project <name>                显式指定项目名
  --dir <path>                    指定产物目录（--build 默认 dist，纯静态目录可用 .）
  --build                         先预留版本再注入 BUILD_PUBLIC_BASE_URL 执行 npm run build
  --preview                       仅本次上传为候选，不改线上版本或项目设置。仅限 deploy，不能与 --pass 同用
  --pass <on|off|offline>         on 和 offline 在发布确认前影响整个项目，off 仅在本次上线后核对版本再公开
  --no-index-check                跳过本地 index.html 检查，服务端仍核对项目入口
  --force                         跳过确认或强制覆盖
  --api <url>                     指定 Hachime 服务端地址
  --release-token <token>         指定发布令牌（HACHIME_RELEASE_TOKEN，兼容 MOFU_RELEASE_TOKEN）
  --admin-token <token>           指定管理令牌（HACHIME_ADMIN_TOKEN，兼容 MOFU_ADMIN_TOKEN）

常见操作:
  hachime login --api http://localhost:2003
  hachime deploy dist --project demo-site
  hachime deploy dist --project demo-site --preview
  hachime versions demo-site
  hachime rollback demo-site       只回滚到曾经上线的版本
  hachime rollback demo-site pv-38c0187a4d    按历史中的唯一标识切换，可上线候选
  指定版本支持完整标识或唯一前缀。旧版仍可使用 v 加版本号。
  pv- 预览地址需要控制台授权，CLI 不会自动生成分享链接。
`);
}

export async function runLoginCommand(
  args: ParsedArgs,
  defaultApiBaseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const existing = await readCliConfig(env);
  let apiBaseUrl = args.api?.trim() || existing.apiBaseUrl || defaultApiBaseUrl;
  let releaseToken = args.releaseToken?.trim() || '';
  let adminToken = args.adminToken?.trim() || '';
  const interactive = !releaseToken && !adminToken && process.stdin.isTTY && process.stdout.isTTY;

  if (interactive && !args.api) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      apiBaseUrl = (await rl.question('Hachime API 地址 [' + apiBaseUrl + ']: ')).trim() || apiBaseUrl;
    } finally {
      rl.close();
    }
  }
  if (!apiBaseUrl) throw new Error('请提供 Hachime API 地址，或在交互终端执行 hachime login');
  apiBaseUrl = normalizeApiBaseUrl(apiBaseUrl);
  if (existing.apiBaseUrl && normalizeApiBaseUrl(existing.apiBaseUrl) === apiBaseUrl) {
    releaseToken ||= existing.releaseToken || '';
    adminToken ||= existing.adminToken || '';
  }

  if (interactive) {
    // Let readline edit the input, but never echo credentials to the terminal.
    const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
    const rl = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 });
    const secret = async (label: string, fallback: string) => {
      process.stdout.write(label + ' [' + maskToken(fallback) + ']（输入不回显）: ');
      const answer = (await rl.question('')).trim();
      process.stdout.write('\n');
      return answer || fallback;
    };
    try {
      releaseToken = await secret('发布密钥', releaseToken);
      adminToken = await secret('管理员密钥（可选）', adminToken);
    } finally {
      rl.close();
    }
  }

  if (!releaseToken && !adminToken) {
    throw new Error('请至少提供 --release-token 或 --admin-token（或在交互终端中执行 hachime login）');
  }

  const savedPath = await writeCliConfig(
    {
      apiBaseUrl,
      releaseToken: releaseToken || undefined,
      adminToken: adminToken || undefined,
    },
    env,
  );
  console.log(`已保存配置到 ${savedPath}`);
  console.log(`- API: ${apiBaseUrl.replace(/\/+$/, '')}`);
  console.log(`- Release Token: ${maskToken(releaseToken)}`);
  console.log(`- Admin Token:   ${maskToken(adminToken)}`);
}

type ProjectOverviewItem = {
  project: string;
  displayName?: string | null;
  currentVersion: number | null;
  currentVersionLabel?: string | null;
  currentPreviewId?: string | null;
  isEnvironment?: boolean;
  accessPolicy: string;
  deploySource?: DeploySource | 'console';
  liveUrl?: string | null;
  liveDomain?: string | null;
  lastBuildAt?: string | null;
  lastBuildStatus?: string | null;
};

export async function runListProjectsCommand(ctx: AdminContext) {
  const projects = await ctx.request<ProjectOverviewItem[]>(
    ctx.apiBaseUrl,
    ctx.adminToken,
    '/releases/projects/overview',
    { method: 'GET' },
  );

  if (!projects || projects.length === 0) {
    console.log('暂无已托管项目');
    return;
  }

  console.log(`共 ${projects.length} 个项目:\n`);
  for (const item of projects) {
    if (item.lastBuildStatus === 'deleting') {
      console.log(item.project + '  站点已停止服务，存储待清理，请重试删除。');
      continue;
    }
    const ver = item.currentVersion == null ? '未上线' : describeBuild({
      version: item.currentVersion, previewId: item.currentPreviewId, versionLabel: item.currentVersionLabel,
    });
    const src = item.deploySource ?? 'github';
    const url = publicOrigin(item.liveUrl || (item.liveDomain ? `https://${item.liveDomain}` : null)) || '-';
    const policy = item.accessPolicy || 'public';
    const access = item.isEnvironment ? '私有环境' + (policy === 'public' ? '' : ' · ' + policy) : policy;
    console.log(
      `${item.project.padEnd(20)} ${ver.padEnd(8)} ${src.padEnd(8)} ${access.padEnd(10)} ${url}`,
    );
  }
}

type BuildHistoryItem = {
  previewId?: string | null;
  project?: string;
  versionLabel?: string | null;
  id: number;
  version: number;
  status: string;
  isCurrent: boolean;
  createdAt?: string;
  activatedAt?: string | null;
  versionUrl?: string | null;
  deploySource?: DeploySource | 'console';
  buildInfo?: VersionInfo & { deploySource?: DeploySource | 'console' | null } | null;
};

export async function runListVersionsCommand(ctx: AdminContext, project: string) {
  const builds = await ctx.request<BuildHistoryItem[]>(
    ctx.apiBaseUrl,
    ctx.adminToken,
    `/releases/projects/${encodeURIComponent(project)}/builds?limit=20`,
    { method: 'GET' },
  );

  if (!builds || builds.length === 0) {
    console.log(`项目 ${project} 暂无构建记录`);
    return;
  }

  console.log(`项目 ${project} 最近 ${builds.length} 个版本（* 为当前线上版本，时间为 UTC）:\n`);
  for (const b of builds) {
    const marker = b.isCurrent ? '*' : ' ';
    const deploySource = b.deploySource ?? b.buildInfo?.deploySource;
    const src = deploySource ?? 'github';
    const lifecycle = b.status === 'uploaded'
      ? b.activatedAt ? '  曾上线' : b.activatedAt === null ? '  未上线' : ''
      : '';
    const url = publicOrigin(b.versionUrl, b.previewId);
    const preview = url && (b.status === 'active' || b.status === 'uploaded') ? '  ' + url : '';
    const ts = releaseTime(b.createdAt) || '-';
    console.log(
      `${marker} ${describeBuild(b, undefined, false).padEnd(14)} ${b.status.padEnd(10)} ${src.padEnd(8)} ${ts}${lifecycle}${preview}`,
    );
  }
  if (builds.some(item => item.status === 'deleting')) {
    console.log('站点已停止服务，存储待清理，请重试删除。');
  } else if (builds.some(item => isPreviewId(item.previewId))) console.log(previewHint);
}

type HistoryPage = { items: BuildHistoryItem[]; hasMore: boolean; nextCursor: string | null };

async function resolvePreviewBuild(ctx: AdminContext, root: string, project: string, prefix: string) {
  let target: BuildHistoryItem | undefined;
  let before: number | undefined;
  const invalid = '无法确认完整版本历史，已停止切换。请核对项目和服务端版本。';
  // A prefix can be unique on the first page but also match an older build.
  for (;;) {
    const query = '/builds?pagination=cursor&limit=100' + (before == null ? '' : '&beforeVersion=' + before);
    const page: HistoryPage = await ctx.request(ctx.apiBaseUrl, ctx.adminToken, root + query, { method: 'GET' });
    if (!Array.isArray(page?.items) || typeof page.hasMore !== 'boolean') throw new Error(invalid);
    for (const item of page.items) {
      if (!item || item.project !== project || !Number.isSafeInteger(item.version) || item.version < 1 ||
          (before != null && item.version >= before)) throw new Error(invalid);
      if (item.previewId == null) continue;
      if (!isPreviewId(item.previewId)) throw new Error(invalid);
      if (!item.previewId.startsWith(prefix)) continue;
      if (target) throw new Error('多个版本匹配该前缀，已停止切换。请使用预览域名中完整的 pv- 标识。');
      target = item;
    }
    if (!page.hasMore) break;
    const cursor = page.items.at(-1)?.version;
    if (!cursor || page.nextCursor !== String(cursor)) throw new Error(invalid);
    before = cursor;
  }
  if (!target) throw new Error('找不到对应的预览标识。请运行 hachime versions ' + project + ' 核对项目和标识。');
  return target;
}

export async function runRollbackCommand(
  ctx: AdminContext,
  project: string,
  targetVersionRaw?: string,
) {
  const root = '/releases/projects/' + encodeURIComponent(project);
  const inspect = '请先运行 hachime versions ' + project + ' 核对线上版本。';
  let endpoint: string;
  let body: { expectedCurrentBuildId?: number } = {};
  let expectedVersion: number | undefined;
  let expectedTarget: BuildHistoryItem | undefined;
  if (targetVersionRaw !== undefined) {
    const raw = targetVersionRaw.toLowerCase();
    const prefix = /^pv-([a-f\d]{8,24})$/.exec(raw)?.[1] ?? (/^[a-f\d]{10,24}$/.test(raw) ? raw : null);
    let target: BuildHistoryItem;
    if (prefix) {
      target = await resolvePreviewBuild(ctx, root, project, prefix);
    } else {
      const version = Number(raw.replace(/^v/, ''));
      if (!/^v?[1-9]\d*$/.test(raw) || !Number.isSafeInteger(version)) {
        throw new Error('无效版本号或标识。请使用 pv- 开头的唯一标识，旧版本可用 v 加正整数。');
      }
      target = await ctx.request<BuildHistoryItem>(
        ctx.apiBaseUrl, ctx.adminToken, root + '/builds/version/' + version, { method: 'GET' },
      );
      if (target?.version !== version) throw new Error('无法确认目标版本。' + inspect);
    }
    if ((target.project != null && target.project !== project) || !Number.isSafeInteger(target.id) || target.id <= 0 ||
        !['uploaded', 'active'].includes(target.status)) {
      throw new Error('该版本不存在或尚未准备好，无法上线。' + inspect);
    }
    if (target.isCurrent || target.status === 'active') {
      console.log(project + ' ' + describeBuild(target) + ' 已是线上版本，保留当前灰度设置。');
      return;
    }
    endpoint = root + '/builds/' + target.id + '/activate';
    expectedVersion = target.version;
    expectedTarget = target;
  } else {
    // Version order is not activation order. The gateway selects a previously
    // activated build under its release lock, conditional on this observation.
    const policy = await ctx.request<{ stableBuild: BuildHistoryItem | null }>(
      ctx.apiBaseUrl, ctx.adminToken, root + '/rollout-policy', { method: 'GET' },
    );
    const current = policy?.stableBuild;
    if (!current) throw new Error('项目 ' + project + ' 没有线上版本，无法回滚。' + inspect);
    if ((current.project != null && current.project !== project) ||
        !Number.isSafeInteger(current.id) || current.id <= 0 || !current.isCurrent || current.status !== 'active') {
      throw new Error('无法确认当前线上版本。' + inspect);
    }
    body = { expectedCurrentBuildId: current.id };
    endpoint = root + '/builds/rollback-previous';
  }

  let activated: BuildHistoryItem;
  try {
    activated = await ctx.request<BuildHistoryItem>(
      ctx.apiBaseUrl, ctx.adminToken, endpoint, { method: 'POST', body: JSON.stringify(body) },
    );
  } catch (error) {
    if (error instanceof AdminRequestError && error.status === 404 && !expectedVersion) {
      throw new Error('服务端不支持自动回滚，请升级 Hachime 或显式指定版本。' + inspect);
    }
    throw new Error((error instanceof Error ? error.message : '无法确认回滚结果。') + ' ' + inspect);
  }
  if (!Number.isSafeInteger(activated?.version) || activated.version < 1 ||
      (activated.project != null && activated.project !== project) ||
      (expectedVersion && activated.version !== expectedVersion) ||
      (expectedTarget && activated.id != null && activated.id !== expectedTarget.id) ||
      (expectedTarget?.previewId && activated.previewId !== expectedTarget.previewId) ||
      (activated.status && activated.status !== 'active') || activated.isCurrent === false) {
    throw new Error('无法确认回滚结果。' + inspect);
  }
  console.log('已将项目 ' + project + ' 切换到 ' + describeBuild(activated));
}

export function mapAccessPolicyFlag(mode: AccessPolicyFlag | string): 'passcode' | 'public' | 'offline' {
  const normalized = String(mode || '').trim().toLowerCase();
  if (normalized === 'on' || normalized === 'passcode') return 'passcode';
  if (normalized === 'off' || normalized === 'public') return 'public';
  if (normalized === 'offline') return 'offline';
  throw new Error(`无效访问策略: ${mode}（支持 on / off / offline）`);
}

export async function runPassCommand(
  ctx: AdminContext,
  project: string,
  mode: AccessPolicyFlag | string,
  expectedCurrentBuildId?: number,
) {
  const accessPolicy = mapAccessPolicyFlag(mode);
  await ctx.request(
    ctx.apiBaseUrl,
    ctx.adminToken,
    `/releases/projects/${encodeURIComponent(project)}/runtime-settings`,
    {
      method: 'PUT',
      body: JSON.stringify({ accessPolicy, expectedCurrentBuildId }),
    },
  );
  console.log(`已将项目 ${project} 访问策略更新为 ${accessPolicy}`);
  if (accessPolicy === 'public') console.log('私密预览和独立环境仍需单独授权。');
}

export async function runRemoveProjectCommand(
  ctx: AdminContext,
  project: string,
  force: boolean,
) {
  if (!force) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error(`非交互终端删除项目 ${project} 必须传入 --force`);
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = (
        await rl.question(`确认永久删除项目 "${project}" 及其版本文件？请输入项目名确认: `)
      ).trim();
      if (answer !== project) {
        console.log('已取消删除');
        return;
      }
    } finally {
      rl.close();
    }
  }

  const result = await ctx.request<{
    project: string;
    deletedBuildCount?: number;
    deletedOssObjectCount?: number;
  }>(
    ctx.apiBaseUrl,
    ctx.adminToken,
    `/releases/projects/${encodeURIComponent(project)}`,
    { method: 'DELETE' },
  );

  console.log(
    `已删除项目 ${result.project}（版本数: ${result.deletedBuildCount ?? 0}，存储文件数: ${result.deletedOssObjectCount ?? 0}）`,
  );
}

export function getMissingTokenHint(kind: 'release' | 'admin', env: NodeJS.ProcessEnv = process.env): string {
  const envName = kind === 'admin' ? 'HACHIME_ADMIN_TOKEN' : 'HACHIME_RELEASE_TOKEN';
  return `缺少环境变量 ${envName}，请配置环境变量或先运行 hachime login（配置文件: ${getCliConfigPath(env)}）`;
}
