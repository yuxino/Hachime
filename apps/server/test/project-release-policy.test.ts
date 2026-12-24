import 'reflect-metadata';
import type { EntityManager } from 'typeorm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConditionalRolloutRules } from '../src/config/conditional-rollout';
import { BuildRelease } from '../src/entities/build-release.entity';
import { ProjectReleasePolicy } from '../src/entities/project-release-policy.entity';

const integrity = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../src/services/release-integrity', () => ({ assertReleaseArtifacts: integrity }));

const databaseMocks = vi.hoisted(() => ({
  ensureDataSourceInitialized: vi.fn(async () => undefined),
  query: vi.fn(async () => [{ ok: 1 }]),
  transaction: vi.fn(),
  createQueryRunner: vi.fn(),
}));

vi.mock('../src/config/database', () => ({
  AppDataSource: {
    query: databaseMocks.query,
    transaction: databaseMocks.transaction,
    createQueryRunner: databaseMocks.createQueryRunner,
  },
  ensureDataSourceInitialized: databaseMocks.ensureDataSourceInitialized,
}));

import {
  ProjectReleasePolicyError,
  ProjectReleasePolicyService,
  projectReleasePolicyService,
} from '../src/services/project-release-policy.service';

const ADMIN_TOKEN = `admin-${'a'.repeat(40)}`;
const RELEASE_TOKEN = `release-${'b'.repeat(40)}`;

function candidateRules(): ConditionalRolloutRules {
  return {
    schemaVersion: 1,
    groups: [{
      id: 'preview',
      name: 'Preview cohort',
      enabled: true,
      match: 'all',
      action: 'candidate',
      conditions: [{
        source: 'header',
        key: 'x-preview',
        operator: 'equals',
        value: 'yes',
      }],
    }],
  };
}

function buildRelease(
  id: number,
  version: number,
  status: BuildRelease['status'],
  isCurrent: boolean,
  project = 'mofu',
): BuildRelease {
  return {
    id,
    project,
    version,
    requestKey: `github:${project}:${id}`,
    status,
    activationModeSnapshot: 'stage',
    ossPrefix: `fe-build/${project}/${version}/`,
    ossBucket: 'mofu-test',
    ossRegion: 'oss-cn-test',
    ossEndpoint: null,
    publicUrl: `https://cdn.example.com/fe-build/${project}/${version}/`,
    isCurrent,
    buildInfo: { commit: `commit-${id}` },
    failureReason: null,
    activatedAt: isCurrent ? new Date('2026-08-20T00:00:00Z') : null,
    createdAt: new Date(`2026-08-${String(10 + version).padStart(2, '0')}T00:00:00Z`),
    updatedAt: new Date(`2026-08-${String(10 + version).padStart(2, '0')}T00:00:00Z`),
  };
}

class FakePolicyDatabase {
  readonly policies: ProjectReleasePolicy[] = [];
  readonly releases: BuildRelease[] = [];
  readonly operations: string[] = [];
  private nextPolicyId = 1;

  readonly manager = {
    getRepository: (entity: unknown) => {
      if (entity === ProjectReleasePolicy) return this.policyRepository;
      if (entity === BuildRelease) return this.releaseRepository;
      throw new Error('Unexpected repository');
    },
  } as unknown as EntityManager;

  readonly policyRepository = {
    findOne: async (options: { where: { project?: string } }) => {
      if ('lock' in options) this.operations.push('policy');
      return this.policies.find((policy) => (
        options.where.project === undefined || policy.project === options.where.project
      )) || null;
    },
    create: (value: Partial<ProjectReleasePolicy>) => value as ProjectReleasePolicy,
    save: async (policy: ProjectReleasePolicy) => {
      if (!policy.id) {
        policy.id = this.nextPolicyId;
        this.nextPolicyId += 1;
        policy.createdAt = new Date('2026-08-23T00:00:00Z');
        this.policies.push(policy);
      }
      policy.updatedAt = new Date('2026-08-23T00:00:00Z');
      this.operations.push('policy-save');
      return policy;
    },
  };

