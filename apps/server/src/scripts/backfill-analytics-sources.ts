import { createReadStream } from 'node:fs';
import { mkdir, open, readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import mysql from 'mysql2/promise';
import { parseSourceAccess, parseSourceReceipt, sourceHistoryCandidates, type SourceAccess, type SourceReceipt } from '../analytics/source-history';

// Run on the log-owning host only. Default is read-only; no private log data leaves it.
async function main() {
  for (const name of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) if (!process.env[name]?.trim()) throw new Error('Missing database configuration');
  const apply = process.argv.includes('--apply');
  if (process.argv.slice(2).some(arg => !['--apply', '--dry-run'].includes(arg)) || process.argv.includes('--dry-run') && apply) throw new Error('Invalid mode');
  const accesses: SourceAccess[] = [], receipts: SourceReceipt[] = [];
  async function scan(directory: string, pattern: RegExp, consume: (line: string) => void) {
    for (const name of (await readdir(directory)).filter(name => pattern.test(name)).sort()) {
      const file = createReadStream(`${directory}/${name}`), input = name.endsWith('.gz') ? file.pipe(createGunzip()) : file;
      file.on('error', error => input.destroy(error));
      for await (const line of createInterface({ input, crlfDelay: Infinity })) consume(line);
    }
  }
  await scan('/var/log/nginx', /^access\.log(?:-[0-9]+(?:\.gz)?)?$/, line => { const row = parseSourceAccess(line); if (row) accesses.push(row); if (accesses.length > 100000) throw new Error('Access bound exceeded'); });
  await scan('/var/log/nginx/mofu-analytics', /^receipts\.jsonl(?:-[0-9]+(?:\.gz)?)?$/, line => { const row = parseSourceReceipt(line); if (row) receipts.push(row); if (receipts.length > 1000000) throw new Error('Receipt bound exceeded'); });
  const candidates = sourceHistoryCandidates(accesses, receipts);
  if (candidates.length > 5000) throw new Error('Candidate bound exceeded');
  const connection = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, dateStrings: true, connectTimeout: 10000 });
  const changes: { project: string; eventHash: string; referrer: string; sourceParam: string; sourceValue: string; sourceEvidence: 'log_candidate' }[] = [];
  const counts = new Map<string, number>();
  try {
    await connection.query('SET SESSION innodb_lock_wait_timeout = 10');
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query(apply ? 'START TRANSACTION' : 'START TRANSACTION READ ONLY');
    const snapshot = async () => {
      const results = [];
      for (const sql of [
        'SELECT COUNT(*) AS rowsCount,SUM(`pageViews`) AS pv FROM `page_view_aggregates`',
        'SELECT COUNT(*) AS rowsCount,SUM(`pageViews`) AS pv,SUM(`identifiedPageViews`) AS identified FROM `analytics_buckets`',
        'SELECT COUNT(*) AS rowsCount FROM `analytics_visitors`',
        'SELECT COUNT(*) AS rowsCount,SUM(`storedEvents`) AS events FROM `analytics_event_budgets`',
      ]) { const [rows] = await connection.query(sql); results.push(rows); }
      return JSON.stringify(results);
    };
    const before = await snapshot();
    for (const candidate of candidates) {
      const [rows] = await connection.query<mysql.RowDataPacket[]>('SELECT `referrer`,`pageUrl`,`device`,`browser`,`clientIp`,`clientIpSource`,`connectionIp`,`sourceParam`,`sourceValue`,`sourceEvidence`,`type` FROM `analytics_events` WHERE `project` = ? AND `eventHash` = ?' + (apply ? ' FOR UPDATE' : ''), [candidate.project, candidate.eventHash]);
      const row = rows[0];
      if (!row || row.device === 'bot' || row.browser === 'bot' || row.pageUrl !== candidate.pageUrl || row.clientIp !== candidate.clientIp || row.clientIpSource !== candidate.clientIpSource || row.connectionIp !== candidate.connectionIp || row.sourceParam || row.sourceValue || row.sourceEvidence) continue;
      changes.push({ project: candidate.project, eventHash: candidate.eventHash, referrer: row.referrer, sourceParam: candidate.source.param, sourceValue: candidate.source.value, sourceEvidence: 'log_candidate' });
      const group = JSON.stringify([candidate.project, candidate.source.param, candidate.source.value, row.referrer, row.type]);
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    let backup: string | null = null;
    if (apply && changes.length) {
      const directory = '/root/mofu-analytics-source-backups';
      await mkdir(directory, { mode: 0o700, recursive: true });
      backup = `${directory}/${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      // All prior source fields are empty. Back up intended changes before the first write.
      const file = await open(backup, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify({ version: 1, createdAt: new Date().toISOString(), changes }, null, 2)); await file.sync(); }
      finally { await file.close(); }
      const folder = await open(directory, 'r');
      try { await folder.sync(); } finally { await folder.close(); }
      for (const change of changes) {
        const [result] = await connection.execute<mysql.ResultSetHeader>("UPDATE `analytics_events` SET `sourceParam` = ?,`sourceValue` = ?,`sourceEvidence` = 'log_candidate' WHERE `project` = ? AND `eventHash` = ? AND `referrer` = ? AND `sourceParam` = '' AND `sourceValue` = '' AND `sourceEvidence` = ''", [change.sourceParam, change.sourceValue, change.project, change.eventHash, change.referrer]);
        if (result.affectedRows !== 1) throw new Error('Concurrent supplement change');
      }
    }
    if (before !== await snapshot()) throw new Error('Counter invariant changed');
    if (apply) await connection.commit(); else await connection.rollback();
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', candidates: candidates.length, supplemented: changes.length, countersPreserved: true, backup, groups: [...counts].map(([key, events]) => ({ scope: JSON.parse(key), events })) }));
  } catch (error) { await connection.rollback(); throw error; }
  finally { await connection.end(); }
}

if (require.main === module) main().catch(() => { console.error('Source supplement failed; check database state and private backup before retrying.'); process.exitCode = 1; });
