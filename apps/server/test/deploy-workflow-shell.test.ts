import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(resolve(process.cwd(), 'test/fixtures/workflows/deploy.yml'), 'utf8');
const promoteWorkflow = readFileSync(
  resolve(process.cwd(), 'test/fixtures/workflows/promote-release.yml'),
  'utf8',
);

function extractShellFunction(name: string): string {
  const pattern = new RegExp(`^ {12}${name}\\(\\) \\{\\n[\\s\\S]*?^ {12}\\}`, 'm');
  const match = workflow.match(pattern);
  if (!match) {
    throw new Error(`Unable to find ${name} in deploy workflow`);
  }

  return match[0]
    .split('\n')
    .map((line) => line.replace(/^ {12}/, ''))
    .join('\n');
}

const waitForReady = extractShellFunction('wait_for_ready');
const runActivationSmoke = extractShellFunction('run_activation_smoke');
const runReleaseMigrations = extractShellFunction('run_release_migrations');
const waitForOldProcessExit = extractShellFunction('wait_for_old_process_exit');
const quiesceOldProcess = extractShellFunction('quiesce_old_process');
const waitForRollbackReady = extractShellFunction('wait_for_rollback_ready');
const rollback = extractShellFunction('rollback');

type HealthSimulation = {
  readyz: boolean;
  health: boolean;
  overview: boolean;
  adminSession?: boolean;
  adminAuthEnabled?: boolean;
  adminAuthValue?: string;
  serverRequiresAdminAuth?: boolean;
  reportedAdminAuthRequired?: boolean | 'missing';
  adminSessionPayload?: string;
  releaseAuthTransportOk?: boolean;
  requestKeyCheck?: boolean;
  requestKeyArtifact?: MigrationArtifactState;
  projectReleasePolicyCheck?: boolean;
  projectReleasePolicyArtifact?: MigrationArtifactState;
  analyticsEnabled?: boolean;
  analyticsEnabledValue?: string;
  analyticsReadiness?: boolean;
  analyticsCheck?: boolean;
  analyticsArtifact?: MigrationArtifactState;
};

type MigrationArtifactState = 'file' | 'missing' | 'symlink';
type MigrationStep = 'request-key:--check' | 'project-release-policy:--check' | 'analytics:--check';

const requestKeyMigration = 'migrate-release-request-key.js';
const projectReleasePolicyMigration = 'migrate-project-release-policy.js';
const analyticsMigration = 'migrate-analytics.js';

function createMigrationArtifact(
  migrationDir: string,
  fileName: string,
  state: MigrationArtifactState = 'file',
) {
  if (state === 'missing') {
    return;
  }

  const artifactPath = join(migrationDir, fileName);
  if (state === 'symlink') {
    const targetPath = join(migrationDir, `${fileName}.target`);
    writeFileSync(targetPath, '');
    symlinkSync(targetPath, artifactPath);
    return;
  }

  writeFileSync(artifactPath, '');
}

