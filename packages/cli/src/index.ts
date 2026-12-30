import fs from 'node:fs/promises';
import { describeBuild, isPreviewId, previewHint, publicOrigin, safeTag } from './version-label.js';
import path from 'node:path';
import process from 'node:process';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import OSS from 'ali-oss';
import {
  AdminRequestError,
  getMissingTokenHint,
  printCliHelp,
  runListProjectsCommand,
  runListVersionsCommand,
  runLoginCommand,
  runPassCommand,
  runRemoveProjectCommand,
  runRollbackCommand,
} from './commands.js';
import { normalizeApiBaseUrl, readCliConfig, readEnvValue } from './config.js';
import { collectGitLabContext, gitLabRepository, gitLabRequestKey } from './gitlab.js';
import type {
  AccessPolicyFlag,
  BuildInfo,
  CliCommand,
  DeploySource,
  GitHubContext,
  HachimeCliConfig,
  OssConfig,
  ParsedArgs,
  PresignedUploadBatch,
  PresignedUploadItem,
  ReleaseFinalizePayload,
  ReleaseState,
  ReservedBuild,
  SourceMetadata,
} from './types.js';

const execFileAsync = promisify(execFile);
const DEFAULT_ARTIFACT_DIR = 'dist';
const DEFAULT_MOFU_API_TIMEOUT_MS = 20000;
const DEFAULT_MOFU_API_RETRIES = 3;
const MISSING_API_BASE_URL_MESSAGE = '未配置 Hachime API 地址：请先运行 hachime login --api <你的 Hachime 地址>/api/v1，或设置 HACHIME_API_URL / HACHIME_API_BASE_URL';

function requireApiBaseUrl(value: string | undefined): string {
  if (!value) throw new Error(MISSING_API_BASE_URL_MESSAGE);
  return value;
}
const DEFAULT_OSS_TIMEOUT_MS = 300000;
const PRESIGN_BATCH_SIZE = 200;
const PRESIGN_UPLOAD_CONCURRENCY = 6;
export function resolveGithubActionRef(env: NodeJS.ProcessEnv = process.env): string {
  const value = readEnvValue(env, 'GITHUB_ACTION');
  if (!value) return 'yuxino/Hachime/packages/cli@' + HARDENED_ACTION_SHA;
  // Only a repository action and an explicit ref can occupy a YAML uses field.
  if (value.length > 512 || !/^[\w-]+\/[\w.-]+(?:\/[\w.-]+)*@[\w.-]+(?:\/[\w.-]+)*$/.test(value)
      || value.split(/[\/@]/).some(part => part === '.' || part.includes('..'))) {
    throw new Error('HACHIME_GITHUB_ACTION 应为 owner/repo/path@ref，请指定已审查的完整提交号。');
  }
  return value;
}

export const HARDENED_ACTION_SHA = '4c6d43a8fd6837d9119f78af33a1e864096b448f';

const VALID_COMMANDS = new Set<CliCommand>([
  'release',
  'deploy',
  'reserve',
  'fail-pending',
  'init',
  'login',
  'ls',
  'versions',
  'rollback',
  'pass',
  'rm',
  'help',
]);

type Runtime = {
  args: ParsedArgs;
  artifactDir: string;
  project: string;
  ossConfig: OssConfig | null;
  releaseApiBaseUrl: string;
  releaseToken: string;
  reservedBuild: ReservedBuild | null;
};

function getReleaseStateFile() {
  return path.join(process.cwd(), '.release-build.json');
}

export async function runReleaseWorkflow(argv: string[] = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.command === 'help') {
    printCliHelp();
    return;
  }
  if (args.command === 'init') {
    await initProject(args);
    return;
  }
  if (args.command === 'login') {
    await runLoginCommand(args, '');
    return;
  }

  const savedConfig = await readCliConfig();
  const apiBaseUrl = normalizeApiBaseUrl(resolveReleaseApiBaseUrlWithConfig(args.api, process.env, savedConfig));
  const cliConfig = savedConfig.apiBaseUrl && normalizeApiBaseUrl(savedConfig.apiBaseUrl) === apiBaseUrl
    ? savedConfig : {};

  if (
    args.command === 'ls' ||
    args.command === 'versions' ||
    args.command === 'rollback' ||
    args.command === 'pass' ||
    args.command === 'rm'
  ) {
    const adminToken = resolveAdminTokenWithConfig(args.adminToken, process.env, cliConfig);
    const adminCtx = {
      apiBaseUrl,
      adminToken,
      request: requestAdminJson,
    };

    if (args.command === 'ls') {
      await runListProjectsCommand(adminCtx);
      return;
    }

    const pos = args.positionals || [];
    if (args.command === 'versions') {
      const project = await resolveCliProject(args.project || pos[0] || '');
      await runListVersionsCommand(adminCtx, project);
      return;
    }
    if (args.command === 'rollback') {
      const projectArg = args.project || pos[0] || '';
      const versionArg = args.project ? pos[0] : pos[1];
      const project = await resolveCliProject(projectArg);
      await runRollbackCommand(adminCtx, project, versionArg);
      return;
    }
    if (args.command === 'pass') {
      const projectArg = args.project || (pos.length >= 2 ? pos[0] : '');
      const modeArg = args.project ? pos[0] : pos.length >= 2 ? pos[1] : pos[0];
      const project = await resolveCliProject(projectArg);
      if (!modeArg) {
        throw new Error('请指定访问策略: hachime pass [project] <on|off|offline>');
      }
      await runPassCommand(adminCtx, project, modeArg);
      return;
    }
    if (args.command === 'rm') {
      const project = await resolveCliProject(args.project || pos[0] || '');
      await runRemoveProjectCommand(adminCtx, project, args.force);
      return;
    }
  }

  const isDeploy = args.command === 'deploy';
  if (isDeploy && args.pass) resolveAdminTokenWithConfig(args.adminToken, process.env, cliConfig);
  const rawDir = args.dir || (isDeploy ? args.positionals?.[0] || '' : '');
  // On a clean checkout, the root index.html may be build input. The output
  // directory does not exist yet and must not be inferred from that file.
  const artifactDir = isDeploy && !args.build
    ? await resolveDeployArtifactDir(rawDir)
    : path.resolve(process.cwd(), rawDir.trim() || DEFAULT_ARTIFACT_DIR);
  const project = isDeploy
    ? await resolveCliProject(args.project)
    : await resolveProject(args.project);

  const releaseToken = resolveReleaseTokenWithConfig(args.releaseToken, process.env, cliConfig);
  const ossConfig =
    args.command === 'release' || args.command === 'deploy'
      ? resolveOptionalOssConfig(process.env)
      : null;

  const runtime: Runtime = {
    args,
    artifactDir,
    project,
    ossConfig,
    releaseApiBaseUrl: apiBaseUrl,
    releaseToken,
    reservedBuild: null,
  };

  switch (args.command) {
    case 'reserve':
      await reserveOnly(runtime);
      return;
    case 'fail-pending':
      await failPending(runtime);
      return;
    case 'deploy':
      await deployCommand(runtime, cliConfig);
      return;
    case 'release':
      await release(runtime);
      return;
  }
}

export function resolveReleaseApiBaseUrl(env: NodeJS.ProcessEnv = process.env) {
  const explicitBaseUrl = readEnvValue(env, 'API_URL') || readEnvValue(env, 'API_BASE_URL') || env.RELEASE_API_BASE_URL?.trim();
  if (explicitBaseUrl) {
    return explicitBaseUrl.replace(/\/$/, '');
  }

  return requireApiBaseUrl(undefined);
}

function resolveReleaseApiBaseUrlWithConfig(
  explicitFlag: string | undefined,
  env: NodeJS.ProcessEnv,
  config: HachimeCliConfig,
) {
  if (explicitFlag?.trim()) {
    return explicitFlag.trim().replace(/\/+$/, '');
  }
  const envUrl = readEnvValue(env, 'API_URL') || readEnvValue(env, 'API_BASE_URL') || env.RELEASE_API_BASE_URL?.trim();
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }
  if (config.apiBaseUrl?.trim()) {
    return config.apiBaseUrl.trim().replace(/\/+$/, '');
  }
  return requireApiBaseUrl(undefined);
}

export function resolveReleaseToken(env: NodeJS.ProcessEnv = process.env) {
  const token = readEnvValue(env, 'RELEASE_TOKEN');
  if (!token) {
    throw new Error('缺少环境变量 HACHIME_RELEASE_TOKEN 或 MOFU_RELEASE_TOKEN');
  }
  return token;
}

function resolveReleaseTokenWithConfig(
  explicitFlag: string | undefined,
  env: NodeJS.ProcessEnv,
  config: HachimeCliConfig,
) {
  if (explicitFlag?.trim()) {
    return explicitFlag.trim();
  }
  const envToken = readEnvValue(env, 'RELEASE_TOKEN');
  if (envToken) {
    return envToken;
  }
  if (config.releaseToken?.trim()) {
    return config.releaseToken.trim();
  }
  throw new Error(getMissingTokenHint('release', env));
}

