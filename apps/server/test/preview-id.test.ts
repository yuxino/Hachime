import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildRelease } from '../src/entities/build-release.entity';
import { DomainBinding } from '../src/entities/domain-binding.entity';
import { ProjectEnvironment } from '../src/entities/project-environment.entity';
import { ProjectReleasePolicy } from '../src/entities/project-release-policy.entity';
import { ProjectReleasePolicyService } from '../src/services/project-release-policy.service';
import { ProjectRuntimeConfig } from '../src/entities/project-runtime-config.entity';
import { migrateSqlitePreviewId } from '../src/migrations/preview-id';
import { buildVersionDomain } from '../src/config/release';
import { ReleaseReservationService } from '../src/services/release-reservation.service';
import { releaseService } from '../src/services/release.service';
import { domainBindingService } from '../src/services/domain-binding.service';
import { projectRuntimeConfigService } from '../src/services/project-runtime-config.service';
import { bootstrapDispatchService } from '../src/services/bootstrap-dispatch.service';

const db = vi.hoisted(() => ({ source: null as DataSource | null }));
vi.mock('../src/config/database', () => ({
  get AppDataSource() { return db.source; },
  ensureDataSourceInitialized: async () => db.source,
  isSqliteDataSource: () => true,
}));
vi.mock('../src/config/env', () => ({
  getEnvironment: () => ({
    releaseRootDomain: 'sites.test', adminOrigin: 'https://admin.sites.test',
    storage: { publicBaseUrl: 'https://cdn.example.com' },
  }),
}));

function allocator(generatePreviewId?: () => string, maxAttempts = 3) {
  return new ReleaseReservationService({
    createQueryRunner: () => db.source!.createQueryRunner(),
    getBuildMode: async () => 'immediate',
    getStorage: () => ({
      region: 'local', bucket: 'local', endpoint: null, publicBaseUrl: 'https://cdn.example.com',
    }),
    generatePreviewId, maxAttempts,
  });
}
const id = (value: string) => value.repeat(24);
const label = (value: string) => 'pv-' + id(value);
const reserve = (allocator: ReleaseReservationService, key: string, project = 'sora') =>
  allocator.reserveBuild({ project, requestKey: 'test:preview:' + key, buildInfo: { previewId: 'forged', legacyPreview: true } });