  readonly releaseRepository = {
    findOne: async (options: {
      where: { id?: number; project?: string; isCurrent?: boolean };
      order?: { version?: 'ASC' | 'DESC' };
    }) => {
      const matches = this.releases.filter((release) => (
        (options.where.id === undefined || release.id === options.where.id) &&
        (options.where.project === undefined || release.project === options.where.project) &&
        (options.where.isCurrent === undefined || release.isCurrent === options.where.isCurrent)
      ));
      if (options.where.id !== undefined && 'lock' in options) this.operations.push('candidate');
      if (options.where.isCurrent === true && 'lock' in options) this.operations.push('current');
      return matches.sort((left, right) => (
        options.order?.version === 'ASC'
          ? left.version - right.version
          : right.version - left.version
      ))[0] || null;
    },
    update: async (
      where: { project?: string; isCurrent?: boolean },
      patch: Partial<BuildRelease>,
    ) => {
      this.operations.push('current-update');
      let affected = 0;
      for (const release of this.releases) {
        if (
          (where.project === undefined || release.project === where.project) &&
          (where.isCurrent === undefined || release.isCurrent === where.isCurrent)
        ) {
          Object.assign(release, patch);
          affected += 1;
        }
      }
      return { affected };
    },
    save: async (release: BuildRelease) => {
      this.operations.push('build-save');
      return release;
    },
  };

  addPolicy(value: Partial<ProjectReleasePolicy> = {}): ProjectReleasePolicy {
    const policy = {
      id: this.nextPolicyId,
      project: 'mofu',
      buildMode: 'stage',
      candidateBuildId: 2,
      enabled: true,
      revision: 3,
      rules: candidateRules(),
      createdAt: new Date('2026-08-21T00:00:00Z'),
      updatedAt: new Date('2026-08-22T00:00:00Z'),
      ...value,
    } as ProjectReleasePolicy;
    this.nextPolicyId += 1;
    this.policies.push(policy);
    return policy;
  }

  install(): void {
    databaseMocks.transaction.mockImplementation(async (operation) => operation(this.manager));
    let transactionActive = false;
    databaseMocks.createQueryRunner.mockReturnValue({
      connect: async () => undefined,
      startTransaction: async () => {
        transactionActive = true;
      },
      commitTransaction: async () => {
        transactionActive = false;
      },
      rollbackTransaction: async () => {
        transactionActive = false;
      },
      release: async () => undefined,
      query: async (sql: string) => {
        if (sql.includes('GET_LOCK')) {
          this.operations.push('project-lock');
          return [{ acquired: 1 }];
        }
        if (sql.includes('RELEASE_LOCK')) {
          this.operations.push('project-unlock');
          return [{ released: 1 }];
        }
        throw new Error(`Unexpected query: ${sql}`);
      },
      manager: this.manager,
      get isTransactionActive() {
        return transactionActive;
      },
    });
  }
}

function expectPolicyError(statusCode: number) {
  return expect.objectContaining({ statusCode });
}