function resolveAdminTokenWithConfig(
  explicitFlag: string | undefined,
  env: NodeJS.ProcessEnv,
  config: HachimeCliConfig,
) {
  if (explicitFlag?.trim()) {
    return explicitFlag.trim();
  }
  const envToken = readEnvValue(env, 'ADMIN_TOKEN');
  if (envToken) {
    return envToken;
  }
  if (config.adminToken?.trim()) {
    return config.adminToken.trim();
  }
  throw new Error(getMissingTokenHint('admin', env));
}

export function resolveOptionalOssConfig(env: NodeJS.ProcessEnv = process.env): OssConfig | null {
  const hasAnyOssEnv = Boolean(
    env.OSS_REGION?.trim() ||
      env.OSS_BUCKET?.trim() ||
      env.OSS_ACCESS_KEY_ID?.trim() ||
      env.OSS_ACCESS_KEY_SECRET?.trim(),
  );
  if (!hasAnyOssEnv) {
    return null;
  }
  return resolveOssConfig(env);
}

export function resolveOssConfig(env: NodeJS.ProcessEnv = process.env): OssConfig {
  return {
    region: requireEnvironmentValue(env, 'OSS_REGION'),
    bucket: requireEnvironmentValue(env, 'OSS_BUCKET'),
    accessKeyId: requireEnvironmentValue(env, 'OSS_ACCESS_KEY_ID'),
    accessKeySecret: requireEnvironmentValue(env, 'OSS_ACCESS_KEY_SECRET'),
    endpoint: normalizeOptionalUrl(env.OSS_ENDPOINT),
    internalEndpoint: normalizeOptionalUrl(env.OSS_INTERNAL_ENDPOINT),
    timeout: readPositiveInteger(env.OSS_TIMEOUT_MS, DEFAULT_OSS_TIMEOUT_MS),
  };
}

export function resolveReadinessUrl(releaseApiBaseUrl: string) {
  const apiOrigin = releaseApiBaseUrl.replace(/\/$/, '').replace(/\/api\/v1$/, '');
  return `${apiOrigin}/readyz`;
}

function requireEnvironmentValue(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`缺少发布配置环境变量 ${name}`);
  }

  return value;
}

function normalizeOptionalUrl(value?: string) {
  const normalized = value?.trim().replace(/\/$/, '');
  return normalized || null;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = {
    command: 'release',
    project: '',
    dir: '',
    noIndexCheck: false,
    force: false,
  };

  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    args.command = 'help';
    return args;
  }

  let nextArgv = argv;
  if (nextArgv[0] && !nextArgv[0].startsWith('--')) {
    const command = nextArgv[0] as CliCommand;
    if (VALID_COMMANDS.has(command)) {
      args.command = command;
    } else {
      throw new Error(`未知命令: ${command}`);
    }
    nextArgv = nextArgv.slice(1);
  }

  const positionals: string[] = [];

  for (let index = 0; index < nextArgv.length; index += 1) {
    const current = nextArgv[index];
    if (['--project', '--name', '-p', '--dir', '-d', '--api', '--admin-token', '--release-token'].includes(current)
      && (!nextArgv[index + 1]?.trim() || nextArgv[index + 1] === '--preview'
        || (nextArgv[index + 1].startsWith('--') && !current.endsWith('-token')))) {
      throw new Error(current + ' 缺少参数值');
    }

    if (current === '--project' || current === '--name' || current === '-p') {
      if (args.project) throw new Error('项目名只能指定一次，请检查 --project、--name 或 -p。');
      args.project = nextArgv[index + 1] || '';
      index += 1;
      continue;
    }

    if (current === '--dir' || current === '-d') {
      if (args.dir) throw new Error('产物目录只能指定一次，请检查 --dir 或 -d。');
      args.dir = nextArgv[index + 1] || '';
      index += 1;
      continue;
    }

    if (current === '--no-index-check') {
      args.noIndexCheck = true;
      continue;
    }

    if (current === '--force' || current === '-f') {
      args.force = true;
      continue;
    }

    if (current === '--build' || current === '-b') {
      args.build = true;
      continue;
    }

    if (current === '--preview') {
      if (args.command !== 'deploy') throw new Error('--preview 仅适用于 hachime deploy。');
      args.preview = true;
      continue;
    }

    if (current === '--pass') {
      const value = (nextArgv[index + 1] || '').trim().toLowerCase();
      if (value === 'on' || value === 'off' || value === 'offline') {
        args.pass = value as AccessPolicyFlag;
        index += 1;
      } else if (!value || value.startsWith('-')) {
        args.pass = 'on';
      } else {
        throw new Error('无效的 --pass 参数，请使用 on、off 或 offline。');
      }
      continue;
    }

    if (current === '--passcode') {
      args.pass = 'on';
      continue;
    }

    if (current === '--api') {
      args.api = nextArgv[index + 1] || '';
      index += 1;
      continue;
    }

    if (current === '--release-token') {
      args.releaseToken = nextArgv[index + 1] || '';
      index += 1;
      continue;
    }

    if (current === '--admin-token') {
      args.adminToken = nextArgv[index + 1] || '';
      index += 1;
      continue;
    }

    if (current.startsWith('-')) throw new Error('无法识别的选项: ' + current.split('=')[0]);
    positionals.push(current);
  }

  if (args.pass && args.command !== 'deploy') throw new Error('--pass 和 --passcode 仅适用于 hachime deploy。');
  if (args.preview && args.pass) throw new Error('--preview 不能与 --pass 或 --passcode 同用，访问策略会影响整个项目。');
  const maxPositionals: Partial<Record<CliCommand, number>> = {
    deploy: args.dir ? 0 : 1,
    versions: args.project ? 0 : 1,
    rollback: args.project ? 1 : 2,
    pass: args.project ? 1 : 2,
    rm: args.project ? 0 : 1,
  };
  const allowed = maxPositionals[args.command] ?? 0;
  if (positionals.length > allowed) {
    throw new Error('hachime ' + args.command + ' 参数过多，请检查项目、版本或目录是否重复指定。运行 hachime --help 查看用法。');
  }
  if (positionals.length > 0) args.positionals = positionals;

  return args;
}

