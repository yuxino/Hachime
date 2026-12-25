import { getPessimisticWriteLockOption, withSqliteConnection } from '../utils/project-release-lock';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { In, IsNull, LessThanOrEqual, MoreThan, type Repository } from 'typeorm';
import { ensureDataSourceInitialized } from '../config/database';
import { getEnvironment } from '../config/env';
import { PreviewGrant } from '../entities/preview-grant.entity';
import { BuildRelease } from '../entities/build-release.entity';
import { previewLabelInUse } from './preview-label';

export const privateLifetime = 30 * 60 * 1000;
const minute = 60000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const versionAudience = (id: string) => digest('preview:' + id);
export const debugAudience = (id: string) => digest('debug:' + id);
export const environmentAudience = (key: string) => digest('environment:' + key);

async function withGrants<T>(operation: (repository: Repository<PreviewGrant>) => Promise<T>) {
  const db = await ensureDataSourceInitialized();
  return withSqliteConnection(db, () => operation(db.getRepository(PreviewGrant)));
}

export async function issueGrant(audience: string, mode: 'private' | 'share', now = Date.now()) {
  return withGrants(async (repository) => {
    await repository.delete({ expiresAt: LessThanOrEqual(now) });
    const token = randomBytes(32).toString('base64url');
    const singleUse = mode === 'private';
    const redeemUntil = now + (singleUse ? 5 * minute : 24 * 60 * minute);
    await repository.insert({
      ticketDigest: digest(token),
      audience,
      singleUse,
      used: false,
      redeemUntil,
      expiresAt: singleUse ? redeemUntil + privateLifetime : redeemUntil,
    });
    return { token, expiresAt: new Date(redeemUntil).toISOString() };
  });
}

export async function revokeGrants(...audiences: string[]) {
  await withGrants((repository) => repository.delete({ audience: In(audiences) }));
}

// A fresh origin per ticket isolates storage and cookies from ordinary previews
// and earlier debugging sessions. Knowing the public label never grants access.
const debugLocator = (ticketDigest: string) => digest('host:' + ticketDigest).slice(0, 24);
const staged = { status: 'uploaded', isCurrent: false, activatedAt: IsNull(), legacyPreview: false } as const;

export async function issueDebugGrant(previewId: string, now = Date.now()) {
  const token = randomBytes(32).toString('base64url');
  const ticketDigest = digest(token);
  const label = `pv-${previewId}-${debugLocator(ticketDigest)}`;
  const audience = debugAudience(previewId);
  const expiresAt = now + 10 * minute;
  return withGrants(repository => repository.manager.transaction(async manager => {
    // Serialize replacement with other issuers and activation, even on MySQL.
    const build = await manager.findOne(BuildRelease, {
      where: { previewId, ...staged }, select: { id: true }, ...getPessimisticWriteLockOption(manager),
    });
    if (!build || await previewLabelInUse(manager, label)) return null;
    await manager.delete(PreviewGrant, { audience });
    await manager.insert(PreviewGrant, {
      ticketDigest, audience, singleUse: true, used: false, redeemUntil: expiresAt, expiresAt,
    });
    return { token, label, expiresAt: new Date(expiresAt).toISOString() };
  }));
}

export async function debugStatus(previewId: string, now = Date.now()) {
  return withGrants(async repository => {
    const row = await repository.findOneBy({ audience: debugAudience(previewId), expiresAt: MoreThan(now) });
    if (!row || !await repository.manager.existsBy(BuildRelease, { previewId, ...staged })) {
      return { state: 'inactive', expiresAt: null };
    }
    return { state: row.used ? 'connected' : 'waiting', expiresAt: new Date(Number(row.expiresAt)).toISOString() };
  });
}

// Recheck the immutable build identity and its activation history on every
// request. Rolling back from this build cannot make it eligible again.
export async function debugTarget(previewId: string, locator: string) {
  return withGrants(async repository => {
    const audience = debugAudience(previewId);
    const row = await repository.findOneBy({ audience, expiresAt: MoreThan(Date.now()) });
    if (!row || debugLocator(row.ticketDigest) !== locator) return null;
    const build = await repository.manager.findOne(BuildRelease, {
      where: { previewId, ...staged }, select: { project: true, version: true },
    });
    return build && { project: build.project, version: build.version, audience, expiresAt: Number(row.expiresAt) };
  });
}

// The digest alone must not grant access, even to a reader of the table.
function signature(id: string, audience: string, host: string, end: number) {
  return createHmac('sha256', getEnvironment().adminToken)
    .update(JSON.stringify(['hachime:preview:1', id, audience, host, end]))
    .digest('base64url');
}

export async function redeemGrant(token: unknown, audience: string, host: string, now = Date.now(), locator?: string) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return withGrants(async (repository) => {
    const ticketDigest = digest(token);
    if (locator && debugLocator(ticketDigest) !== locator) return null;
    const row = await repository.findOneBy({ ticketDigest, audience, redeemUntil: MoreThan(now) });
    if (!row) return null;
    if (row.singleUse) {
      const result = await repository.update(
        { ticketDigest, audience, used: false, redeemUntil: MoreThan(now) },
        { used: true },
      );
      if (result.affected !== 1) return null;
    }
    const end = Math.min(Number(row.expiresAt), now + privateLifetime);
    return {
      value: [ticketDigest, end, signature(ticketDigest, audience, host, end)].join('.'),
      maxAge: end - now,
    };
  });
}

export async function validSession(
  value: string | undefined,
  audience: string,
  host: string,
  now = Date.now(),
) {
  const parts = value?.match(/^([0-9a-f]{64})\.(\d{13})\.([\w-]{43})$/);
  if (!parts) return false;
  const [, ticketDigest, time, proof] = parts;
  const end = Number(time);
  if (
    end <= now ||
    !timingSafeEqual(Buffer.from(proof), Buffer.from(signature(ticketDigest, audience, host, end)))
  )
    return false;
  return withGrants((repository) =>
    repository.existsBy({ ticketDigest, audience, expiresAt: MoreThan(now) }),
  );
}
