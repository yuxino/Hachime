import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildRelease } from '../src/entities/build-release.entity';

const mocks = vi.hoisted(() => ({ getRepository: vi.fn(), resolveReleaseIconUrl: vi.fn() }));
vi.mock('../src/config/database', () => ({ AppDataSource: { getRepository: mocks.getRepository }, ensureDataSourceInitialized: vi.fn(async () => undefined), isSqliteDataSource: () => false }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({ releaseRootDomain: 'sites.example.com', storage: { publicBaseUrl: 'https://cdn.example.com' } }) }));
vi.mock('../src/services/oss-cleanup.service', () => ({ ossCleanupService: {} }));
vi.mock('../src/utils/release-icon', () => ({ resolveReleaseIconUrl: mocks.resolveReleaseIconUrl }));

import { isBuildHistorySearch, ReleaseService } from '../src/services/release.service';

function build(version: number, overrides: Partial<BuildRelease> = {}) {
  return { id: version, project: 'mofu', version, previewId: version.toString(16).repeat(24).slice(0,24), status: 'uploaded', isCurrent: false, ossPrefix: `fe-build/mofu/${version}/`, publicUrl: `https://cdn.example.com/fe-build/mofu/${version}/`, buildInfo: null, createdAt: new Date(), ...overrides } as BuildRelease;
}

function historyHarness(rows: BuildRelease[]) {
  const queries: { params: Record<string, unknown>; take: number; clauses: string[] }[] = [];
  const createQueryBuilder = vi.fn(() => {
    const query = { params: {} as Record<string, unknown>, take: 0, clauses: [] as string[] };
    queries.push(query);
    const builder = {
      where: (clause: string, params: Record<string, unknown>) => { query.clauses.push(clause); Object.assign(query.params, params); return builder; },
      andWhere: (clause: string, params: Record<string, unknown>) => builder.where(clause, params),
      orderBy: (key: string, order: string) => { expect([key, order]).toEqual(['release.version', 'DESC']); return builder; },
      take: (count: number) => { query.take = count; return builder; },
      getMany: async () => rows.filter((row) => {
        const p = query.params;
        if (row.project !== p.project || (p.beforeVersion != null && row.version >= Number(p.beforeVersion))) return false;
        if (p.status && row.status !== p.status) return false;
        if (Array.isArray(p.statuses) && !p.statuses.includes(row.status)) return false;
        if (!p.prefix || p.version === row.version) return true;
        const prefix = String(p.prefix).slice(0, -1);
        return ['tag', 'gitTag', 'releaseTag', 'commit', 'sha', 'gitCommit']
          .some(key => String(row.buildInfo?.[key] ?? '').toLowerCase().startsWith(prefix))
          || Boolean(row.previewId?.startsWith(prefix));
      }).sort((left, right) => right.version - left.version).slice(0, query.take),
    };
    return builder;
  });
  mocks.getRepository.mockReturnValue({ createQueryBuilder });
  return { service: new ReleaseService(), queries };
}

beforeEach(() => vi.clearAllMocks());