function checkedInitTarget(artifactDir: string, project: string) {
  // Values are embedded in a workflow and in a package script. Accept only
  // ordinary relative directories and the gateway's project slug format.
  const dir = (artifactDir || DEFAULT_ARTIFACT_DIR).replace(/^\.\//, '').replace(/\/+$/, '');
  if (!/^[\w.][\w./-]*$/.test(dir) || dir.split('/').some(part =>
      !part || ['.', '..', '.git', '.github', 'node_modules'].includes(part))) {
    throw new Error('工作流的产物目录应为仓库内的相对路径，如 dist 或 public/build，不能发布仓库根目录。');
  }
  if (project && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(project)) {
    throw new Error('项目名只能包含小写字母、数字和中划线，以字母或数字开头，最长 63 个字符。');
  }
  return dir;
}

export function renderWorkflowTemplate(artifactDir: string, project = '') {
  const dir = checkedInitTarget(artifactDir, project);
  const target = `dir: '${dir}'` + (project ? `\n          project: '${project}'` : '');
  const action = resolveGithubActionRef();
  return `name: Release via hachime

# Trusted main only. Build scripts and release actions share a runner.
# Review code, dependencies and any custom Action before allowing publication.
on:
  push:
    branches:
      - main
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: hachime-release-\${{ github.repository }}
  cancel-in-progress: false

jobs:
  release:
    if: github.ref == 'refs/heads/main' && github.event.repository.fork == false
    runs-on: ubuntu-latest
    timeout-minutes: 45
    env:
      HACHIME_API_BASE_URL: \${{ vars.HACHIME_API_BASE_URL }}
      MOFU_API_TIMEOUT_MS: '30000'
      MOFU_API_RETRIES: '5'

    steps:
      - name: Checkout code
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          persist-credentials: false

      - name: Check release configuration
        shell: bash
        run: |
          [[ "$HACHIME_API_BASE_URL" == https://*/api/v1 ]] || { echo "Set HACHIME_API_BASE_URL to your HTTPS API ending in /api/v1."; exit 1; }
          test ! -e .release-build.json && test ! -L .release-build.json || { echo "Remove the checked-in reservation before publishing."; exit 1; }

      - name: Reserve build in hachime
        id: reserve
        uses: ${action}
        env:
          HACHIME_RELEASE_TOKEN: \${{ secrets.HACHIME_RELEASE_TOKEN || secrets.MOFU_RELEASE_TOKEN }}
        with:
          command: reserve
          ${target}

      - name: Record reservation checksum
        id: snapshot
        shell: bash
        run: |
          test -f .release-build.json && test ! -L .release-build.json || exit 1
          echo "sha=$(sha256sum .release-build.json | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"

      - name: Set up project Node.js
        uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020
        with:
          node-version: \${{ vars.HACHIME_BUILD_NODE_VERSION || '22' }}
          package-manager-cache: false

      - name: Install project dependencies
        run: npm ci --include=dev

      - name: Build
        run: npm run build
        env:
          BUILD_VERSION: ${'${{ steps.reserve.outputs.version }}'}
          RELEASE_PROJECT: ${'${{ steps.reserve.outputs.project }}'}
          BUILD_PUBLIC_BASE_URL: ${'${{ steps.reserve.outputs.public-url }}'}

      - name: Check reservation before publication or failure reporting
        id: integrity
        if: \${{ always() && steps.reserve.outcome == 'success' && steps.snapshot.outcome == 'success' }}
        shell: bash
        env:
          EXPECTED_CHECKSUM: \${{ steps.snapshot.outputs.sha }}
        run: |
          if [[ ! -f .release-build.json || -L .release-build.json || "$(sha256sum .release-build.json | cut -d' ' -f1)" != "$EXPECTED_CHECKSUM" ]]; then
            echo "Reservation changed during the build. Check Hachime before retrying."
            exit 1
          fi

      - name: Check build output
        shell: bash
        env:
          OUTPUT_DIR: '${dir}'
        run: |
          test -f "$OUTPUT_DIR/index.html"
          [[ "$(realpath "$OUTPUT_DIR")" == "$GITHUB_WORKSPACE/$OUTPUT_DIR" ]] || { echo "Unexpected build output path."; exit 1; }

      - name: Release artifact
        if: \${{ success() && steps.integrity.outcome == 'success' }}
        id: release
        uses: ${action}
        env:
          HACHIME_RELEASE_TOKEN: \${{ secrets.HACHIME_RELEASE_TOKEN || secrets.MOFU_RELEASE_TOKEN }}
        with:
          command: release
          ${target}

      - name: Report release failure
        if: \${{ always() && steps.integrity.outcome == 'success' && steps.release.outcome != 'success' }}
        uses: ${action}
        env:
          HACHIME_RELEASE_TOKEN: \${{ secrets.HACHIME_RELEASE_TOKEN || secrets.MOFU_RELEASE_TOKEN }}
        with:
          command: fail-pending
          ${target}
`;
}

async function initProject(args: ParsedArgs) {
  if (args.api || args.releaseToken || args.adminToken || args.pass || args.noIndexCheck || args.build) {
    throw new Error('init 只接受 --project、--dir 和 --force。请在 GitHub Actions 设置变量和发布密钥。');
  }
  const artifactDir = checkedInitTarget(args.dir, args.project);
  const workflowDir = path.join(process.cwd(), '.github', 'workflows');
  const workflowPath = path.join(workflowDir, 'hachime-release.yml');
  const packageJsonPath = path.join(process.cwd(), 'package.json');

  const workflow = renderWorkflowTemplate(artifactDir, args.project);
  await checkInitDestination(path.dirname(workflowDir), true);
  await checkInitDestination(workflowDir, true);
  const exists = await checkInitDestination(workflowPath);
  if (exists && !args.force) {
    throw new Error(`文件已存在，请先检查后再重试，或使用 --force 覆盖: ${workflowPath}`);
  }

  const packageJson = await preparePackageScripts(packageJsonPath, artifactDir, args.force, args.project);
  await fs.mkdir(workflowDir, { recursive: true });
  await fs.writeFile(workflowPath, workflow, { encoding: 'utf8', flag: args.force ? 'w' : 'wx' });
  if (packageJson) await fs.writeFile(packageJsonPath, packageJson, 'utf8');

  console.log(`已生成工作流 ${workflowPath}`);
  console.log(args.project
    ? `目标项目 ${args.project}，发布目录 ${artifactDir}。`
    : '未指定 --project。工作流按 GitHub 仓库名发布，本地 deploy 按项目配置推断。需要固定目标时请显式指定项目。');
  if (packageJson) {
    console.log('已补充 npm run release。请先在站点项目中安装配套的 hachime CLI。');
  } else {
    console.log('未改动 package.json。请核对已有脚本的目标项目与发布目录。');
  }
  console.log('请先检查目标和构建命令，再为受保护的 main 设置 HACHIME_API_BASE_URL 和 HACHIME_RELEASE_TOKEN。构建脚本与发布步骤共用运行环境，只允许可信代码。');
}

async function checkInitDestination(file: string, directory = false) {
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return false;
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
    throw new Error(`无法初始化 ${file}，请检查符号链接、硬链接或文件类型。`);
  }
  return true;
}

export async function confirmOverwriteReleaseScript() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return false;
  }

  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    const answer = await readline.question('检测到已有 release 脚本，是否覆盖？ [y/N] ');
    const normalized = answer.trim().toLowerCase();
    return normalized === 'y' || normalized === 'yes';
  } finally {
    readline.close();
  }
}

export async function ensurePackageScripts(
  packageJsonPath: string,
  artifactDir: string,
  force = false,
  project = '',
) {
  const content = await preparePackageScripts(packageJsonPath, artifactDir, force, project);
  if (!content) return false;
  await fs.writeFile(packageJsonPath, content, 'utf8');
  return true;
}

async function preparePackageScripts(packageJsonPath: string, artifactDir: string, force: boolean, project: string) {
  const dir = checkedInitTarget(artifactDir, project);
  if (!await checkInitDestination(packageJsonPath)) return null;
  const packageJsonRaw = await fs.readFile(packageJsonPath, 'utf8');
  let packageJson: { scripts?: Record<string, string> };
  try {
    packageJson = JSON.parse(packageJsonRaw);
    if (!packageJson || typeof packageJson !== 'object' || Array.isArray(packageJson) ||
        (packageJson.scripts !== undefined && (!packageJson.scripts ||
          typeof packageJson.scripts !== 'object' || Array.isArray(packageJson.scripts)))) {
      throw new Error();
    }
  } catch {
    throw new Error('无法初始化，请先修复 package.json 的 JSON 格式和 scripts 配置。');
  }

  const scripts = packageJson.scripts || {};
  let changed = false;
  const nextReleaseScript = [
    'npx --no-install hachime deploy',
    ...(scripts.build ? ['--build'] : []),
    '--dir', dir,
    ...(project ? ['--project', project] : []),
  ].join(' ');

  if (!scripts.release) {
    scripts.release = nextReleaseScript;
    changed = true;
  } else if (scripts.release !== nextReleaseScript) {
    const shouldOverwrite = force ? true : await confirmOverwriteReleaseScript();

    if (shouldOverwrite) {
      scripts.release = nextReleaseScript;
      changed = true;
    }
  }

  if (!changed) return null;
  packageJson.scripts = scripts;
  return `${JSON.stringify(packageJson, null, 2)}\n`;
}

function sanitizeProjectSlug(raw: string): string {
  const withoutScope = raw.trim().replace(/^@[^/]+\//, '');
  const slug = withoutScope
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
  return slug;
}

function resolveCiProject() {
  const gitlab = gitLabRepository(process.env);
  if (gitlab) {
    const project = sanitizeProjectSlug(gitlab.split('/').at(-1) || '');
    if (!project) throw new Error('无法从 CI_PROJECT_PATH 推断项目名，请通过 --project 显式传入。');
    return project;
  }
  return process.env.GITHUB_REPOSITORY?.trim().split('/').pop()?.trim();
}

export async function resolveCliProject(explicitProject: string): Promise<string> {
  if (explicitProject.trim()) {
    return explicitProject.trim();
  }

  for (const filename of ['.hachime.json', '.mofu.json']) {
    let raw: string;
    try {
      raw = await fs.readFile(path.join(process.cwd(), filename), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw new Error('无法读取 ' + filename + '，请检查文件权限或明确指定 --project。');
    }
    try {
      const config = JSON.parse(raw);
      if (typeof config?.project !== 'string' || !config.project.trim()) throw new Error();
      return config.project.trim();
    } catch {
      throw new Error(filename + ' 缺少有效项目名，请检查 JSON 中的 project 字段或明确指定 --project。');
    }
  }

  const ciProject = resolveCiProject();
  if (ciProject) return ciProject;

  const pkgRaw = await fs
    .readFile(path.join(process.cwd(), 'package.json'), 'utf8')
    .catch(() => null);
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as { name?: unknown };
      if (typeof pkg.name === 'string') {
        const slug = sanitizeProjectSlug(pkg.name);
        if (slug) return slug;
      }
    } catch {
      // ignore invalid package.json
    }
  }

  const dirSlug = sanitizeProjectSlug(path.basename(process.cwd()));
  if (dirSlug) {
    return dirSlug;
  }

  throw new Error('无法推断项目名，请通过 --project 显式传入');
}

async function resolveDeployArtifactDir(explicitDir: string): Promise<string> {
  if (explicitDir.trim()) {
    return path.resolve(process.cwd(), explicitDir.trim());
  }

  const defaultDist = path.resolve(process.cwd(), DEFAULT_ARTIFACT_DIR);
  const distStat = await fs.stat(defaultDist).catch(() => null);
  if (distStat?.isDirectory()) {
    return defaultDist;
  }

  const cwdIndex = await fs.stat(path.resolve(process.cwd(), 'index.html')).catch(() => null);
  if (cwdIndex?.isFile()) {
    try {
      const pkg = JSON.parse(await fs.readFile(path.join(process.cwd(), 'package.json'), 'utf8'));
      if (pkg?.scripts?.build) return defaultDist;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return defaultDist;
    }
    return process.cwd();
  }

  return defaultDist;
}

