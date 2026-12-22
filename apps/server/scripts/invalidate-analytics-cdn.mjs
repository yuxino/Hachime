#!/usr/bin/env node
import mysql from 'mysql2/promise';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { applyCdnInvalidation, digest, planCdnInvalidation, readSnapshot } from './library/analytics-cdn-invalidation.mjs';
const args = process.argv.slice(2);
const value = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
async function main() {
  if (args.includes('--help')) {
    console.log('Dry run: --verified-ips verified-cdn-ips.json --before ISO-UTC-TIMESTAMP --out private-directory\nApply: --apply manifest.json --expected-digest SHA256\nThe verified IP file must be an explicit array of IP literals, independently checked against the CDN provider. No CIDRs, ASN/city inference, or replacement visitor IPs.');
    return;
  }
  for (const key of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) if (!process.env[key]) throw new Error('Required database environment is missing');
  const db = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true, connectTimeout: 10000 });
  try {
    await db.query('SET SESSION innodb_lock_wait_timeout=10');
    if (args.includes('--apply')) {
      const path = value('--apply'), expected = value('--expected-digest');
      if (!path || !expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error('Apply requires the reviewed manifest digest');
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      if (digest(manifest) !== expected) throw new Error('Manifest digest differs from reviewed dry-run');
      const result = await applyCdnInvalidation(db, manifest);
      console.log(JSON.stringify({ mode: 'apply', ...result, summary: manifest.summary, afterHash: manifest.afterHash }));
      return;
    }
    const ips = value('--verified-ips'), cutoff = value('--before'), out = value('--out');
    if (!ips || !cutoff || !out || Date.parse(cutoff) > Date.now()) throw new Error('Provide verified IPs, a past UTC cutoff, and a private output directory');
    const allowlist = JSON.parse(readFileSync(ips, 'utf8'));
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'); await db.query('START TRANSACTION READ ONLY');
    const before = await readSnapshot(db); await db.rollback();
    const manifest = planCdnInvalidation(before, allowlist, cutoff), directory = resolve(out);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(join(directory, 'backup.json'), JSON.stringify(before), { mode: 0o600, flag: 'wx' });
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600, flag: 'wx' });
    console.log(JSON.stringify({ mode: 'dry-run', manifest: join(directory, 'manifest.json'), digest: digest(manifest), summary: manifest.summary, beforeHash: manifest.beforeHash, afterHash: manifest.afterHash }));
  } finally { await db.end(); }
}
main().catch(error => {
  const safe = ['Snapshot changed; regenerate dry-run before applying', 'Ambiguous historical bucket geography; inspect prior repair evidence before broadening', 'Matched event already has trusted or unsupported IP provenance', 'Matched event contains different connection evidence', 'Run client IP provenance migration first', 'Post-write verification failed', 'Another repair is active', 'Manifest digest differs from reviewed dry-run'];
  console.error(safe.includes(error?.message) ? error.message : 'CDN invalidation failed; no raw addresses or database details emitted. Check reviewed inputs, schema and connectivity.');
  process.exitCode = 1;
});