function simulate(
  functionName:
    | 'wait_for_ready'
    | 'run_activation_smoke'
    | 'run_release_migrations'
    | 'wait_for_rollback_ready',
  health: HealthSimulation,
) {
  const adminToken = 'smoke-test-admin-token-that-must-not-be-logged';
  const configuredAdminAuthEnabled = health.adminAuthValue === undefined
    ? (health.adminAuthEnabled ?? false)
    : !['false', '0'].includes(health.adminAuthValue);
  const serverRequiresAdminAuth = health.serverRequiresAdminAuth
    ?? configuredAdminAuthEnabled;
  const reportedAdminAuthRequired = health.reportedAdminAuthRequired
    ?? serverRequiresAdminAuth;
  const temporaryReleaseDir = mkdtempSync(join(tmpdir(), 'mofu-api-deploy-shell-'));
  const migrationDir = join(temporaryReleaseDir, 'dist', 'scripts');
  mkdirSync(migrationDir, { recursive: true });
  createMigrationArtifact(migrationDir, requestKeyMigration, health.requestKeyArtifact);
  createMigrationArtifact(migrationDir, analyticsMigration, health.analyticsArtifact);
  createMigrationArtifact(
    migrationDir,
    projectReleasePolicyMigration,
    health.projectReleasePolicyArtifact,
  );

  const script = `
set -u

release_dir="$SIMULATE_RELEASE_DIR"

curl() {
  url="\${!#}"
  authorization_header=""
  previous_argument=""
  for argument in "$@"; do
    if [ "$previous_argument" = "--header" ] || [ "$previous_argument" = "-H" ]; then
      authorization_header="$argument"
    fi
    previous_argument="$argument"
  done

  case "$url" in
    */readyz)
      printf 'readyz\\n' >&2
      [ "$SIMULATE_READYZ" = "true" ]
      ;;
    */health)
      printf 'health\\n' >&2
      [ "$SIMULATE_HEALTH" = "true" ]
      ;;
    */api/v1/admin/session)
      printf 'admin-session\\n' >&2
      if [ "$SIMULATE_SERVER_REQUIRES_ADMIN_AUTH" = "true" ] \
        && [ "$authorization_header" != "Authorization: Bearer $EXPECTED_ADMIN_TOKEN" ]; then
        printf '401'
        return 0
      fi
      [ "$SIMULATE_ADMIN_SESSION" = "true" ] || return 65
      if [ "$SIMULATE_ADMIN_SESSION_PAYLOAD" != "__default__" ]; then
        printf '%s' "$SIMULATE_ADMIN_SESSION_PAYLOAD"
      elif [ "$SIMULATE_REPORTED_ADMIN_AUTH_REQUIRED" = "missing" ]; then
        printf '{"code":0,"data":{"authenticated":true}}'
      else
        printf '{"code":0,"data":{"authenticated":true,"authRequired":%s}}' \
          "$SIMULATE_REPORTED_ADMIN_AUTH_REQUIRED"
      fi
      ;;
    */api/v1/releases/projects/overview)
      printf 'overview\\n' >&2
      if [ "$SIMULATE_SERVER_REQUIRES_ADMIN_AUTH" = "true" ] \
        && [ "$authorization_header" != "Authorization: Bearer $EXPECTED_ADMIN_TOKEN" ]; then
        return 65
      fi
      [ "$SIMULATE_OVERVIEW" = "true" ]
      ;;
    */api/v1/releases/builds/reserve)
      printf 'release-auth\\n' >&2
      printf '401'
      [ "$SIMULATE_RELEASE_AUTH_TRANSPORT_OK" = "true" ]
      ;;
    */api/v1/script-library)
      if [ "$SIMULATE_SERVER_REQUIRES_ADMIN_AUTH" = "true" ] \
        && [ "$authorization_header" != "Authorization: Bearer $EXPECTED_ADMIN_TOKEN" ]; then
        return 65
      fi
      printf '{"code":0,"data":[{"id":1,"name":"Clarity","category":"监控"}]}'
      ;;
    *)
      printf 'unexpected:%s\\n' "$url" >&2
      return 64
      ;;
  esac
}

node() {
  script_path="$1"
  migration_mode="\${2:-}"
  case "$script_path" in
    "$SIMULATE_RELEASE_DIR/dist/scripts/check-analytics-readiness.js")
      printf 'analytics-readiness\\n' >&2
      [ "$SIMULATE_ANALYTICS_READINESS" = "true" ]
      return $?
      ;;
    "$SIMULATE_RELEASE_DIR/dist/scripts/migrate-release-request-key.js")
      migration_name="request-key"
      migration_check="$SIMULATE_REQUEST_KEY_CHECK"
      ;;
    "$SIMULATE_RELEASE_DIR/dist/scripts/migrate-project-release-policy.js")
      migration_name="project-release-policy"
      migration_check="$SIMULATE_PROJECT_RELEASE_POLICY_CHECK"
      ;;
    "$SIMULATE_RELEASE_DIR/dist/scripts/migrate-analytics.js")
      migration_name="analytics"
      migration_check="$SIMULATE_ANALYTICS_CHECK"
      ;;
    *) return 64 ;;
  esac
  printf 'migration:%s:%s\\n' "$migration_name" "$migration_mode" >&2
  [ "$migration_mode" = "--check" ] || return 64
  [ "$migration_check" = "true" ]
}

sleep() { :; }

${waitForReady}

${runActivationSmoke}

${runReleaseMigrations}

${waitForRollbackReady}

if ${functionName}; then
  exit 0
fi
exit 42
`;

  try {
    return spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PORT: '2003',
        MOFU_ADMIN_TOKEN: adminToken,
        MOFU_ADMIN_AUTH_ENABLED: health.adminAuthValue
          ?? String(health.adminAuthEnabled ?? false),
        EXPECTED_ADMIN_TOKEN: adminToken,
        SIMULATE_RELEASE_DIR: temporaryReleaseDir,
        SIMULATE_READYZ: String(health.readyz),
        SIMULATE_HEALTH: String(health.health),
        SIMULATE_ADMIN_SESSION: String(health.adminSession ?? true),
        SIMULATE_OVERVIEW: String(health.overview),
        SIMULATE_RELEASE_AUTH_TRANSPORT_OK: String(health.releaseAuthTransportOk ?? true),
        SIMULATE_SERVER_REQUIRES_ADMIN_AUTH: String(
          functionName === 'run_activation_smoke' && serverRequiresAdminAuth,
        ),
        SIMULATE_REPORTED_ADMIN_AUTH_REQUIRED: reportedAdminAuthRequired === 'missing'
          ? 'missing'
          : String(reportedAdminAuthRequired),
        SIMULATE_ADMIN_SESSION_PAYLOAD: health.adminSessionPayload ?? '__default__',
        SIMULATE_REQUEST_KEY_CHECK: String(health.requestKeyCheck ?? true),
        ANALYTICS_ENABLED: health.analyticsEnabledValue ?? String(health.analyticsEnabled ?? false),
        SIMULATE_ANALYTICS_READINESS: String(health.analyticsReadiness ?? true),
        SIMULATE_ANALYTICS_CHECK: String(health.analyticsCheck ?? true),
        SIMULATE_PROJECT_RELEASE_POLICY_CHECK: String(
          health.projectReleasePolicyCheck ?? true,
        ),
      },
    });
  } finally {
    rmSync(temporaryReleaseDir, { recursive: true, force: true });
  }
}