// A project build runs arbitrary project code. Pass only process essentials
// and intentionally public application settings, never credentials from CI.
// This limits environment inheritance, not access to the user's filesystem.
function childEnvironment(build = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const essentials = /^(PATH|HOME|USERPROFILE|SYSTEMROOT|COMSPEC|PATHEXT|APPDATA|LOCALAPPDATA|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_ALL|TZ|TERM|NO_COLOR|FORCE_COLOR)$/i;
  const frontend = /^(CI$|NODE_ENV$|BROWSERSLIST_ENV$|VITE_|VUE_APP_|REACT_APP_|NEXT_PUBLIC_|NUXT_PUBLIC_|EXPO_PUBLIC_|GATSBY_|PUBLIC_)/;
  const privateName = /(TOKEN|PASSWORD|PASSCODE|SECRET|CREDENTIAL|ACCESS_KEY|PRIVATE_KEY|AUTHORIZATION)/i;
  for (const [key, value] of Object.entries(process.env)) {
    if (essentials.test(key) || (build && frontend.test(key) && !privateName.test(key))) env[key] = value;
  }
  return env;
}

function runLocalNpmBuild(envOverrides: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const child = spawn(npmCmd, ['run', 'build'], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: {
        ...childEnvironment(true),
        ...envOverrides,
      },
    });

    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`npm run build 退出码异常: ${code ?? 'unknown'}`));
      }
    });
  });
}

async function deployCommand(runtime: Runtime, cliConfig: HachimeCliConfig) {
  const pending = await readReleaseState(runtime);
  if (!pending && !runtime.args.build) {
    await ensureDirExists(runtime.artifactDir);
    validateArtifactOutput(await listFiles(runtime.artifactDir), !runtime.args.noIndexCheck);
  }
  if (runtime.args.build && pending?.phase !== 'finalize-attempted') {
    const state = await ensureReservedBuild(runtime);
    if (await skipCompletedBuild(state)) return;
    // Keep asset requests on the authorized preview host, then on the live
    // host after promotion. The raw storage URL may reject unpublished files.
    const publicUrl = state.previewOnly ? '/' : requireReservedPublicUrl(state.reservedBuild);
    logStep('Build', '执行本地构建');
    try {
      await runLocalNpmBuild({
        BUILD_VERSION: String(state.reservedBuild.version),
        RELEASE_PROJECT: runtime.project,
        BUILD_PUBLIC_BASE_URL: publicUrl,
      });
    } catch (error) {
      try {
        await failBuild(runtime, state.reservedBuild.id, {
          failureReason: formatError(error),
          buildInfo: state.buildInfo,
        });
      } catch (reportError) {
        throw new Error(formatError(error) + ' 无法记录构建失败。' + formatError(reportError) +
          ' 已保留 .release-build.json，请在原目录运行 hachime fail-pending --project ' + runtime.project);
      }
      await clearReleaseState();
      throw error;
    }
  }

  const applyAccess = async (expectedCurrentBuildId?: number) => {
    if (!runtime.args.pass) return;
    const adminToken = resolveAdminTokenWithConfig(runtime.args.adminToken, process.env, cliConfig);
    await runPassCommand(
      {
        apiBaseUrl: runtime.releaseApiBaseUrl,
        adminToken,
        request: requestAdminJson,
      },
      runtime.project,
      runtime.args.pass,
      expectedCurrentBuildId,
    );
  };
  // A failed policy update must not leave a newly published private build public.
  const restrict = runtime.args.pass === 'on' || runtime.args.pass === 'offline';
  const published = await release(runtime, restrict ? applyAccess : undefined);
  if (published && runtime.args.pass === 'off') {
    if (published.status !== 'active' || published.isCurrent !== true) {
      console.log('此版本尚未上线，已保留线上访问策略。请在切换后核对并手动调整。');
      return;
    }
    if (published.canGuardAccessByBuild !== true) {
      throw new Error('版本已上线。当前网关不支持核对线上版本后解除门禁，请升级网关或在控制台核对后手动调整。');
    }
    try {
      await applyAccess(Number(published.id));
    } catch (error) {
      throw new Error('构建已确认，但未能确认公开访问策略。' + formatError(error) +
        ' 请检查访问设置，必要时运行 hachime pass ' + runtime.project + ' off，无需重新部署。');
    }
  }
}

export async function resolveProject(explicitProject: string) {
  if (explicitProject.trim()) {
    return explicitProject.trim();
  }

  const ciProject = resolveCiProject();
  if (ciProject) return ciProject;

  throw new Error('无法推断项目名，请通过 --project 显式传入，或检查 GitLab CI_PROJECT_PATH / GitHub GITHUB_REPOSITORY');
}

export function collectGitHubContext(env: NodeJS.ProcessEnv = process.env): GitHubContext {
  const repository = env.GITHUB_REPOSITORY || null;
  const serverUrl = env.GITHUB_SERVER_URL || 'https://github.com';
  const runId = env.GITHUB_RUN_ID || null;

  return {
    repository,
    sha: env.GITHUB_SHA || null,
    ref: env.GITHUB_REF || null,
    refName: env.GITHUB_REF_NAME || null,
    actor: env.GITHUB_ACTOR || null,
    workflow: env.GITHUB_WORKFLOW || null,
    runId,
    runNumber: env.GITHUB_RUN_NUMBER || null,
    runAttempt: env.GITHUB_RUN_ATTEMPT || null,
    runUrl: repository && runId ? `${serverUrl}/${repository}/actions/runs/${runId}` : null,
  };
}

function isValidSourceRepository(value: string) {
  const parts = value.split('/');
  if (parts.length !== 2) return false;

  const [owner, repository] = parts;
  const validOwner = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner);
  const validRepository = /^[A-Za-z0-9._-]{1,100}$/.test(repository)
    && repository !== '.'
    && repository !== '..'
    && !repository.endsWith('.');
  return validOwner && validRepository;
}