describe('project release policy service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns a canonical immediate default with stable/candidate conveniences', async () => {
    const database = new FakePolicyDatabase();
    database.releases.push(buildRelease(1, 1, 'active', true));
    database.install();

    const result = await new ProjectReleasePolicyService().getProjectPolicy('Mofu');

    expect(result).toMatchObject({
      project: 'mofu',
      buildMode: 'immediate',
      enabled: false,
      revision: 0,
      candidateBuildId: null,
      rules: { schemaVersion: 1, groups: [] },
      stableBuild: { id: 1, version: 1, status: 'active', isCurrent: true },
      candidateBuild: null,
    });
  });

  it('strictly normalizes and atomically saves the complete policy', async () => {
    const database = new FakePolicyDatabase();
    database.releases.push(
      buildRelease(1, 1, 'active', true),
      buildRelease(2, 2, 'uploaded', false),
    );
    database.install();

    const result = await new ProjectReleasePolicyService().updateProjectPolicy('mofu', {
      expectedRevision: 0,
      buildMode: 'stage',
      enabled: true,
      candidateBuildId: 2,
      rules: {
        schemaVersion: 1,
        groups: [{
          id: 'preview',
          name: ' Preview cohort ',
          enabled: true,
          match: 'all',
          action: 'candidate',
          conditions: [{
            source: 'header',
            key: 'X-Preview',
            operator: 'equals',
            value: 'yes',
          }],
        }],
      },
    });

    expect(result).toMatchObject({
      project: 'mofu',
      buildMode: 'stage',
      enabled: true,
      candidateBuildId: 2,
      revision: 1,
      stableBuild: { id: 1 },
      candidateBuild: { id: 2 },
      rules: {
        groups: [{
          name: 'Preview cohort',
          conditions: [{ key: 'x-preview' }],
        }],
      },
    });
    expect(database.operations.slice(0, 4)).toEqual([
      'project-lock', 'policy', 'candidate', 'current',
    ]);
    expect(database.operations.at(-1)).toBe('project-unlock');
  });

  it('rejects stale revisions, unknown fields and invalid candidate state with domain statuses', async () => {
    const database = new FakePolicyDatabase();
    database.addPolicy();
    database.releases.push(
      buildRelease(1, 1, 'active', true),
      buildRelease(2, 2, 'uploaded', false, 'other-project'),
    );
    database.install();
    const service = new ProjectReleasePolicyService();

    await expect(service.updateProjectPolicy('mofu', {
      expectedRevision: 2,
      buildMode: 'stage',
      enabled: false,
      candidateBuildId: null,
      rules: candidateRules(),
    })).rejects.toEqual(expectPolicyError(409));

    await expect(service.updateProjectPolicy('mofu', {
      expectedRevision: 3,
      buildMode: 'stage',
      enabled: false,
      candidateBuildId: null,
      rules: candidateRules(),
      unexpected: 'must-not-be-ignored',
    })).rejects.toEqual(expectPolicyError(400));

    await expect(service.updateProjectPolicy('mofu', {
      expectedRevision: 3,
      buildMode: 'stage',
      enabled: true,
      candidateBuildId: 2,
      rules: candidateRules(),
    })).rejects.toEqual(expectPolicyError(400));
  });

  it('enforces every rollout activation prerequisite and candidate lifecycle state', async () => {
    const service = new ProjectReleasePolicyService();
    const database = new FakePolicyDatabase();
    database.releases.push(
      buildRelease(1, 1, 'active', true),
      buildRelease(2, 2, 'pending', false),
    );
    database.install();

    await expect(service.updateProjectPolicy('mofu', {
      expectedRevision: 0,
      buildMode: 'immediate',
      enabled: true,
      candidateBuildId: 2,
      rules: candidateRules(),
    })).rejects.toEqual(expectPolicyError(400));

    await expect(service.updateProjectPolicy('mofu', {
      expectedRevision: 0,
      buildMode: 'immediate',
      enabled: false,
      candidateBuildId: 2,
      rules: candidateRules(),
    })).rejects.toEqual(expectPolicyError(400));

    await expect(service.updateProjectPolicy('mofu', {
      expectedRevision: 0,
      buildMode: 'stage',
      enabled: true,
      candidateBuildId: 2,
      rules: { schemaVersion: 1, groups: [] },
    })).rejects.toEqual(expectPolicyError(400));

    await expect(service.updateProjectPolicy('mofu', {
      expectedRevision: 0,
      buildMode: 'stage',
      enabled: true,
      candidateBuildId: 999,
      rules: candidateRules(),
    })).rejects.toEqual(expectPolicyError(404));

    await expect(service.updateProjectPolicy('mofu', {
      expectedRevision: 0,
      buildMode: 'stage',
      enabled: true,
      candidateBuildId: 2,
      rules: candidateRules(),
    })).rejects.toEqual(expectPolicyError(409));

    database.releases[1].status = 'uploaded';
    database.releases[0].isCurrent = false;
    await expect(service.updateProjectPolicy('mofu', {
      expectedRevision: 0,
      buildMode: 'stage',
      enabled: true,
      candidateBuildId: 2,
      rules: candidateRules(),
    })).rejects.toEqual(expectPolicyError(409));
  });

  it.each(['enable', 'promote'])('keeps the online release intact on a failed %s integrity check', async (action) => {
    const database = new FakePolicyDatabase();
    const policy = database.addPolicy({enabled: action === 'promote'});
    const stable = buildRelease(1, 1, 'active', true);
    const candidate = buildRelease(2, 2, 'uploaded', false);
    database.releases.push(stable, candidate);
    database.install();
    integrity.mockRejectedValueOnce(new Error('incomplete build'));
    const service = new ProjectReleasePolicyService();
    await expect(action === 'promote'
      ? service.promoteCandidate('mofu', {expectedRevision: 3})
      : service.updateProjectPolicy('mofu', {expectedRevision: 3, buildMode: 'stage', enabled: true,
          candidateBuildId: 2, rules: candidateRules()})).rejects.toThrow('incomplete build');
    expect(integrity).toHaveBeenCalledWith(candidate, database.manager);
    expect(stable).toMatchObject({isCurrent: true, status: 'active'});
    expect(candidate).toMatchObject({isCurrent: false, status: 'uploaded'});
    expect(policy).toMatchObject({revision: 3, enabled: action === 'promote', candidateBuildId: 2});
    expect(database.operations).not.toContain('build-save');
  });

  it('promotes atomically and discards without deleting the candidate build', async () => {
    const promoteDatabase = new FakePolicyDatabase();
    promoteDatabase.addPolicy();
    const oldStable = buildRelease(1, 1, 'active', true);
    const candidate = buildRelease(2, 2, 'uploaded', false);
    promoteDatabase.releases.push(oldStable, candidate);
    promoteDatabase.install();

    const promoted = await new ProjectReleasePolicyService().promoteCandidate('mofu', {
      expectedRevision: 3,
    });

    expect(promoted).toMatchObject({
      enabled: false,
      candidateBuildId: null,
      revision: 4,
      stableBuild: { id: 2, version: 2, isCurrent: true },
      candidateBuild: null,
    });
    expect(oldStable).toMatchObject({ status: 'uploaded', isCurrent: false });
    expect(promoteDatabase.releases).toContain(candidate);
    expect(promoteDatabase.operations).toEqual([
      'project-lock', 'policy', 'candidate', 'current', 'current-update', 'build-save',
      'policy-save', 'project-unlock',
    ]);

    const discardDatabase = new FakePolicyDatabase();
    const discardedCandidate = buildRelease(2, 2, 'uploaded', false);
    discardDatabase.addPolicy();
    discardDatabase.releases.push(buildRelease(1, 1, 'active', true), discardedCandidate);
    discardDatabase.install();

    const discarded = await new ProjectReleasePolicyService().discardCandidate('mofu', {
      expectedRevision: 3,
    });

    expect(discarded).toMatchObject({ enabled: false, candidateBuildId: null, revision: 4 });
    expect(discardedCandidate).toMatchObject({ status: 'uploaded', isCurrent: false });
    expect(discardDatabase.policies[0].rules).toEqual(candidateRules());
  });

  it('evaluates the first matching rule and returns selected/stable/candidate summaries', async () => {
    const database = new FakePolicyDatabase();
    database.addPolicy();
    database.releases.push(
      buildRelease(1, 1, 'active', true),
      buildRelease(2, 2, 'uploaded', false),
    );
    database.install();

    const result = await new ProjectReleasePolicyService().evaluateProjectPolicy('mofu', {
      headers: { 'X-Preview': 'yes' },
      path: '/preview',
      domain: 'hachime.example.com',
      ip: '203.0.113.10',
      device: 'desktop',
    });

    expect(result).toMatchObject({
      action: 'candidate',
      buildId: 2,
      version: 2,
      matchedRuleId: 'preview',
      stableBuild: { id: 1 },
      candidateBuild: { id: 2 },
    });
  });

  it('fails evaluation safely to stable for missing candidates or corrupted stored rules', async () => {
    const database = new FakePolicyDatabase();
    const policy = database.addPolicy();
    database.releases.push(buildRelease(1, 1, 'active', true));
    database.install();
    const service = new ProjectReleasePolicyService();

    const missingCandidate = await service.evaluateProjectPolicy('mofu', {
      headers: { 'x-preview': 'yes' },
    });
    expect(missingCandidate).toMatchObject({
      action: 'stable',
      buildId: 1,
      matchedRuleId: 'preview',
      candidateBuild: null,
    });

    policy.rules = { schemaVersion: 99, groups: [] } as unknown as ConditionalRolloutRules;
    const invalidRules = await service.evaluateProjectPolicy('mofu', {
      headers: { 'x-preview': 'yes' },
    });
    expect(invalidRules).toMatchObject({ action: 'stable', buildId: 1, matchedRuleId: null });
    expect(invalidRules.explanation).toContain('无效');

    await expect(service.evaluateProjectPolicy('mofu', {
      unexpected: 'field',
    })).rejects.toEqual(expectPolicyError(400));
  });
});