function trace(result: ReturnType<typeof simulate>) {
  return result.stderr.trim().split('\n').filter(Boolean);
}

function simulateQuiescedFailure({
  switchStarted = false,
  failureStep = '',
  requestKeyArtifact = 'file',
  projectReleasePolicyArtifact = 'file',
  analyticsEnabled = false,
  analyticsArtifact = 'file',
}: {
  switchStarted?: boolean;
  failureStep?: MigrationStep | '';
  requestKeyArtifact?: MigrationArtifactState;
  projectReleasePolicyArtifact?: MigrationArtifactState;
  analyticsEnabled?: boolean;
  analyticsArtifact?: MigrationArtifactState;
} = {}) {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'mofu-api-quiesce-shell-'));
  const previousTarget = join(temporaryRoot, switchStarted ? 'legacy-release' : 'mofu-api');
  const releaseDir = join(temporaryRoot, 'new-release');
  mkdirSync(previousTarget, { recursive: true });
  writeFileSync(join(previousTarget, '.deploy-env'), '');
  const migrationDir = join(releaseDir, 'dist', 'scripts');
  mkdirSync(migrationDir, { recursive: true });
  createMigrationArtifact(migrationDir, requestKeyMigration, requestKeyArtifact);
  createMigrationArtifact(migrationDir, analyticsMigration, analyticsArtifact);
  createMigrationArtifact(
    migrationDir,
    projectReleasePolicyMigration,
    projectReleasePolicyArtifact,
  );

  const script = `
set -eu

release_dir="$SIMULATE_RELEASE_DIR"
previous_target="$SIMULATE_PREVIOUS_TARGET"
live_path="$SIMULATE_LIVE_PATH"
temp_link="$SIMULATE_TEMP_LINK"
pm2_snapshot=""
managed_env_names=""
old_process_stopped=true
switch_started="$SIMULATE_SWITCH_STARTED"

point_live_to() {
  printf 'point:%s\\n' "$1" >&2
}

load_release_environment() {
  printf 'load:%s\\n' "$1" >&2
  [ "$1" = "$previous_target/.deploy-env" ]
}

wait_for_rollback_ready() {
  printf 'rollback-health\\n' >&2
  return 0
}

pm2() {
  command="$1"
  shift
  case "$command" in
    describe) return 0 ;;
    restart) printf 'pm2:restart\\n' >&2; return 0 ;;
    start) printf 'pm2:start\\n' >&2; return 0 ;;
    save) printf 'pm2:save\\n' >&2; return 0 ;;
    logs) printf 'pm2:logs\\n' >&2; return 0 ;;
    *) printf 'pm2:unexpected:%s\\n' "$command" >&2; return 64 ;;
  esac
}

node() {
  script_path="$1"
  migration_mode="\${2:-}"
  case "$script_path" in
    "$release_dir/dist/scripts/migrate-release-request-key.js") migration_name="request-key" ;;
    "$release_dir/dist/scripts/migrate-project-release-policy.js") migration_name="project-release-policy" ;;
    "$release_dir/dist/scripts/migrate-analytics.js") migration_name="analytics" ;;
    *) return 64 ;;
  esac
  printf 'migration:%s:%s\\n' "$migration_name" "$migration_mode" >&2
  case "$SIMULATE_FAILURE_STEP" in
    "$migration_name:--check")
      [ "$migration_mode" = "--check" ] && return 72
      ;;
  esac
  return 0
}

${runReleaseMigrations}

${rollback}

trap 'rollback $?' EXIT
if [ "$switch_started" = true ]; then
  exit 71
fi
run_release_migrations
printf 'new-code:start\\n' >&2
`;

  try {
    return spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        SIMULATE_RELEASE_DIR: releaseDir,
        ANALYTICS_ENABLED: String(analyticsEnabled),
        SIMULATE_PREVIOUS_TARGET: previousTarget,
        SIMULATE_LIVE_PATH: join(temporaryRoot, 'mofu-api'),
        SIMULATE_TEMP_LINK: join(temporaryRoot, 'temporary-link'),
        SIMULATE_SWITCH_STARTED: String(switchStarted),
        SIMULATE_FAILURE_STEP: failureStep,
      },
    });
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function simulateOldProcessExit(processIds: string) {
  const script = `
set -u

pm2() {
  printf '%s' "$SIMULATE_PROCESS_IDS"
}

sleep() { :; }

${waitForOldProcessExit}

if wait_for_old_process_exit; then
  exit 0
fi
exit 42
`;

  return spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      SIMULATE_PROCESS_IDS: processIds,
    },
  });
}