function isValidSourceRef(value: string) {
  if (
    value.length > 255
    || !/^refs\/(?:heads|tags)\/[A-Za-z0-9._/-]+$/.test(value)
    || value.includes('..')
    || value.includes('//')
    || value.endsWith('/')
    || value.endsWith('.')
  ) {
    return false;
  }

  const refPath = value.replace(/^refs\/(?:heads|tags)\//, '');
  return refPath.split('/').every((component) => (
    component.length > 0
    && !component.startsWith('.')
    && !component.toLowerCase().endsWith('.lock')
  ));
}

export function resolveSourceMetadata(env: NodeJS.ProcessEnv = process.env): SourceMetadata | null {
  const repository = env.MOFU_SOURCE_REPOSITORY?.trim() || '';
  const ref = env.MOFU_SOURCE_REF?.trim() || '';
  const sha = env.MOFU_SOURCE_SHA?.trim() || '';
  const providedCount = [repository, ref, sha].filter(Boolean).length;

  if (providedCount === 0) return null;
  if (providedCount !== 3) {
    throw new Error('MOFU_SOURCE_REPOSITORY、MOFU_SOURCE_REF 和 MOFU_SOURCE_SHA 必须同时提供');
  }
  if (!isValidSourceRepository(repository)) {
    throw new Error('MOFU_SOURCE_REPOSITORY 格式不合法');
  }
  if (!isValidSourceRef(ref)) {
    throw new Error('MOFU_SOURCE_REF 格式不合法');
  }
  if (!/^[0-9a-f]{40}$/i.test(sha)) {
    throw new Error('MOFU_SOURCE_SHA 必须是 40 位十六进制 Git commit SHA');
  }

  return {
    repository,
    ref,
    sha: sha.toLowerCase(),
  };
}

export function createReleaseRequestKey(buildInfo: BuildInfo) {
  if (buildInfo.gitlab) return gitLabRequestKey(buildInfo.gitlab, buildInfo.project);
  const { repository, runId } = buildInfo.github;
  if (repository && runId) {
    return `github:${repository}:${runId}`;
  }

  return `manual:${buildInfo.project}:${buildInfo.createdAt}`;
}

export function validateArtifactOutput(
  files: Array<{ relativePath: string }>,
  requireIndexHtml: boolean,
) {
  if (files.length === 0) {
    throw new Error('构建结果为空，没有可上传文件');
  }

  if (requireIndexHtml && !files.some((file) => file.relativePath === 'index.html')) {
    throw new Error('构建结果缺少 index.html');
  }
}

function printReleaseResult(build: ReservedBuild, info: BuildInfo, previewOnly = false) {
  const staged = build.status === 'uploaded' && !build.isCurrent;
  console.log(`${staged ? '候选版本已就绪' : '版本已上线'}: ${build.project} ${describeBuild(build, info)}`);
  const live = publicOrigin(build.liveUrl);
  const preview = publicOrigin(build.versionUrl, build.previewId);
  if (live && !previewOnly) console.log(`项目地址: ${live}`);
  if (preview) console.log(`版本地址: ${preview}`);
  if (isPreviewId(build.previewId)) console.log(previewHint);
}

async function reserveOnly(runtime: Runtime) {
  const state = await ensureReservedBuild(runtime);
  console.log(`已预留构建版本: ${runtime.project} ${describeBuild(state.reservedBuild, state.buildInfo)}`);
}

async function skipCompletedBuild({ reservedBuild: build, previewOnly }: ReleaseState) {
  if (build.status !== 'active' && build.status !== 'uploaded') return false;
  await clearReleaseState();
  console.log(build.project + ' ' + describeBuild(build) + ' 已完成上传，跳过重复上传和策略变更。');
  if (previewOnly) console.log(previewHint);
  return true;
}

async function failPending(runtime: Runtime) {
  let state = await readReleaseState(runtime);
  if (!state?.reservedBuild?.id) {
    const gitlab = collectGitLabContext();
    const github = collectGitHubContext();
    if (!gitlab && (!github.repository || !github.runId)) {
      console.log('没有待回写失败状态的构建记录');
      return;
    }

    console.log('本地发布状态缺失，正在用当前 CI 作业恢复预留记录');
    state = await ensureReservedBuild(runtime);
  } else if (state.previewOnly || (state.buildInfo.gitlab && state.phase !== 'finalize-attempted')) {
    state = await ensureReservedBuild(runtime);
  }

  if (state.phase === 'finalize-attempted' && state.finalizePass === 'off') {
    throw new Error('此版本需要在上线后核对访问策略。已保留 .release-build.json，请重试原 deploy --pass off 命令。');
  }
  if (await skipCompletedBuild(state)) return;
  if (state.phase === 'finalize-attempted') {
    if (!state.finalizePayload) {
      throw new Error('发布状态已进入 finalize-attempted，但缺少 finalize payload；已保留状态文件供人工检查');
    }

    await finalizeBuild(
      runtime,
      state.reservedBuild,
      state.finalizePayload,
    );
    await clearReleaseState();
    console.log(`已确认构建产物: ${runtime.project} ${describeBuild(state.reservedBuild, state.buildInfo)}`);
    return;
  }

  if (!state.reservedBuild.id) {
    console.log('没有待回写失败状态的构建记录');
    return;
  }

  await failBuild(runtime, state.reservedBuild.id, {
    failureReason: process.env.RELEASE_FAILURE_REASON || 'CI 执行失败',
    buildInfo: state.buildInfo,
  });

  await clearReleaseState();
  console.log(`已回写构建失败: ${runtime.project} ${describeBuild(state.reservedBuild, state.buildInfo)}`);
}

async function release(runtime: Runtime, beforeFinalize?: () => Promise<void>) {
  const state = await ensureReservedBuild(runtime);
  if (await skipCompletedBuild(state)) return false;
  runtime.reservedBuild = state.reservedBuild;
  const buildInfo = state.buildInfo;

  if (state.phase === 'finalize-attempted') {
    if (!state.finalizePayload) {
      throw new Error('发布状态已进入 finalize-attempted，但缺少 finalize payload；已保留状态文件供人工检查');
    }

    // Access restrictions were already applied before the first finalize.
    const recoveredBuild = await finalizeBuild(
      runtime,
      state.reservedBuild,
      state.finalizePayload,
    );
    await clearReleaseState();
    printReleaseResult(recoveredBuild, buildInfo, state.previewOnly);
    return recoveredBuild;
  }

  const ossConfig = runtime.ossConfig;
  const publicUrl = requireReservedPublicUrl(runtime.reservedBuild);
  let finalizeAttempted = false;
  let finalizedBuild: ReservedBuild | null = null;

  try {
    logStep('Step 2/4', '执行发布预检');
    if (ossConfig) {
      assertReservedStorageMatches(runtime.reservedBuild, ossConfig);
      await runPreflightChecks(runtime, ossConfig);
    } else {
      await ensureDirExists(runtime.artifactDir);
      await ensureReleaseApiReachable(runtime);
    }

    logStep('Step 3/4', ossConfig ? '上传构建产物到 OSS' : '通过预签名链接上传站点文件');
    const files = await listFiles(runtime.artifactDir);
    validateArtifactOutput(files, !runtime.args.noIndexCheck);
    const metadata = {
      project: runtime.project,
      ...(isPreviewId(runtime.reservedBuild.previewId)
        ? { previewId: runtime.reservedBuild.previewId }
        : { version: runtime.reservedBuild.version, ossPrefix: runtime.reservedBuild.ossPrefix, publicUrl }),
      // Public manifests never need repository names, paths, refs or CI run details.
      buildInfo: { deploySource: buildInfo.deploySource, createdAt: buildInfo.createdAt },
      uploadedAt: new Date().toISOString(),
      files: files.map((file) => file.relativePath),
    };
    console.log(`待上传文件数: ${files.length}`);
    if (ossConfig) {
      console.log(`存储桶: ${ossConfig.bucket}`);
    } else {
      console.log(`存储桶: ${runtime.reservedBuild.ossBucket} (服务端预签名直传)`);
    }

    if (ossConfig) {
      const client = createOssClient(ossConfig);
      await uploadDirectory(client, runtime.reservedBuild.ossPrefix, files);
      await uploadMetadata(client, runtime.reservedBuild.ossPrefix, metadata);
    } else {
      await uploadViaPresignedUrls(runtime, files, metadata);
    }

    await beforeFinalize?.();
    logStep('Step 4/4', '回写发布结果到 Hachime 服务端');
    const finalizePayload = buildFinalizePayload(buildInfo, files.length);
    await writeReleaseState({
      ...state,
      phase: 'finalize-attempted',
      finalizePass: runtime.args.pass ?? '',
      finalizePayload,
    });
    finalizeAttempted = true;
    finalizedBuild = await finalizeBuild(
      runtime,
      runtime.reservedBuild,
      finalizePayload,
    );
  } catch (error) {
    if (finalizeAttempted) throw error;

    if (runtime.reservedBuild?.id) {
      try {
        await failBuild(runtime, runtime.reservedBuild.id, {
          failureReason: error instanceof Error ? error.message : String(error),
          buildInfo,
        });
      } catch (reportError) {
        throw new Error(
          `发布失败，且失败状态回写失败；已保留 .release-build.json 供重试。发布错误: ${formatError(error)}；回写错误: ${formatError(reportError)}`,
          { cause: reportError },
        );
      }
    }

    await clearReleaseState();
    throw error;
  }

  if (!finalizedBuild) {
    throw new Error('发布流程未返回最终构建记录；已保留本地状态供安全重试');
  }

  try {
    await clearReleaseState();
  } catch (error) {
    throw new Error(
      `构建产物已确认，但本地状态文件清理失败；不会回写失败。可删除 .release-build.json 后继续。错误: ${formatError(error)}`,
      { cause: error },
    );
  }

  printReleaseResult(finalizedBuild, buildInfo, state.previewOnly);
  return finalizedBuild;
}

export function buildFinalizePayload(buildInfo: BuildInfo, fileCount: number): ReleaseFinalizePayload {
  return {
    buildInfo: {
      ...buildInfo,
      manifestRequired: true,
      fileCount,
    },
  };
}

function requireReservedPublicUrl(reservedBuild: ReservedBuild) {
  const publicUrl = reservedBuild.publicUrl?.trim().replace(/\/$/, '');
  if (!publicUrl) {
    throw new Error('Hachime 服务端 预留结果缺少服务端生成的 publicUrl，请先升级 Hachime 服务端');
  }

  return publicUrl;
}

export function assertReservedStorageMatches(
  reservedBuild: Pick<ReservedBuild, 'ossBucket' | 'ossRegion'> &
    Partial<Pick<ReservedBuild, 'ossEndpoint'>>,
  ossConfig: Pick<OssConfig, 'bucket' | 'region'> &
    Partial<Pick<OssConfig, 'endpoint' | 'internalEndpoint'>>,
) {
  if (!reservedBuild.ossBucket || !reservedBuild.ossRegion) {
    throw new Error('Hachime 服务端 预留结果缺少 OSS Bucket/Region，请先升级 Hachime 服务端');
  }
  if (reservedBuild.ossBucket !== ossConfig.bucket || reservedBuild.ossRegion !== ossConfig.region) {
    throw new Error(
      `发布存储配置不一致：API 目标为 ${reservedBuild.ossRegion}/${reservedBuild.ossBucket}，Workflow 配置为 ${ossConfig.region}/${ossConfig.bucket}`,
    );
  }

  const reservedEndpoint = validateOssEndpoint(
    reservedBuild.ossEndpoint,
    ossConfig.region,
    'public',
    'API OSS Endpoint',
  );
  const configuredEndpoint = validateOssEndpoint(
    ossConfig.endpoint,
    ossConfig.region,
    'public',
    'OSS_ENDPOINT',
  );
  validateOssEndpoint(
    ossConfig.internalEndpoint,
    ossConfig.region,
    'internal',
    'OSS_INTERNAL_ENDPOINT',
  );

  if (reservedEndpoint && configuredEndpoint && reservedEndpoint !== configuredEndpoint) {
    throw new Error('发布存储配置不一致：OSS_ENDPOINT 与 Hachime 服务端 预留目标不同');
  }
}

function validateOssEndpoint(
  value: string | null | undefined,
  region: string,
  kind: 'public' | 'internal',
  label: string,
) {
  if (!value) return null;
  if (!/^oss-[a-z0-9-]+$/.test(region)) {
    throw new Error(`发布存储配置不安全：${label} 的 OSS Region 格式不合法`);
  }

  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error(`发布存储配置不安全：${label} 必须是完整的 HTTPS URL`);
  }

  const expectedSuffix = kind === 'internal'
    ? `${region}-internal.aliyuncs.com`
    : `${region}.aliyuncs.com`;
  const hostname = endpoint.hostname.toLowerCase();
  const isAllowedHost = hostname === expectedSuffix || hostname.endsWith(`.${expectedSuffix}`);
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.username ||
    endpoint.password ||
    endpoint.port ||
    (endpoint.pathname && endpoint.pathname !== '/') ||
    endpoint.search ||
    endpoint.hash ||
    !isAllowedHost
  ) {
    throw new Error(`发布存储配置不安全：${label} 必须指向当前 Region 的阿里云 OSS HTTPS Endpoint`);
  }

  return `https://${hostname}`;
}

