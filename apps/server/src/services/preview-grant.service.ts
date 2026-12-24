import { withSqliteConnection } from '../utils/project-release-lock';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { LessThanOrEqual, MoreThan, type Repository } from 'typeorm';
import { ensureDataSourceInitialized } from '../config/database';
import { getEnvironment } from '../config/env';
import { PreviewGrant } from '../entities/preview-grant.entity';

export const privateLifetime = 30 * 60 * 1000;
const minute = 60000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const versionAudience = (id: string) => digest('preview:' + id);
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

export async function revokeGrants(audience: string) {
  await withGrants((repository) => repository.delete({ audience }));
}

// The digest alone must not grant access, even to a reader of the table.
function signature(id: string, audience: string, host: string, end: number) {
  return createHmac('sha256', getEnvironment().adminToken)
    .update(JSON.stringify(['hachime:preview:1', id, audience, host, end]))
    .digest('base64url');
}

export async function redeemGrant(token: unknown, audience: string, host: string, now = Date.now()) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return withGrants(async (repository) => {
    const ticketDigest = digest(token);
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