describe('deploy workflow health checks', () => {
  it('keeps normal activation strict: legacy endpoints cannot replace readyz', () => {
    const result = simulate('wait_for_ready', {
      readyz: false,
      health: true,
      overview: true,
    });

    expect(result.status).toBe(42);
    expect(trace(result)).toEqual(Array.from({ length: 20 }, () => 'readyz'));
  });

  it('accepts readyz immediately during rollback without using legacy endpoints', () => {
    const result = simulate('wait_for_rollback_ready', {
      readyz: true,
      health: false,
      overview: false,
    });

    expect(result.status).toBe(0);
    expect(trace(result)).toEqual(['readyz']);
  });

  it('checks anonymous admin endpoints in personal mode without opening release auth', () => {
    const result = simulate('run_activation_smoke', {
      readyz: true,
      health: true,
      adminSession: true,
      overview: true,
    });

    expect(result.status).toBe(0);
    expect(trace(result)).toEqual(['health', 'admin-session', 'overview', 'release-auth']);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(
      'smoke-test-admin-token-that-must-not-be-logged',
    );
  });

  it.each(['true', '1'])('checks analytics reads during activation when enabled with %s', (analyticsEnabledValue) => {
    const result = simulate('run_activation_smoke', {
      readyz: true, health: true, overview: true, analyticsEnabledValue,
    });
    expect(result.status).toBe(0);
    expect(trace(result)).toEqual(['health', 'admin-session', 'overview', 'release-auth', 'analytics-readiness']);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain('smoke-test-admin-token-that-must-not-be-logged');
  });

  it('fails activation on analytics readiness failure so the existing exit trap can roll back', () => {
    const result = simulate('run_activation_smoke', {
      readyz: true, health: true, overview: true, analyticsEnabled: true, analyticsReadiness: false,
    });
    expect(result.status).toBe(42);
    expect(trace(result).at(-1)).toBe('analytics-readiness');
    expect(workflow).toContain("trap 'rollback $?' EXIT");
    expect(workflow).toContain('if ! run_activation_smoke; then');
  });

  it('rejects enabled-mode smoke when the server still permits anonymous admin access', () => {
    const result = simulate('run_activation_smoke', {
      readyz: true,
      health: true,
      adminAuthEnabled: true,
      serverRequiresAdminAuth: false,
      adminSession: true,
      overview: true,
    });

    expect(result.status).toBe(42);
    expect(trace(result)).toEqual(['health', 'admin-session', '管理员接口匿名鉴权异常: HTTP {"code":0,"data":{"authenticated":true,"authRequired":false}}']);
  });

  it('rejects disabled-mode smoke when the session reports auth is still required', () => {
    const result = simulate('run_activation_smoke', {
      readyz: true,
      health: true,
      serverRequiresAdminAuth: false,
      reportedAdminAuthRequired: true,
      adminSession: true,
      overview: true,
    });

    expect(result.status).toBe(42);
    expect(trace(result)).toEqual(['health', 'admin-session', '管理员鉴权关闭状态未生效']);
  });

  it('rejects a session response that omits the auth mode', () => {
    const result = simulate('run_activation_smoke', {
      readyz: true,
      health: true,
      adminSession: true,
      reportedAdminAuthRequired: 'missing',
      overview: true,
    });

    expect(result.status).toBe(42);
    expect(trace(result)).toEqual(['health', 'admin-session', '管理员鉴权关闭状态未生效']);
  });

  it.each([
    ['malformed JSON', 'not-json'],
    [
      'fields outside data',
      '{"code":0,"authenticated":true,"authRequired":false,"data":{}}',
    ],
    [
      'a non-success response envelope',
      '{"code":500,"data":{"authenticated":true,"authRequired":false}}',
    ],
  ])('rejects %s from the admin-session smoke check', (_caseName, adminSessionPayload) => {
    const result = simulate('run_activation_smoke', {
      readyz: true,
      health: true,
      adminSession: true,
      adminSessionPayload,
      overview: true,
    });

    expect(result.status).toBe(42);
    expect(trace(result)).toEqual(['health', 'admin-session', '管理员鉴权关闭状态未生效']);
  });

  it('keeps authenticated activation smoke available when admin auth is re-enabled', () => {
    const result = simulate('run_activation_smoke', {
      readyz: true,
      health: true,
      adminAuthEnabled: true,
      adminSession: true,
      overview: true,
    });

    expect(result.status).toBe(0);
    expect(trace(result)).toEqual([
      'health',
      'admin-session',
      'admin-session',
      'overview',
      'release-auth',
    ]);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(
      'smoke-test-admin-token-that-must-not-be-logged',
    );
  });

  it('treats zero as the disabled admin-auth mode during activation smoke', () => {
    const result = simulate('run_activation_smoke', {
      readyz: true,
      health: true,
      adminAuthValue: '0',
      adminSession: true,
      overview: true,
    });

    expect(result.status).toBe(0);
    expect(trace(result)).toEqual(['health', 'admin-session', 'overview', 'release-auth']);
  });

  it('fails activation smoke when release-auth probing has a transport error', () => {
    const result = simulate('run_activation_smoke', {
      readyz: true,
      health: true,
      adminSession: true,
      overview: true,
      releaseAuthTransportOk: false,
    });

    expect(result.status).toBe(42);
    expect(trace(result)).toEqual(['health', 'admin-session', 'overview', 'release-auth']);
  });

  it('fails activation smoke when an authenticated endpoint is unavailable', () => {
    const result = simulate('run_activation_smoke', {
      readyz: true,
      health: true,
      adminSession: true,
      overview: false,
    });

    expect(result.status).toBe(42);
    expect(trace(result)).toEqual(['health', 'admin-session', 'overview']);
  });

  it('validates the two current schemas without any DDL path', () => {
    const result = simulate('run_release_migrations', {
      readyz: true,
      health: true,
      overview: true,
    });

    expect(result.status).toBe(0);
    expect(trace(result)).toEqual([
      'migration:request-key:--check',
      'migration:project-release-policy:--check',
    ]);
    expect(runReleaseMigrations).not.toContain('--apply');
    expect(runReleaseMigrations).not.toContain('DB_MIGRATION');
    expect(runReleaseMigrations).not.toContain('migrate-ci-task');
  });

  it('checks the complete analytics schema only when collection is enabled', () => {
    const result = simulate('run_release_migrations', {
      readyz: true, health: true, overview: true, analyticsEnabled: true,
    });
    expect(result.status).toBe(0);
    expect(trace(result)).toEqual([
      'migration:request-key:--check',
      'migration:project-release-policy:--check',
      'migration:analytics:--check',
    ]);
    const disabled = simulate('run_release_migrations', {
      readyz: true, health: true, overview: true, analyticsEnabled: false, analyticsArtifact: 'missing',
    });
    expect(disabled.status).toBe(0);
    expect(trace(disabled).some(entry => entry.startsWith('migration:analytics:'))).toBe(false);
  });

  it.each([
    [
      'request-key check',
      { requestKeyCheck: false },
      [
        'migration:request-key:--check',
        '数据库结构校验失败；请先通过受控 DDL 完成迁移',
      ],
    ],
    [
      'rollout-policy check',
      { projectReleasePolicyCheck: false },
      [
        'migration:request-key:--check',
        'migration:project-release-policy:--check',
        '数据库结构校验失败；请先通过受控 DDL 完成迁移',
      ],
    ],
    [
      'analytics check',
      { analyticsEnabled: true, analyticsCheck: false },
      [
        'migration:request-key:--check',
        'migration:project-release-policy:--check',
        'migration:analytics:--check',
        '数据库结构校验失败；请先通过受控 DDL 完成迁移',
      ],
    ],
  ] satisfies Array<[string, Partial<HealthSimulation>, string[]]>)(
    'short-circuits immediately when %s fails',
    (_name, failure, expectedTrace) => {
      const result = simulate('run_release_migrations', {
        readyz: true,
        health: true,
        overview: true,
        ...failure,
      });

      expect(result.status).toBe(42);
      expect(trace(result)).toEqual(expectedTrace);
    },
  );

  it.each([
    ['request-key', 'missing', { requestKeyArtifact: 'missing' }, requestKeyMigration],
    ['request-key', 'symlink', { requestKeyArtifact: 'symlink' }, requestKeyMigration],
    [
      'rollout-policy',
      'missing',
      { projectReleasePolicyArtifact: 'missing' },
      projectReleasePolicyMigration,
    ],
    [
      'rollout-policy',
      'symlink',
      { projectReleasePolicyArtifact: 'symlink' },
      projectReleasePolicyMigration,
    ],
    ['analytics', 'missing', { analyticsEnabled: true, analyticsArtifact: 'missing' }, analyticsMigration],
    ['analytics', 'symlink', { analyticsEnabled: true, analyticsArtifact: 'symlink' }, analyticsMigration],
  ] satisfies Array<[
    string,
    'missing' | 'symlink',
    Partial<HealthSimulation>,
    string,
  ]>)('rejects a %s %s artifact before running Node', (_name, _state, artifact, fileName) => {
    const result = simulate('run_release_migrations', {
      readyz: true,
      health: true,
      overview: true,
      ...artifact,
    });

    expect(result.status).toBe(42);
    expect(trace(result).join('\n')).toContain('发布迁移产物不存在或不是实体文件');
    expect(trace(result).join('\n')).toContain(fileName);
    expect(trace(result).some((entry) => entry.startsWith('migration:'))).toBe(false);
  });

  it.each([
    'request-key:--check',
    'project-release-policy:--check',
    'analytics:--check',
  ] satisfies MigrationStep[])('rolls back without starting new code when %s fails', (failureStep) => {
    const result = simulateQuiescedFailure({ failureStep, analyticsEnabled: failureStep === 'analytics:--check' });
    const output = result.stderr;

    expect(result.status).not.toBe(0);
    expect(output).toContain(`migration:${failureStep}`);
    expect(output).not.toContain('new-code:start');
    expect(output).not.toContain('point:');
    expect(output).toContain('load:');
    expect(output).toContain('pm2:restart');
    expect(output).toContain('rollback-health');
    expect(output).toContain('pm2:save');
    expect(output.indexOf(`migration:${failureStep}`)).toBeLessThan(output.indexOf('load:'));
    expect(output.indexOf('load:')).toBeLessThan(output.indexOf('pm2:restart'));
    expect(output.indexOf('rollback-health')).toBeLessThan(output.indexOf('pm2:save'));
  });

  it.each([
    [{ requestKeyArtifact: 'missing' }, requestKeyMigration],
    [{ requestKeyArtifact: 'symlink' }, requestKeyMigration],
    [{ projectReleasePolicyArtifact: 'missing' }, projectReleasePolicyMigration],
    [{ projectReleasePolicyArtifact: 'symlink' }, projectReleasePolicyMigration],
    [{ analyticsEnabled: true, analyticsArtifact: 'missing' }, analyticsMigration],
    [{ analyticsEnabled: true, analyticsArtifact: 'symlink' }, analyticsMigration],
  ] satisfies Array<[
    {
      requestKeyArtifact?: MigrationArtifactState;
      projectReleasePolicyArtifact?: MigrationArtifactState;
      analyticsEnabled?: boolean;
      analyticsArtifact?: MigrationArtifactState;
    },
    string,
  ]>)('rolls back without starting new code for invalid artifact %#', (artifact, fileName) => {
    const result = simulateQuiescedFailure(artifact);
    const output = result.stderr;

    expect(result.status).not.toBe(0);
    expect(output).toContain(fileName);
    expect(output).not.toContain('migration:');
    expect(output).not.toContain('new-code:start');
    expect(output).not.toContain('point:');
    expect(output).toContain('load:');
    expect(output).toContain('pm2:restart');
    expect(output).toContain('rollback-health');
    expect(output).toContain('pm2:save');
  });

  it('repoints the legacy target before restarting after a live switch failure', () => {
    const result = simulateQuiescedFailure({ switchStarted: true });
    const output = result.stderr;

    expect(result.status).toBe(71);
    expect(output).toContain('point:');
    expect(output).toContain('load:');
    expect(output).toContain('pm2:restart');
    expect(output).toContain('rollback-health');
    expect(output).toContain('pm2:save');
    expect(output.indexOf('point:')).toBeLessThan(output.indexOf('load:'));
    expect(output.indexOf('load:')).toBeLessThan(output.indexOf('pm2:restart'));
  });

  it('recognizes that every old PM2 worker has exited before schema checks', () => {
    expect(simulateOldProcessExit('0\n0\n').status).toBe(0);
  });

  it('refuses schema checks while an old PM2 worker still has a live PID', () => {
    const result = simulateOldProcessExit('4312\n');

    expect(result.status).toBe(42);
    expect(result.stderr).toContain('旧版 mofu-api 未在预期时间内完全停止');
  });

  it('accepts the legacy health and project-overview pair during rollback', () => {
    const result = simulate('wait_for_rollback_ready', {
      readyz: false,
      health: true,
      overview: true,
    });

    expect(result.status).toBe(0);
    expect(trace(result)).toEqual(['readyz', 'health', 'overview']);
  });

  it('rejects a partial legacy health result during rollback', () => {
    const result = simulate('wait_for_rollback_ready', {
      readyz: false,
      health: true,
      overview: false,
    });

    expect(result.status).toBe(42);
    expect(trace(result).filter((entry) => entry === 'readyz')).toHaveLength(20);
    expect(trace(result).filter((entry) => entry === 'health')).toHaveLength(20);
    expect(trace(result).filter((entry) => entry === 'overview')).toHaveLength(20);
  });

  it('uses the compatibility check only from rollback call sites', () => {
    expect(workflow).toContain('if ! wait_for_ready; then');
    expect(workflow.match(/wait_for_rollback_ready/g)).toHaveLength(3);
  });

  it('runs activation smoke after readyz and before saving PM2 state', () => {
    const exitTrapIndex = workflow.indexOf("trap 'rollback $?' EXIT");
    const activationReadyIndex = workflow.lastIndexOf('if ! wait_for_ready; then');
    const activationSmokeIndex = workflow.lastIndexOf('if ! run_activation_smoke; then');
    const finalPm2SaveIndex = workflow.lastIndexOf('pm2 save');

    expect(exitTrapIndex).toBeGreaterThan(0);
    expect(activationReadyIndex).toBeGreaterThan(exitTrapIndex);
    expect(activationReadyIndex).toBeGreaterThan(0);
    expect(activationSmokeIndex).toBeGreaterThan(activationReadyIndex);
    expect(finalPm2SaveIndex).toBeGreaterThan(activationSmokeIndex);
    expect(workflow.slice(activationSmokeIndex, finalPm2SaveIndex)).toContain('exit 1');
  });

  it('captures recovery state, drains PM2, and checks schema before any live switch', () => {
    const recoveryResolutionIndex = workflow.lastIndexOf('if [ -L "$live_path" ]; then');
    const quiesceCallIndex = workflow.lastIndexOf('\n            quiesce_old_process\n');
    const migrationCallIndex = workflow.lastIndexOf('\n            run_release_migrations\n');
    const nextSwitchIndex = workflow.indexOf('switch_started=true', migrationCallIndex);
    const nextMoveIndex = workflow.indexOf('mv "$live_path" "$legacy_target"', migrationCallIndex);
    const nextPointIndex = workflow.indexOf('point_live_to "$release_dir"', migrationCallIndex);
    const nextStartIndex = workflow.indexOf('pm2 restart mofu-api --update-env', migrationCallIndex);

    expect(workflow).toContain('source: "dist/,package.json,package-lock.json,THIRD_PARTY_NOTICES.md"');
    expect(recoveryResolutionIndex).toBeGreaterThan(0);
    expect(quiesceCallIndex).toBeGreaterThan(recoveryResolutionIndex);
    expect(migrationCallIndex).toBeGreaterThan(quiesceCallIndex);
    expect(migrationCallIndex).toBeGreaterThan(0);
    expect(workflow.slice(recoveryResolutionIndex, quiesceCallIndex)).toContain(
      'capture_pm2_environment',
    );
    expect(workflow.slice(0, quiesceCallIndex)).toContain(
      'load_release_environment "$release_dir/.deploy-env"',
    );
    expect(nextSwitchIndex).toBeGreaterThan(migrationCallIndex);
    expect(nextMoveIndex).toBeGreaterThan(migrationCallIndex);
    expect(nextPointIndex).toBeGreaterThan(migrationCallIndex);
    expect(nextStartIndex).toBeGreaterThan(migrationCallIndex);
    expect(quiesceOldProcess.indexOf('old_process_stopped=true')).toBeLessThan(
      quiesceOldProcess.indexOf('pm2 stop mofu-api'),
    );
    expect(quiesceOldProcess.indexOf('pm2 stop mofu-api')).toBeLessThan(
      quiesceOldProcess.indexOf('wait_for_old_process_exit'),
    );
    expect(waitForOldProcessExit).toContain('pm2 pid mofu-api');
    expect(rollback).toContain(
      '[ "$switch_started" = true ] || [ "$old_process_stopped" = true ]',
    );
  });

  it('passes every optional database pool variable through the SSH environment', () => {
    const variableNames = [
      'DB_CONNECT_TIMEOUT_MS',
      'DB_POOL_SIZE',
      'DB_POOL_MAX_IDLE',
      'DB_POOL_IDLE_TIMEOUT_MS',
    ];
    const envsLine = workflow.split('\n').find((line) => line.trimStart().startsWith('envs:')) || '';
    const managedEnvLine = workflow.split('\n').find((line) => line.includes('managed_env_names=')) || '';

    for (const variableName of variableNames) {
      expect(workflow).toContain(`${variableName}: \${{ vars.${variableName} }}`);
      expect(envsLine.split(',')).toContain(variableName);
      expect(managedEnvLine).toContain(variableName);
    }
  });

  it('keeps privileged migration credentials and CI table migration out of deploy', () => {
    const envsLine = workflow.split('\n').find((line) => line.trimStart().startsWith('envs:')) || '';

    expect(workflow).not.toContain('DB_MIGRATION_USER');
    expect(workflow).not.toContain('DB_MIGRATION_PASSWORD');
    expect(workflow).not.toContain('migrate-ci-task');
    expect(envsLine).not.toContain('DB_MIGRATION');
    expect(runReleaseMigrations).not.toContain('--apply');
  });

  it('stores durable runtime data outside release trees and snapshots the absolute paths for PM2', () => {
    const managedEnvLine = workflow.split('\n').find((line) => line.includes('managed_env_names=')) || '';
    const storeAssignmentIndex = workflow.indexOf(
      'CI_TASK_STORE_PATH="$HOME/mofu-data/ci-tasks.json"',
    );
    const environmentSnapshotIndex = workflow.indexOf(
      'write_current_environment "$release_dir/.deploy-env"',
    );

    expect(storeAssignmentIndex).toBeGreaterThan(0);
    expect(environmentSnapshotIndex).toBeGreaterThan(storeAssignmentIndex);
    expect(workflow).toContain('export CI_TASK_STORE_PATH');
    expect(managedEnvLine).toContain('CI_TASK_STORE_PATH');
    expect(workflow).toContain('SCRIPT_CATEGORY_STORE_PATH="$HOME/mofu-data/script-categories.json"');
    expect(workflow).toContain('export SCRIPT_CATEGORY_STORE_PATH');
    expect(managedEnvLine).toContain('SCRIPT_CATEGORY_STORE_PATH');
    expect(workflow).not.toContain('$release_dir/ci-tasks.json');
    expect(workflow).not.toContain('$live_path/ci-tasks.json');
  });

  it('enforces production admin auth and snapshots the reversible switch', () => {
    const envsLine = workflow.split('\n').find((line) => line.trimStart().startsWith('envs:')) || '';
    const managedEnvLine = workflow.split('\n').find((line) => line.includes('managed_env_names=')) || '';

    expect(workflow).toContain("MOFU_ADMIN_AUTH_ENABLED: 'true'");
    expect(envsLine.split(',')).toContain('MOFU_ADMIN_AUTH_ENABLED');
    expect(managedEnvLine).toContain('MOFU_ADMIN_AUTH_ENABLED');
    expect(runActivationSmoke).toContain('${MOFU_ADMIN_AUTH_ENABLED:-true}');
    expect(runActivationSmoke).toContain('false|0)');
    expect(runActivationSmoke).toContain('releases/builds/reserve');
    expect(runActivationSmoke).toContain('[ "$release_status" != "401" ]');
  });

  it('promotes an exact build through a protected manual workflow', () => {
    expect(promoteWorkflow).toContain('workflow_dispatch:');
    expect(promoteWorkflow).toContain('MOFU_ADMIN_TOKEN: ${{ secrets.MOFU_ADMIN_TOKEN }}');
    expect(promoteWorkflow).toContain('MOFU_API_BASE_URL: https://mofu-api.example.cn/api/v1/');
    expect(promoteWorkflow).toContain("!/^[a-z0-9][a-z0-9-]{0,62}$/.test(project)");
    expect(promoteWorkflow).toContain("!/^[1-9][0-9]*$/.test(buildId)");
    expect(promoteWorkflow).toContain('Authorization: `Bearer ${token}`');
    expect(promoteWorkflow).toContain('/activate`');
    expect(promoteWorkflow).toContain('runtime?.version !== release.version');
    expect(promoteWorkflow).toContain("runtime?.status !== 'active'");
    expect(promoteWorkflow).toContain('runtime?.isCurrent !== true');
  });
});