export function validateReservedBuild(value: unknown, expectedProject: string): ReservedBuild {
  if (!value || typeof value !== 'object') {
    throw new Error('Hachime 服务端 返回了无效的预留结果');
  }

  const build = value as Partial<ReservedBuild>;
  const validId = /^[1-9]\d*$/.test(String(build.id)) && Number.isSafeInteger(Number(build.id));
  const version = Number(build.version);
  if (
    !validId ||
    build.project !== expectedProject ||
    (build.previewId != null && !isPreviewId(build.previewId)) ||
    !Number.isSafeInteger(version) ||
    version <= 0 ||
    build.ossPrefix !== 'fe-build/' + expectedProject + '/' + version + '/' ||
    typeof build.publicUrl !== 'string' ||
    !build.publicUrl ||
    typeof build.ossBucket !== 'string' ||
    !build.ossBucket ||
    typeof build.ossRegion !== 'string' ||
    !build.ossRegion
  ) {
    throw new Error('Hachime 服务端 预留结果缺少必要字段或与当前项目不匹配');
  }

  return build as ReservedBuild;
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isStagedPreview(build: ReservedBuild) {
  return build.activationModeSnapshot === 'stage' && isPreviewId(build.previewId);
}

async function ensureReservedBuild(runtime: Runtime) {
  const existingState = await readReleaseState(runtime);
  const preview = existingState?.previewOnly ?? runtime.args.preview ?? false;
  if (preview && runtime.reservedBuild && !existingState) {
    throw new Error('构建期间丢失了 .release-build.json，已停止上传。请在控制台核对预览版本。');
  }
  // A runner may restore a stale reservation after a different attempt finished.
  // Recheck the server before uploading, including with direct OSS credentials.
  // A preview must also recheck the mode and identity before retrying finalize.
  if (existingState && !preview && (runtime.reservedBuild || existingState.phase === 'finalize-attempted')) {
    runtime.reservedBuild = existingState.reservedBuild;
    return existingState;
  }

  const buildInfo = existingState && !existingState.buildInfo.gitlab
    ? existingState.buildInfo : await collectBuildInfo(runtime);
  // Keep the CI key stable. Changing intent on a retry must conflict instead of
  // creating a second, potentially live, release.
  const requestKey = existingState?.requestKey || createReleaseRequestKey(buildInfo);
  const confirmedPreview = preview ? runtime.reservedBuild : null;
  if (!confirmedPreview) logStep('Step 1/4', preview ? '核对预览版本' : '预留构建版本');
  const reserved = confirmedPreview ?? await reserveBuild(runtime, buildInfo, requestKey, {
    preview, expectedPreviewId: preview ? existingState?.reservedBuild.previewId : undefined,
  });
  if (existingState && (String(existingState.reservedBuild.id) !== String(reserved.id) ||
      Number(existingState.reservedBuild.version) !== Number(reserved.version) ||
      (existingState.reservedBuild.previewId && existingState.reservedBuild.previewId !== reserved.previewId))) {
    throw new Error('服务端返回的版本与 .release-build.json 不符，已停止发布，请核对项目版本。');
  }
  if (reserved.status === 'failed') {
    if (existingState) await clearReleaseState();
    throw new Error(runtime.project + ' ' + describeBuild(reserved) + ' 已标记失败，请修复后启动新流水线。');
  }
  if ((preview || buildInfo.gitlab || reserved.status !== undefined) &&
      !['pending', 'active', 'uploaded'].includes(reserved.status || '')) {
    throw new Error('无法确认服务端返回的构建状态，请核对版本后再发布。');
  }
  runtime.reservedBuild = reserved;
  if (existingState?.phase === 'finalize-attempted') return { ...existingState, reservedBuild: reserved };

  const state: ReleaseState = {
    ...(preview && { previewOnly: true }),
    apiBaseUrl: runtime.releaseApiBaseUrl,
    requestKey,
    project: runtime.project,
    reservedBuild: runtime.reservedBuild,
    buildInfo,
    phase: 'reserved',
  };
  await writeReleaseState(state);
  return state;
}

function artifactDirectoryLabel(directory: string) {
  const relative = path.relative(process.cwd(), directory);
  // A relative path to a sibling workspace may include the user's home directory.
  // On Windows, crossing drives can also return an absolute path.
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) {
    return path.basename(directory) || '.';
  }
  return relative || '.';
}

async function collectBuildInfo(runtime: Runtime): Promise<BuildInfo> {
  const gitlab = collectGitLabContext();
  const source = gitlab ? null : resolveSourceMetadata();
  const github = collectGitHubContext(gitlab ? {} : process.env);
  const gitBranch = gitlab?.ref ?? source?.ref ?? await safeGit(['rev-parse', '--abbrev-ref', 'HEAD']);
  const gitCommit = gitlab?.sha ?? source?.sha ?? await safeGit(['rev-parse', 'HEAD']);
  const ref = source?.ref ?? github.ref;
  const fromCI = gitlab ? process.env.CI_COMMIT_TAG : ref?.startsWith('refs/tags/') ? ref.slice(10) : null;
  const explicit = readEnvValue(process.env, 'GIT_TAG');
  if (explicit && !safeTag(explicit)) throw new Error('HACHIME_GIT_TAG 请使用 1 到 48 位字母、数字或 . _ + / -，以字母或数字开头。');
  const gitTag = explicit || fromCI || (!gitlab && !source && !github.runId
    ? await safeGit(['describe', '--tags', '--exact-match', 'HEAD']) : null);
  const deploySource: DeploySource = gitlab ? 'gitlab'
    : source || (github.repository && github.runId) ? 'github' : 'cli';

  return {
    project: runtime.project,
    artifactDir: artifactDirectoryLabel(runtime.artifactDir),
    nodeVersion: process.version,
    createdAt: new Date().toISOString(),
    gitBranch,
    gitCommit,
    ...(safeTag(gitTag) ? { gitTag } : {}),
    deploySource,
    ...(source ? { sourceRepository: source.repository } : {}),
    ...(gitlab ? { gitlab } : {}),
    github,
  };
}

async function reserveBuild(
  runtime: Runtime, buildInfo: BuildInfo, requestKey: string,
  { preview, expectedPreviewId }: { preview: boolean; expectedPreviewId?: string | null },
) {
  const endpoint = preview ? '/releases/builds/reserve-preview' : '/releases/builds/reserve';
  const response = await requestJson(runtime, endpoint, {
    method: 'POST',
    body: JSON.stringify({
      project: runtime.project,
      requestKey,
      // Recovery must never allocate a replacement after project deletion.
      expectedPreviewId,
      buildInfo: { ...buildInfo, manifestRequired: true },
    }),
  });

  const build = validateReservedBuild(response.data, runtime.project);
  if (preview && !isStagedPreview(build)) {
    throw new Error('网关未确认本次仅预览，已停止上传。请核对网关版本和项目记录。');
  }
  return build;
}

// Accept canonical decimal strings without coercing receipt fields.
function matchesPositiveInteger(value: unknown, expected: string | number) {
  const n = Number(expected);
  return Number.isSafeInteger(n) && n > 0 &&
    (expected === n || expected === String(n)) &&
    (value === n || value === String(n));
}

class ArtifactMismatchError extends Error {}