describe('release history cursor paging', () => {
  it('pages 120 versions without duplicates when newer builds arrive or older builds are deleted', async () => {
    const rows = Array.from({ length: 120 }, (_, index) => build(index + 1));
    rows.push(build(999, { project: 'other' }));
    const { service, queries } = historyHarness(rows);
    const first = await service.listBuildHistory('mofu');
    expect(first.items).toHaveLength(25);
    expect(first.nextCursor).toBe('96');
    expect(await service.listBuildHistory('mofu')).toEqual(first);
    rows.push(build(121));
    rows.splice(rows.findIndex((row) => row.version === 80), 1);
    const versions = first.items.map((row) => row.version);
    let cursor = first.nextCursor;
    while (cursor) {
      const page = await service.listBuildHistory('mofu', { beforeVersion: Number(cursor) });
      versions.push(...page.items.map((row) => row.version));
      cursor = page.nextCursor;
    }
    expect(versions).toEqual(Array.from({ length: 120 }, (_, index) => 120 - index).filter((version) => version !== 80));
    expect(new Set(versions).size).toBe(119);
    expect(queries.every((query) => query.take === 26)).toBe(true);
    expect(mocks.resolveReleaseIconUrl).not.toHaveBeenCalled();
  });

  it('filters completed builds and normalizes historical active records without changing current flags', async () => {
    const { service } = historyHarness([build(1, { status: 'failed' }), build(2, { status: 'active', isCurrent: false }), build(3, { status: 'pending' }), build(4, { status: 'active', isCurrent: true })]);
    const page = await service.listBuildHistory('mofu', { status: 'ready' });
    expect(page.items.map(({ version, status, isCurrent }) => ({ version, status, isCurrent }))).toEqual([{ version: 4, status: 'active', isCurrent: true }, { version: 2, status: 'uploaded', isCurrent: false }]);
    expect(page).toMatchObject({ nextCursor: null, hasMore: false });
  });

  it('locates exact old versions and commit prefixes with project-scoped parameters', async () => {
    const { service, queries } = historyHarness([build(1, { buildInfo: { gitCommit: 'abcd1234' } }), build(2, { status: 'failed', buildInfo: { sha: 'abcd5678' } }), build(3, { buildInfo: { commit: 'abcd9999' } }), build(4, { project: 'other', buildInfo: { commit: 'abcd0000' } })]);
    const exact = await service.listBuildHistory('mofu', { query: 'v1' });
    expect(exact.items.map((row) => row.version)).toEqual([1]);
    const commits = await service.listBuildHistory('mofu', { query: 'ABCD', status: 'ready' });
    expect(commits.items.map((row) => row.version)).toEqual([3, 1]);
    expect(queries.at(-1)?.params).toMatchObject({ project: 'mofu', prefix: 'abcd%' });
    expect(queries.at(-1)?.clauses.join(' ')).toContain('JSON_EXTRACT');
    expect(queries.at(-1)?.clauses.join(' ')).toContain("JSON_UNQUOTE(JSON_EXTRACT(release.buildInfo, '$.gitCommit'))");
  });

  it('searches up to ten digits as versions and longer numeric hashes as text', async () => {
    const gitCommit = '0123456789'.repeat(4);
    const { service, queries } = historyHarness([build(1, { buildInfo: { gitCommit } }), build(1234567890)]);
    for (const query of ['1234567890', 'v1234567890']) {
      const page = await service.listBuildHistory('mofu', { query });
      expect(page.items.map((row) => row.version)).toEqual([1234567890]);
    }
    for (const query of [gitCommit.slice(0, 11), gitCommit]) {
      const page = await service.listBuildHistory('mofu', { query });
      expect(page.items.map((row) => row.version)).toEqual([1]);
      expect(queries.at(-1)?.params).toMatchObject({ prefix: query + '%' });
    }
  });

  it('accepts real tags, short display labels and legacy references without wildcard or invalid version input', () => {
    for (const query of ['', 'v123', 'rc_0.4.2+test', '发行/测试-1', 'a'.repeat(64)]) {
      expect(isBuildHistorySearch(query)).toBe(true);
    }
    for (const query of ['%', '_', 'v0', '0000000000', 'v12345678901', 'v' + '9'.repeat(40), 'a'.repeat(65)]) {
      expect(isBuildHistorySearch(query)).toBe(false);
    }
  });

  it('marks the last page correctly when the row count equals the limit', async () => {
    const { service } = historyHarness([build(1), build(2)]);
    expect(await service.listBuildHistory('mofu', { limit: 2 })).toMatchObject({ hasMore: false, nextCursor: null });
    expect(await service.listBuildHistory('mofu', { beforeVersion: 1 })).toEqual({ items: [], hasMore: false, nextCursor: null });
  });

  it('keeps old records discoverable without exposing an unmigrated asset origin', async () => {
    const { service } = historyHarness([build(1, { publicUrl: 'https://legacy.example.net/site/' }), build(2)]);
    const page = await service.listBuildHistory('mofu');
    expect(page.items).toHaveLength(2);
    expect(page.items[1]).toMatchObject({ version: 1, publicUrl: null, versionUrl: 'https://pv-' + '1'.repeat(24) + '.sites.example.com' });
  });
});