describe('preview IDs on SQLite', () => {
  let source: DataSource;
  beforeEach(async () => {
    source = new DataSource({
      type: 'better-sqlite3', database: ':memory:', synchronize: false,
      entities: [BuildRelease, DomainBinding, ProjectRuntimeConfig, ProjectEnvironment, ProjectReleasePolicy],
    });
    db.source = source;
    await source.initialize();
    for (const entity of source.entityMetadatas) {
      for (const column of entity.columns) {
        column.charset = undefined;
        column.collation = undefined;
      }
    }
    await migrateSqlitePreviewId(source);
    await source.synchronize();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await source.destroy();
    db.source = null;
  });

  it('preserves old rows and dependent records across migration and restart, with no numeric fallback for new builds', async () => {
    const repo = source.getRepository(BuildRelease);
    await repo.insert([1, 2].map(version => ({
      project: 'sora', version, status: 'uploaded' as const, ossPrefix: 'fe-build/sora/' + version + '/',
    })));
    await source.query('CREATE TABLE pinned (build INTEGER REFERENCES build_releases(id) ON DELETE SET NULL)');
    await source.query('INSERT INTO pinned VALUES (1)');
    await source.query('DROP INDEX UQ_build_releases_preview_id');
    await source.query('ALTER TABLE build_releases DROP COLUMN previewId');
    await source.query('ALTER TABLE build_releases DROP COLUMN legacyPreview');
    await expect(reserve(allocator(), 'no-migration')).rejects.toThrow(/previewId/);
    await migrateSqlitePreviewId(source);
    await source.synchronize();
    expect(await repo.count()).toBe(2);
    expect(await source.query('SELECT * FROM pinned')).toEqual([{build: 1}]);
    const oldId = (await repo.findOneByOrFail({version: 1})).previewId!;
    const other = (await repo.findOneByOrFail({version: 2})).previewId!;
    expect(oldId).toMatch(/^[0-9a-f]{24}$/);
    expect(other).toMatch(/^[0-9a-f]{24}$/);
    expect(other).not.toBe(oldId);
    expect(await releaseService.findPreviewTarget(oldId)).toEqual({ project: 'sora', version: 1, previewId: oldId });
    expect(await releaseService.findVersionTarget('sora', 1)).toEqual({
      project: 'sora', version: 1, isCurrent: false, previewId: oldId, legacyPreview: true,
    });
    expect(buildVersionDomain('sora', 1, oldId)).toBe('pv-' + oldId + '.sites.test');
    expect(() => buildVersionDomain('sora', 1, null)).toThrow(/预览标识/);
    expect(() => buildVersionDomain('sora', 1, '')).toThrow(/预览标识/);
    expect(() => buildVersionDomain('sora', 1, undefined as never)).toThrow(/预览标识/);
    const next = await reserve(allocator(), 'post-upgrade');
    expect(next.version).toBe(3);
    expect(next.previewId).toMatch(/^[a-f0-9]{24}$/);
    await migrateSqlitePreviewId(source);
    await source.synchronize();
    expect((await repo.findOneByOrFail({id: next.id})).previewId).toBe(next.previewId);
    expect(await repo.findOneByOrFail({version: 2})).toMatchObject({ previewId: other, legacyPreview: true });
    expect((await repo.findOneByOrFail({id: next.id})).legacyPreview).toBe(false);
  });

  it('upgrades an old SQLite database that predates custom aliases and project settings', async () => {
    await source.query('DROP TABLE domain_bindings');
    await source.query('DROP TABLE project_environments');
    await source.query('DROP TABLE project_runtime_configs');
    await source.query('DROP TABLE build_releases');
    await source.query('CREATE TABLE build_releases (id INTEGER PRIMARY KEY, project varchar(100), version int)');
    await source.query("INSERT INTO build_releases VALUES (12, 'sora', 8)");
    await migrateSqlitePreviewId(source);
    expect(await source.query('SELECT * FROM build_releases')).toEqual([{
      id: 12, project: 'sora', version: 8, previewId: expect.stringMatching(/^[a-f0-9]{24}$/), legacyPreview: 1,
    }]);
  });

  it('does not grant compatibility to a newly inserted row while resuming a backfill', async () => {
    const repo = source.getRepository(BuildRelease);
    const prior = await reserve(allocator(), 'existing');
    await repo.insert({project: 'sora', version: 2, status: 'uploaded', ossPrefix: 'fe-build/sora/2/'});
    await migrateSqlitePreviewId(source);
    expect(await repo.findOneByOrFail({id: prior.id})).toMatchObject({
      previewId: prior.previewId, legacyPreview: false,
    });
    expect(await releaseService.findVersionTarget('sora', 2)).toMatchObject({
      previewId: expect.stringMatching(/^[a-f0-9]{24}$/), legacyPreview: false,
    });
  });

  it('serializes same-key retries, retains immutable locators and assigns different IDs to distinct builds', async () => {
    const service = allocator();
    const builds = await Promise.all(Array.from({length: 16}, (_, i) => reserve(service, String(i % 4))));
    expect(new Set(builds.map(b => b.previewId)).size).toBe(4);
    expect(new Set(builds.map(b => b.id)).size).toBe(4);
    for (const build of builds) {
      expect(build.previewId).toMatch(/^[a-f0-9]{24}$/);
      expect(build.buildInfo).not.toHaveProperty('previewId');
      expect(build.buildInfo).not.toHaveProperty('legacyPreview');
      expect(build.legacyPreview).toBe(false);
    }
    const { id: buildId, previewId } = builds[0];
    await source.getRepository(BuildRelease).update(buildId, { previewId: id('a'), status: 'uploaded' });
    expect((await reserve(service, '0')).previewId).toBe(previewId);
    expect(await releaseService.findPreviewTarget(previewId!)).toEqual({
      project: 'sora', version: builds[0].version, previewId,
    });
    const history = await releaseService.listBuildHistory('sora', { status: 'ready' });
    expect(history.items).toMatchObject([{ versionUrl: 'https://pv-' + previewId + '.sites.test' }]);
  });

  it('uses project-scoped opaque IDs for details and searches the displayed tag, commit or locator prefix', async () => {
    const repo = source.getRepository(BuildRelease);
    const info = [
      { tag: 'v1.0.0_rc1', gitCommit: 'cafe0123456789' },
      { gitTag: 'v1.0.0-rc2' },
      { releaseTag: '发行/测试-1' },
      { tag: '<invalid>', sha: 'DEADBEEF01' },
      {},
    ];
    for (const [index, metadata] of info.entries()) {
      const previewId = id(String(index + 1));
      const release = await reserve(allocator(() => previewId), 'lookup' + index);
      await repo.update(release.id, {
        status: 'uploaded', buildInfo: { ...metadata, iconUrl: 'https://cdn.example.com' + '/fe-build/sora/' + (index + 1) + '/icon.svg' },
      });
    }
    const search = async (query: string) => (await releaseService.listBuildHistory('sora', { query })).items;
    expect((await search('v1.0.0_')).map(row => row.versionLabel)).toEqual(['v1.0.0_rc1']);
    expect((await search('V1.0.0-R')).map(row => row.versionLabel)).toEqual(['v1.0.0-rc2']);
    expect((await search('发行')).map(row => row.versionLabel)).toEqual(['发行/测试-1']);
    expect((await search('deadbeef')).map(row => row.versionLabel)).toEqual(['deadbeef']);
    expect((await search('5555555555')).map(row => row.versionLabel)).toEqual(['5555555555']);
    expect((await search('v5')).map(row => row.version)).toEqual([5]);
    const detail = await releaseService.getBuildDetail('sora', id('1'));
    expect(detail).toMatchObject({ version: 1, previewId: id('1'), versionLabel: 'v1.0.0_rc1', legacyPreview: false });
    expect(await releaseService.getBuildDetail('sora', 1)).toEqual(detail);
    expect(await releaseService.getBuildDetail('other', id('1'))).toBeNull();
    expect(await releaseService.getBuildDetail('sora', 'deadbeef')).toBeNull();
  });

  it('includes both policy URLs for a candidate older than the latest ten builds', async () => {
    const repo = source.getRepository(BuildRelease);
    await repo.insert(Array.from({ length: 12 }, (_, i) => ({
      project: 'sora', version: i + 1, previewId: id((i + 1).toString(16)),
      ossPrefix: 'fe-build/sora/' + (i + 1) + '/', status: i === 11 ? 'active' as const : 'uploaded' as const,
      isCurrent: i === 11, buildInfo: { tag: 'spring-' + (i + 1) },
    })));
    const candidate = await repo.findOneByOrFail({ project: 'sora', version: 1 });
    await source.getRepository(ProjectReleasePolicy).insert({
      project: 'sora', buildMode: 'stage', candidateBuildId: candidate.id, rules: { schemaVersion: 1, groups: [] },
    });
    expect(await new ProjectReleasePolicyService().getProjectPolicy('sora')).toMatchObject({
      stableBuild: { versionLabel: 'spring-12', previewId: id('c'), versionUrl: 'https://' + label('c') + '.sites.test' },
      candidateBuild: { versionLabel: 'spring-1', previewId: id('1'), versionUrl: 'https://' + label('1') + '.sites.test' },
    });
  });

  it('retries database uniqueness races across projects and stops after a bounded number of attempts', async () => {
    await reserve(allocator(() => id('a')), 'collision', 'other');
    const generate = vi.fn().mockReturnValueOnce(id('a')).mockReturnValue(id('b'));
    const release = await reserve(allocator(generate), 'retry');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(release).toMatchObject({ previewId: id('b'), version: 1 });
    const blocked = vi.fn(() => id('a'));
    await expect(reserve(allocator(blocked, 2), 'conflict')).rejects.toThrow(/UNIQUE/);
    expect(blocked).toHaveBeenCalledTimes(2);
    expect(await source.getRepository(BuildRelease).count()).toBe(2);
  });

  it('keeps committed rows and retries a conflicting ID during parallel reservations in distinct projects', async () => {
    const generate = vi.fn().mockReturnValueOnce(id('a')).mockReturnValueOnce(id('a')).mockReturnValue(id('b'));
    const service = allocator(generate);
    const builds = await Promise.all([reserve(service, 'race-1', 'one'), reserve(service, 'race-2', 'two')]);
    expect(generate).toHaveBeenCalledTimes(3);
    expect(new Set(builds.map(build => build.previewId))).toEqual(new Set([id('a'), id('b')]));
    expect(await source.getRepository(BuildRelease).count()).toBe(2);
  });

  it('never shadows an old project, a settings-only project or a disabled alias', async () => {
    await source.getRepository(BuildRelease).insert({
      project: label('a'), version: 1, status: 'uploaded', ossPrefix: 'legacy/',
    });
    await source.getRepository(ProjectRuntimeConfig).insert({ project: label('b') });
    const host = label('c') + '.sites.test';
    const binding = await source.getRepository(DomainBinding).save({ host, project: 'other', enabled: false });
    vi.stubEnv('RELEASE_PROJECT_RUNTIME_CONFIG', JSON.stringify({ [label('e')]: {} }));
    const values = ['a', 'b', 'c', 'e', 'd'];
    const result = await reserve(allocator(() => id(values.shift()!), 5), 'conflicts');
    expect(result.previewId).toEqual(id('d'));
    expect((await reserve(allocator(), 'old-project', label('a'))).version).toBe(2);
    await domainBindingService.updateBinding(binding.id, { host, enabled: true });
    expect(await domainBindingService.resolveProjectByHost(host)).toEqual({project: 'other'});
  });

  it('reserves only the exact preview label for new projects and aliases, including normalized forms', async () => {
    const project = label('e');
    await expect(reserve(allocator(), 'invalid', project.toUpperCase())).rejects.toThrow(/保留域名/);
    await expect(projectRuntimeConfigService.updateConfig(project, {})).rejects.toThrow(/保留域名/);
    await expect(bootstrapDispatchService.dispatchProjectCreation({
      project, displayName: 'Example', template: 'react-ts',
    })).rejects.toThrow(/保留域名/);
    const host = '  ' + project.toUpperCase() + '.sites.test:443 ';
    await expect(domainBindingService.createBinding({ project: 'other', host })).rejects.toThrow(/保留/);
    const valid = await domainBindingService.createBinding({ project: 'other', host: 'pv-abc.sites.test' });
    await expect(domainBindingService.updateBinding(valid.id, { host })).rejects.toThrow(/保留/);
    expect(await domainBindingService.resolveProjectByHost('pv-abc.sites.test')).toEqual({project: 'other'});
    expect((await reserve(allocator(), 'near', project + '-dev')).version).toBe(1);
  });

  it('resolves only active and uploaded rows, excludes failed and deleted records and checks both project and version', async () => {
    const build = await reserve(allocator(() => id('a')), 'state');
    const repo = source.getRepository(BuildRelease);
    const target = { project: 'sora', version: 1, previewId: id('a') };
    const byId = () => releaseService.findPreviewTarget(id('a'));
    const byVersion = () => releaseService.findVersionTarget('sora', 1);
    expect(await byId()).toBeNull();
    expect(await byVersion()).toBeNull();
    expect(await releaseService.getRuntimeConfigByVersion('sora', 1)).toBeNull();
    await repo.update(build.id, { status: 'uploaded' });
    expect(await byId()).toEqual(target);
    expect(await byVersion()).toEqual({ ...target, legacyPreview: false, isCurrent: false });
    expect(await releaseService.findPreviewTarget(id('A'))).toBeNull();
    expect(await releaseService.findVersionTarget('different', 1)).toBeNull();
    expect(await releaseService.findVersionTarget('sora', -1)).toBeNull();
    await repo.update(build.id, { status: 'active', isCurrent: true });
    expect(await byVersion()).toEqual({ ...target, legacyPreview: false, isCurrent: true });
    await repo.update(build.id, {status: 'failed'});
    expect(await byId()).toBeNull();
    expect(await byVersion()).toBeNull();
    await repo.delete(build.id);
    expect(await byId()).toBeNull();
    expect(await byVersion()).toBeNull();
  });
});