async function finalizeBuild(runtime: Runtime, reserved: ReservedBuild, payload: object) {
  try {
    const response = await requestJson(runtime, '/releases/builds/' + reserved.id + '/finalize', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const result = response.data as ReservedBuild | null;
    if (!result || result.project !== runtime.project ||
        !matchesPositiveInteger(result.id, reserved.id) ||
        !matchesPositiveInteger(result.version, reserved.version) ||
        (isPreviewId(reserved.previewId) && result.previewId !== reserved.previewId) ||
        !(result.status === 'active' && result.isCurrent === true ||
          result.status === 'uploaded' && result.isCurrent === false)) {
      throw new Error('服务端未返回对应版本的有效发布状态。');
    }
    return result;
  } catch (error) {
    if (error instanceof ArtifactMismatchError) {
      const state = await readReleaseState(runtime);
      if (state && String(state.reservedBuild.id) === String(reserved.id) &&
          state.reservedBuild.previewId === reserved.previewId && state.phase === 'finalize-attempted') {
        await writeReleaseState({ ...state, phase: 'reserved', finalizePass: undefined, finalizePayload: undefined });
        throw new Error(error.message + ' 请检查产物后在原目录执行同一命令重新上传。');
      }
    }
    throw new Error(
      runtime.project + ' ' + describeBuild(reserved) + ' 的发布结果尚未确认。' + formatError(error) +
      ' 已保留 .release-build.json，请在原目录重新执行相同命令，只会确认该版本，不会重复上传。',
      { cause: error },
    );
  }
}

async function failBuild(runtime: Runtime, id: string | number, payload: object) {
  await requestJson(runtime, `/releases/builds/${id}/fail`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

async function requestPresignedUploadUrls(
  runtime: Runtime,
  buildId: string | number,
  files: Array<{ path: string; contentType: string; cacheControl: string }>,
): Promise<PresignedUploadBatch> {
  const response = await requestJson(runtime, `/releases/builds/${buildId}/upload-urls`, {
    method: 'POST',
    body: JSON.stringify({ files }),
  });

  const data = response.data as PresignedUploadBatch | null;
  const reserved = runtime.reservedBuild;
  if (!data || !reserved || String(data.buildId) !== String(buildId) || data.project !== runtime.project ||
      Number(data.version) !== Number(reserved.version) || data.ossPrefix !== reserved.ossPrefix) {
    throw new Error('上传地址与当前项目或版本不匹配，已停止上传。');
  }
  if (!Array.isArray(data.urls) || data.urls.length !== files.length ||
      data.urls.some(item => !item?.path || item.objectKey !== reserved.ossPrefix + item.path)) {
    throw new Error('上传地址与本批文件不匹配，已停止上传。');
  }

  return data;
}

async function putPresignedFile(item: PresignedUploadItem, body: Buffer) {
  const retries = Math.max(1, readPositiveInteger(readEnvValue(process.env, 'API_RETRIES'), DEFAULT_MOFU_API_RETRIES));
  const timeoutMs = Math.max(5000, readPositiveInteger(process.env.OSS_TIMEOUT_MS, DEFAULT_OSS_TIMEOUT_MS));

  let lastError: unknown;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(item.url, {
        method: 'PUT',
        redirect: 'error',
        headers: item.headers,
        body: new Uint8Array(body),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (response.ok) {
        return;
      }
      // Storage providers can echo signed URLs and request headers in errors.
      await response.body?.cancel().catch(() => undefined);
      const hint = response.status === 413 ? ' 请检查单文件大小限制。' : '';
      const err = new Error('上传 ' + item.path + ' 失败，HTTP ' + response.status + '。' + hint);
      if (response.status >= 500 && attempt < retries) {
        lastError = err;
        await sleep(attempt * 1000);
        continue;
      }
      throw err;
    } catch (error) {
      clearTimeout(timeout);
      lastError = error;
      if (attempt < retries && isRetryableFetchError(error)) {
        await sleep(attempt * 1000);
        continue;
      }
      throw error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`上传 ${item.path} 失败`);
}

async function uploadViaPresignedUrls(
  runtime: Runtime,
  files: Array<{ absolutePath: string; relativePath: string }>,
  metadata: object,
) {
  const buildId = runtime.reservedBuild?.id;
  if (!buildId) {
    throw new Error('缺少构建预留 ID，无法申请预签名上传链接');
  }

  const metaBuffer = Buffer.from(JSON.stringify(metadata, null, 2));
  type UploadJob = {
    path: string;
    contentType: string;
    cacheControl: string;
    readBody: () => Promise<Buffer>;
  };

  const jobs: UploadJob[] = [
    ...files.map((file) => {
      const headers = buildHeaders(file.relativePath);
      return {
        path: file.relativePath,
        contentType: headers['Content-Type'],
        cacheControl: headers['Cache-Control'],
        readBody: () => fs.readFile(file.absolutePath),
      };
    }),
    {
      path: 'meta.json',
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store',
      readBody: async () => metaBuffer,
    },
  ];

  // Issue URLs immediately before each batch so later uploads do not wait on expiring links.
  for (let offset = 0; offset < jobs.length; offset += PRESIGN_BATCH_SIZE) {
    const batchJobs = jobs.slice(offset, offset + PRESIGN_BATCH_SIZE);
    const batchResult = await requestPresignedUploadUrls(
      runtime,
      buildId,
      batchJobs.map((job) => ({
        path: job.path,
        contentType: job.contentType,
        cacheControl: job.cacheControl,
      })),
    );
    const byPath = new Map(batchResult.urls.map((item) => [item.path, item]));
    const pairs = batchJobs.map(job => {
      const item = byPath.get(job.path);
      if (!item) throw new Error('预签名结果缺少文件 ' + job.path);
      return { job, item };
    });
    // Do not send /fail until the active PUT requests have settled. Once a
    // worker fails, leave all as-yet unstarted jobs untouched.
    let cursor = 0;
    let stopped = false;
    const workers = Array.from({ length: Math.min(PRESIGN_UPLOAD_CONCURRENCY, pairs.length) }, async () => {
      while (!stopped && cursor < pairs.length) {
        const { item, job } = pairs[cursor++];
        try {
          await putPresignedFile(item, await job.readBody());
          console.log('已上传 ' + item.path);
        } catch (error) {
          stopped = true;
          throw error;
        }
      }
    });
    const failure = (await Promise.allSettled(workers)).find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

async function requestAdminJson<T>(
  apiBaseUrl: string,
  adminToken: string,
  endpoint: string,
  init: RequestInit = {},
): Promise<T> {
  const targetUrl = `${apiBaseUrl.replace(/\/+$/, '')}${endpoint}`;
  const writing = !!init.method && init.method !== 'GET';
  const uncertain = '操作结果尚未确认，请先核对当前状态，避免重复提交。';
  const response = await fetchWithRetry(targetUrl, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      Authorization: 'Bearer ' + adminToken,
    },
  }, !writing).catch(error => {
    if (writing) throw new AdminRequestError(0, formatError(error) + ' ' + uncertain);
    throw error;
  });

  const payload = await response.json().catch(() => null) as { code?: number; message?: string; data?: T } | null;
  if (!response.ok || payload?.code !== 0) {
    const detail = formatApiFailure(response, payload, '管理员');
    const unknown = writing && (response.status >= 500 || response.ok && !payload);
    throw new AdminRequestError(response.status, detail + (unknown ? ' ' + uncertain : ''));
  }

  return payload.data as T;
}

async function requestJson(runtime: Runtime, url: string, init: RequestInit) {
  const targetUrl = `${runtime.releaseApiBaseUrl}${url}`;
  const requestHeaders = {
    ...(init.headers as Record<string, string> | undefined),
    'Content-Type': 'application/json',
    Authorization: `Bearer ${runtime.releaseToken}`,
  };
  const response = await fetchWithRetry(targetUrl, {
    ...init,
    headers: requestHeaders,
  });

  const payload = (await response.json().catch(() => null)) as
    | { code?: number; message?: string; data?: unknown }
    | null;

  if (!response.ok || payload?.code !== 0) {
    if (url.endsWith('/reserve-preview') && response.status === 404) {
      throw new Error('网关不支持本次仅预览，未上传文件。请升级网关并核对 API 地址。');
    }
    const message = formatApiFailure(response, payload, '发布');
    if (response.status === 409 && payload?.code === 409 && url.endsWith('/finalize') &&
        (payload.data as { reason?: unknown } | null)?.reason === 'artifact_mismatch') {
      throw new ArtifactMismatchError(message);
    }
    throw new Error(message);
  }

  return payload;
}

function formatApiFailure(response: Response, payload: { message?: string } | null, role: string) {
  const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
  const status = response.status;
  if (status === 401 || status === 403) {
    return 'HTTP ' + status + '，请检查当前实例的' + role + '密钥，或重新运行 hachime login。';
  }
  if (response.ok && !message) {
    return '服务端返回了无法识别的数据，请检查 --api 是否指向 Hachime 的 /api/v1。';
  }
  return 'HTTP ' + status + '，' + (message || (status === 429 ? '请求过于频繁，请稍后重试。' : '请求失败，请检查服务状态。'));
}

async function runPreflightChecks(runtime: Runtime, ossConfig: OssConfig) {
  await ensureDirExists(runtime.artifactDir);
  await ensureReleaseApiReachable(runtime);
  await ensureOssWritable(runtime, ossConfig);
}

async function ensureReleaseApiReachable(runtime: Runtime) {
  const response = await fetchWithRetry(resolveReadinessUrl(runtime.releaseApiBaseUrl));

  if (!response.ok) {
    throw new Error(`发布预检失败: Hachime 服务端 健康检查异常 (${response.status})`);
  }
}

async function fetchWithRetry(url: string, init: RequestInit = {}, allowRetry = true) {
  const retries = Math.max(1, readPositiveInteger(readEnvValue(process.env, 'API_RETRIES'), DEFAULT_MOFU_API_RETRIES));
  const timeoutMs = Math.max(1000, readPositiveInteger(readEnvValue(process.env, 'API_TIMEOUT_MS'), DEFAULT_MOFU_API_TIMEOUT_MS));

  let lastError: unknown;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      // Keep the deadline active through body consumption. Never forward a
      // bearer token if the configured endpoint responds with a redirect.
      return await fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastError = error;

      const shouldRetry = allowRetry && attempt < retries && isRetryableFetchError(error);
      if (!shouldRetry) {
        throw new Error(buildFetchErrorMessage(url, timeoutMs, error));
      }

      const delayMs = attempt * 1500;
      console.warn(
        `连接 Hachime 失败，${delayMs}ms 后重试 (${attempt}/${retries}): ${buildFetchErrorReason(error)}`,
      );
      await sleep(delayMs);
    }
  }

  throw new Error(buildFetchErrorMessage(url, timeoutMs, lastError));
}

function readPositiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number.parseInt(value || '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
}

export function isRetryableFetchError(error: unknown) {
  const code = getFetchErrorCode(error);
  return error instanceof DOMException ||
    (error instanceof Error && error.name === 'AbortError') ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED';
}

function getFetchErrorCode(error: unknown) {
  if (error && typeof error === 'object') {
    const code = Reflect.get(error, 'code');
    if (typeof code === 'string') {
      return code;
    }

    const cause = Reflect.get(error, 'cause');
    if (cause && typeof cause === 'object') {
      const causeCode = Reflect.get(cause, 'code');
      if (typeof causeCode === 'string') {
        return causeCode;
      }
    }
  }

  return '';
}

function buildFetchErrorReason(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function buildFetchErrorMessage(targetUrl: string, timeoutMs: number, error: unknown) {
  const url = new URL(targetUrl).origin;
  const code = getFetchErrorCode(error);
  const reason = buildFetchErrorReason(error);

  if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT' || error instanceof DOMException) {
    return '请求超时（' + timeoutMs + ' ms），请检查 ' + url + ' 的网络连接，必要时增大 HACHIME_API_TIMEOUT_MS。';
  }
  return '无法连接 ' + url + '，请检查服务状态和 --api 地址。' + (code || reason);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureOssWritable(runtime: Runtime, ossConfig: OssConfig) {
  const client = createOssClient(ossConfig);
  const ossPrefix = runtime.reservedBuild?.ossPrefix;
  if (!ossPrefix) {
    throw new Error('发布预检失败: 预留结果缺少 OSS 前缀');
  }
  const probeKey = `${ossPrefix}__release_probe/${Date.now()}.txt`;

  try {
    await client.put(probeKey, Buffer.from('ok'));
    await client.delete(probeKey);
  } catch (error) {
    throw new Error(
      `发布预检失败: OSS 不可写 (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

function createOssClient(ossConfig: OssConfig) {
  return new OSS({
    region: ossConfig.region,
    accessKeyId: ossConfig.accessKeyId,
    accessKeySecret: ossConfig.accessKeySecret,
    bucket: ossConfig.bucket,
    endpoint: ossConfig.internalEndpoint || ossConfig.endpoint || undefined,
    timeout: ossConfig.timeout,
  });
}

async function ensureDirExists(targetDir: string) {
  const stats = await fs.stat(targetDir).catch(() => null);
  if (!stats?.isDirectory()) {
    throw new Error(`找不到构建目录 ${targetDir}。请先执行构建，或使用 hachime deploy --build，并通过 --dir 指定实际产物目录。`);
  }
}

async function listFiles(rootDir: string, currentDir = rootDir): Promise<Array<{ absolutePath: string; relativePath: string }>> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  const files: Array<{ absolutePath: string; relativePath: string }> = [];

  for (const entry of entries) {
    // Deploying a directory containing index.html must not publish workstation state.
    if (entry.name === 'node_modules' || (entry.name.startsWith('.') && entry.name !== '.well-known') ||
        entry.isSymbolicLink()) continue;
    const absolutePath = path.join(currentDir, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await listFiles(rootDir, absolutePath)));
      continue;
    }

    if (!entry.isFile()) continue;
    const relativePath = path.relative(rootDir, absolutePath).split(path.sep).join('/');
    if (relativePath === 'meta.json') throw new Error('根目录 meta.json 由 Hachime 生成，请先更名');
    files.push({ absolutePath, relativePath });
  }

  return files;
}

async function uploadDirectory(
  client: OSS,
  ossPrefix: string,
  files: Array<{ absolutePath: string; relativePath: string }>,
) {
  for (const file of files) {
    const objectKey = `${ossPrefix}${file.relativePath}`;
    await client.put(objectKey, file.absolutePath, {
      headers: buildHeaders(file.relativePath),
    });
    console.log(`已上传 ${file.relativePath}`);
  }
}

async function uploadMetadata(client: OSS, ossPrefix: string, metadata: object) {
  const body = Buffer.from(JSON.stringify(metadata, null, 2));
  await client.put(`${ossPrefix}meta.json`, body, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function buildHeaders(relativePath: string) {
  const contentType = detectContentType(relativePath);
  const isEntryFile = relativePath === 'index.html' || relativePath.endsWith('.json');

  return {
    'Content-Type': contentType,
    'Cache-Control': isEntryFile ? 'no-store' : 'public, max-age=31536000, immutable',
  };
}

function detectContentType(filePath: string) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.mjs') || filePath.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (filePath.endsWith('.wasm')) return 'application/wasm';
  if (filePath.endsWith('.woff2')) return 'font/woff2';
  if (filePath.endsWith('.webmanifest')) return 'application/manifest+json';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  if (filePath.toLowerCase().endsWith('.xml')) return 'application/xml';
  if (filePath.endsWith('.svg')) return 'image/svg+xml';
  if (filePath.endsWith('.png')) return 'image/png';
  if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) return 'image/jpeg';
  if (/\.avif$/i.test(filePath)) return 'image/avif';
  if (/\.webm$/i.test(filePath)) return 'video/webm';
  if (/\.weba$/i.test(filePath)) return 'audio/webm';
  if (filePath.endsWith('.webp')) return 'image/webp';
  if (filePath.toLowerCase().endsWith('.m4a')) return 'audio/mp4';
  if (filePath.toLowerCase().endsWith('.mp4')) return 'video/mp4';
  if (filePath.endsWith('.ico')) return 'image/x-icon';
  if (filePath.endsWith('.txt')) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

async function safeGit(args: string[]) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: process.cwd(),
      env: childEnvironment(),
    });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function readReleaseState(runtime: Runtime) {
  let raw: string;
  try {
    raw = await fs.readFile(getReleaseStateFile(), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('无法读取 .release-build.json，请检查当前目录权限。');
  }

  let state: ReleaseState;
  try {
    state = JSON.parse(raw) as ReleaseState;
    const build = state.reservedBuild;
    if (!build || !Number.isSafeInteger(Number(build.id)) || Number(build.id) < 1 ||
        !Number.isSafeInteger(Number(build.version)) || Number(build.version) < 1 ||
        !state.buildInfo || (state.phase && !['reserved', 'finalize-attempted'].includes(state.phase))) {
      throw new Error();
    }
  } catch {
    throw new Error('无法识别 .release-build.json。请先在控制台核对构建状态，保留文件以便恢复。');
  }
  if (state.reservedBuild.project !== runtime.project || state.project !== runtime.project ||
      (state.apiBaseUrl && state.apiBaseUrl !== runtime.releaseApiBaseUrl)) {
    throw new Error('当前目录有其他项目或实例未完成的发布，请先核对 .release-build.json');
  }
  if (runtime.args.command !== 'fail-pending' && state.previewOnly !== runtime.args.preview) {
    throw new Error('本次 --preview 选项与 .release-build.json 不一致，请在原目录重新执行原命令。');
  }
  if ((runtime.args.command === 'deploy' || runtime.args.command === 'release') && state.phase === 'finalize-attempted') {
    // A retry confirms an existing upload. Never replay or silently change its policy.
    if (state.finalizePass === undefined && runtime.args.pass) {
      throw new Error('旧版 .release-build.json 未记录 --pass。请先核对访问策略并设置所需保护，再不带 --pass 重试。仅在核实目标版本上线后单独解除保护。');
    }
    if (state.finalizePass !== undefined && state.finalizePass !== (runtime.args.pass ?? '')) {
      throw new Error('本次 --pass 选项与 .release-build.json 不一致，请在原目录重新执行原命令。');
    }
  }
  if (state.previewOnly && (!state.apiBaseUrl || !state.requestKey || !isStagedPreview(state.reservedBuild))) {
    throw new Error('无法确认 .release-build.json 中的预览版本，请在控制台核对。');
  }
  const gitlab = collectGitLabContext();
  if ((gitlab || state.buildInfo.gitlab) && (!gitlab || !state.buildInfo.gitlab ||
      state.requestKey !== gitLabRequestKey(gitlab, runtime.project))) {
    throw new Error('.release-build.json 不属于当前 GitLab 作业，请在原流水线重试，或使用独立工作目录。');
  }
  return state;
}

async function writeReleaseState(state: ReleaseState) {
  // Keep the previous recovery record intact until the replacement is complete.
  const target = getReleaseStateFile();
  const temp = await fs.mkdtemp(target + '.');
  try {
    const file = path.join(temp, 'state');
    await fs.writeFile(file, JSON.stringify(state, null, 2), { mode: 0o600, flush: true });
    await fs.rename(file, target);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}

async function clearReleaseState() {
  await fs.rm(getReleaseStateFile(), { force: true });
}

function logStep(step: string, message: string) {
  console.log(`\n=== ${step} ${message} ===`);
}