describe('project release policy admin routes', () => {
  let productionApp: import('express').Express;

  beforeAll(async () => {
    const environment = {
      NODE_ENV: 'test',
      MOFU_ADMIN_TOKEN: ADMIN_TOKEN,
      MOFU_RELEASE_TOKEN: RELEASE_TOKEN,
      MOFU_ADMIN_ORIGIN: 'https://hachime.example.com',
      DB_HOST: '127.0.0.1',
      DB_PORT: '3306',
      DB_USER: 'mofu',
      DB_PASSWORD: 'database-secret',
      DB_NAME: 'mofu_test',
      OSS_REGION: 'oss-cn-test',
      OSS_BUCKET: 'mofu-test',
      OSS_ACCESS_KEY_ID: 'test-access-key-id',
      OSS_ACCESS_KEY_SECRET: 'test-access-key-secret',
      RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com',
      AUTH_GATE_ENABLED: 'false',
    };
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
    ({ app: productionApp } = await import('../src/app'));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the frozen rollout-policy paths and requires the Admin token', async () => {
    const policy = {
      project: 'mofu',
      buildMode: 'immediate',
      enabled: false,
      revision: 0,
      candidateBuildId: null,
      rules: { schemaVersion: 1, groups: [] },
      stableBuild: null,
      candidateBuild: null,
    };
    const getPolicy = vi.spyOn(projectReleasePolicyService, 'getProjectPolicy')
      .mockResolvedValue(policy);

    await request(productionApp)
      .get('/api/v1/releases/projects/mofu/rollout-policy')
      .expect(401);
    await request(productionApp)
      .get('/api/v1/releases/projects/mofu/rollout-policy')
      .set('Authorization', `Bearer ${RELEASE_TOKEN}`)
      .expect(403);
    await request(productionApp)
      .get('/releases/projects/mofu/rollout-policy')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(404);
    await request(productionApp)
      .get('/api/v1/releases/projects/mofu/release-policy')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(404);
    const response = await request(productionApp)
      .get('/api/v1/releases/projects/mofu/rollout-policy')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(200);

    expect(response.body.data).toEqual(policy);
    expect(getPolicy).toHaveBeenCalledWith('mofu');
  });

  it.each([
    ['put', '', 'updateProjectPolicy'],
    ['post', '/promote', 'promoteCandidate'],
    ['post', '/discard', 'discardCandidate'],
    ['post', '/evaluate', 'evaluateProjectPolicy'],
  ] as const)('wires %s %s to %s', async (method, suffix, serviceMethod) => {
    const result = { project: 'mofu', revision: 4 };
    const serviceSpy = vi.spyOn(projectReleasePolicyService, serviceMethod)
      .mockResolvedValue(result as never);
    const body = serviceMethod === 'evaluateProjectPolicy'
      ? { path: '/', domain: 'hachime.example.com' }
      : serviceMethod === 'updateProjectPolicy'
        ? {
            expectedRevision: 3,
            buildMode: 'stage',
            enabled: false,
            candidateBuildId: 2,
            rules: candidateRules(),
          }
        : { expectedRevision: 3 };

    const response = await request(productionApp)[method](
      `/api/v1/releases/projects/mofu/rollout-policy${suffix}`,
    )
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .send(body)
      .expect(200);

    expect(response.body.data).toEqual(result);
    expect(serviceSpy).toHaveBeenCalledWith('mofu', body);
  });

  it('maps safe domain conflicts and hides unexpected error details', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(projectReleasePolicyService, 'getProjectPolicy')
      .mockRejectedValueOnce(new ProjectReleasePolicyError('策略 revision 已变化', 409))
      .mockRejectedValueOnce(new Error('mysql://user:secret@database'));

    const conflict = await request(productionApp)
      .get('/api/v1/releases/projects/mofu/rollout-policy')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(409);
    expect(conflict.body).toMatchObject({ code: 409, message: '策略 revision 已变化' });

    const failure = await request(productionApp)
      .get('/api/v1/releases/projects/mofu/rollout-policy')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(500);
    expect(JSON.stringify(failure.body)).not.toContain('mysql');
    expect(JSON.stringify(failure.body)).not.toContain('secret');
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('mysql');
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain('secret');
  });
});
