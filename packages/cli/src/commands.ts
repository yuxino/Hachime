import { createInterface } from 'node:readline/promises';
import process from 'node:process';
import { getCliConfigPath, maskToken, readCliConfig, writeCliConfig } from './config.js';
import type { AccessPolicyFlag, ParsedArgs } from './types.js';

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
  hachime rollback [project] [ver]   秒级回滚到上一版或指定版本
  hachime pass [project] <on|off|offline>  切换口令门禁 / 公开 / 下线状态
  hachime rm [project] [--force]     删除项目并清理关联 OSS 版本文件
  hachime init [--dir dist]          生成极简 GitHub Actions 发布工作流

兼容 CI 命令:
  hachime reserve / release / fail-pending

常用选项:
  --project <name>                显式指定项目名
  --dir <path>                    指定产物目录（默认自动识别 dist 或当前目录）
  --build                         先预留版本再注入 BUILD_PUBLIC_BASE_URL 执行 npm run build
  --pass <on|off|offline>         部署后同步设置访问策略
  --no-index-check                跳过 index.html 检查
  --force                         跳过确认或强制覆盖
  --api <url>                     指定 Hachime 服务端地址
  --release-token <token>         指定发布令牌（HACHIME_RELEASE_TOKEN，兼容 MOFU_RELEASE_TOKEN）
  --admin-token <token>           指定管理令牌（HACHIME_ADMIN_TOKEN，兼容 MOFU_ADMIN_TOKEN）
`);
}

export async function runLoginCommand(
  args: ParsedArgs,
  defaultApiBaseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const existing = await readCliConfig(env);
  let apiBaseUrl = args.api?.trim() || existing.apiBaseUrl || defaultApiBaseUrl;
  let releaseToken = args.releaseToken?.trim() || existing.releaseToken || '';
  let adminToken = args.adminToken?.trim() || existing.adminToken || '';

  const hasExplicitFlags = Boolean(args.api || args.releaseToken || args.adminToken);
  if (!hasExplicitFlags && process.stdin.isTTY && process.stdout.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const apiInput = (await rl.question(`Hachime API 地址 [${apiBaseUrl}]: `)).trim();
      if (apiInput) apiBaseUrl = apiInput;

      const relInput = (
        await rl.question(`HACHIME_RELEASE_TOKEN [${maskToken(releaseToken)}]: `)
      ).trim();
      if (relInput) releaseToken = relInput;

      const adminInput = (
        await rl.question(`HACHIME_ADMIN_TOKEN (可选，用于 ls/rollback/rm) [${maskToken(adminToken)}]: `)
      ).trim();
      if (adminInput) adminToken = adminInput;
    } finally {
      rl.close();
    }
  }

  if (!apiBaseUrl) {
    throw new Error('请提供 Hachime API 地址：hachime login --api <你的 Hachime 地址>/api/v1');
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
  accessPolicy: string;
  deploySource?: 'github' | 'cli';
  liveUrl?: string | null;
  liveDomain?: string | null;
  lastBuildAt?: string | null;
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
    const ver = item.currentVersion != null ? `v${item.currentVersion}` : '未上线';
    const src = item.deploySource === 'cli' ? 'cli' : 'github';
    const url = item.liveUrl || (item.liveDomain ? `https://${item.liveDomain}` : '-');
    console.log(
      `${item.project.padEnd(20)} ${ver.padEnd(8)} ${src.padEnd(8)} ${String(item.accessPolicy || 'public').padEnd(10)} ${url}`,
    );
  }
}

type BuildHistoryItem = {
  id: number;
  version: number;
  status: string;
  isCurrent: boolean;
  createdAt?: string;
  activatedAt?: string | null;
  versionUrl?: string | null;
  deploySource?: 'github' | 'cli';
  buildInfo?: { deploySource?: 'github' | 'cli' | null } | null;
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

  console.log(`项目 ${project} 最近 ${builds.length} 个版本:\n`);
  for (const b of builds) {
    const marker = b.isCurrent ? '*' : ' ';
    const deploySource = b.deploySource ?? b.buildInfo?.deploySource;
    const src = deploySource === 'cli' ? 'cli' : 'github';
    const ts = b.createdAt ? b.createdAt.slice(0, 19).replace('T', ' ') : '-';
    console.log(
      `${marker} v${String(b.version).padEnd(5)} #${String(b.id).padEnd(6)} ${b.status.padEnd(10)} ${src.padEnd(8)} ${ts}`,
    );
  }
}

export async function runRollbackCommand(
  ctx: AdminContext,
  project: string,
  targetVersionRaw?: string,
) {
  const builds = await ctx.request<BuildHistoryItem[]>(
    ctx.apiBaseUrl,
    ctx.adminToken,
    `/releases/projects/${encodeURIComponent(project)}/builds?limit=30`,
    { method: 'GET' },
  );

  let target: BuildHistoryItem | undefined;
  if (targetVersionRaw) {
    const parsedVersion = Number(targetVersionRaw.replace(/^v/i, ''));
    if (!Number.isSafeInteger(parsedVersion) || parsedVersion <= 0) {
      throw new Error(`无效版本号: ${targetVersionRaw}`);
    }
    target = builds.find((b) => b.version === parsedVersion);
    if (!target) {
      throw new Error(`未找到项目 ${project} 的版本 v${parsedVersion}`);
    }
  } else {
    target = builds.find((b) => !b.isCurrent && (b.status === 'uploaded' || b.status === 'active'));
    if (!target) {
      throw new Error(`项目 ${project} 没有可回滚的历史版本`);
    }
  }

  const activated = await ctx.request<BuildHistoryItem>(
    ctx.apiBaseUrl,
    ctx.adminToken,
    `/releases/projects/${encodeURIComponent(project)}/builds/${target.id}/activate`,
    { method: 'POST', body: JSON.stringify({}) },
  );

  console.log(`已将项目 ${project} 切换到 v${activated.version ?? target.version}`);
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
) {
  const accessPolicy = mapAccessPolicyFlag(mode);
  await ctx.request(
    ctx.apiBaseUrl,
    ctx.adminToken,
    `/releases/projects/${encodeURIComponent(project)}/runtime-settings`,
    {
      method: 'PUT',
      body: JSON.stringify({ accessPolicy }),
    },
  );
  console.log(`已将项目 ${project} 访问策略更新为 ${accessPolicy}`);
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
        await rl.question(`确认永久删除项目 "${project}" 及其 OSS 版本文件？请输入项目名确认: `)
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
    `已删除项目 ${result.project}（版本数: ${result.deletedBuildCount ?? 0}，OSS 文件数: ${result.deletedOssObjectCount ?? 0}）`,
  );
}

export function getMissingTokenHint(kind: 'release' | 'admin', env: NodeJS.ProcessEnv = process.env): string {
  const envName = kind === 'admin' ? 'HACHIME_ADMIN_TOKEN' : 'HACHIME_RELEASE_TOKEN';
  return `缺少环境变量 ${envName}，请配置环境变量或先运行 hachime login（配置文件: ${getCliConfigPath(env)}）`;
}
