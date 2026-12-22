import type { Connection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { normalizeReleaseRequestKey } from '../config/release';

const RELEASE_REQUEST_KEY_INDEX = 'UQ_build_releases_project_request_key';

type ReleaseRequestKeyMigrationRow = {
  id: number;
  project: string;
  requestKey: string | null;
  buildInfo: unknown;
};

type ColumnRow = RowDataPacket & {
  Field: string;
  Type: string;
  Collation: string | null;
  Null: 'YES' | 'NO';
};

type IndexRow = RowDataPacket & {
  Key_name: string;
  Non_unique: number;
  Seq_in_index: number;
  Column_name: string;
};

type ReleaseRequestKeyMigrationPlan = {
  rows: number;
  legacyKeys: number;
  existingKeys: number;
  updates: Array<{ id: number; requestKey: string }>;
};

function normalizeLegacyRequestKey(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  try {
    return normalizeReleaseRequestKey(value);
  } catch {
    return null;
  }
}

export function extractLegacyReleaseRequestKey(buildInfo: unknown): string | null {
  let parsed = buildInfo;
  if (typeof buildInfo === 'string') {
    try {
      parsed = JSON.parse(buildInfo);
    } catch {
      return null;
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  return normalizeLegacyRequestKey(
    (parsed as Record<string, unknown>).releaseRequestKey,
  );
}

export function planReleaseRequestKeyMigration(
  rows: ReleaseRequestKeyMigrationRow[],
): ReleaseRequestKeyMigrationPlan {
  const owners = new Map<string, number[]>();
  const updates: Array<{ id: number; requestKey: string }> = [];
  let legacyKeys = 0;
  let existingKeys = 0;

  for (const row of rows) {
    let effectiveKey: string | null = null;
    if (row.requestKey !== null && row.requestKey !== undefined) {
      const normalized = normalizeLegacyRequestKey(row.requestKey);
      if (!normalized || normalized !== row.requestKey) {
        throw new Error(`build_releases.id=${row.id} 的现有 requestKey 格式不合法`);
      }
      effectiveKey = normalized;
      existingKeys += 1;
    } else {
      const legacyKey = extractLegacyReleaseRequestKey(row.buildInfo);
      if (legacyKey) {
        effectiveKey = legacyKey;
        legacyKeys += 1;
        updates.push({ id: row.id, requestKey: legacyKey });
      }
    }

    if (!effectiveKey) {
      continue;
    }

    // Project names are canonicalized to lower case by the service, and existing MySQL
    // installations generally use a case-insensitive collation for this column.
    const uniquenessKey = `${String(row.project).toLowerCase()}\0${effectiveKey}`;
    const ids = owners.get(uniquenessKey) || [];
    ids.push(Number(row.id));
    owners.set(uniquenessKey, ids);
  }

  const duplicates = Array.from(owners.entries()).filter(([, ids]) => ids.length > 1);
  if (duplicates.length > 0) {
    const detail = duplicates
      .map(([key, ids]) => `${key.replace('\0', ' / ')} -> ids ${ids.join(',')}`)
      .join('; ');
    throw new Error(`检测到重复的项目 requestKey，迁移已停止: ${detail}`);
  }

  return {
    rows: rows.length,
    legacyKeys,
    existingKeys,
    updates,
  };
}

function hasCompatibleRequestKeyColumn(columns: ColumnRow[]): boolean {
  const column = columns.find((item) => item.Field === 'requestKey');
  return Boolean(
    column &&
      column.Type.toLowerCase() === 'varchar(200)' &&
      column.Collation?.toLowerCase() === 'ascii_bin' &&
      column.Null === 'YES',
  );
}

function findUniqueRequestKeyIndex(indexes: IndexRow[]): IndexRow[] | null {
  const groups = new Map<string, IndexRow[]>();
  for (const index of indexes) {
    const entries = groups.get(index.Key_name) || [];
    entries.push(index);
    groups.set(index.Key_name, entries);
  }

  for (const entries of groups.values()) {
    const ordered = [...entries].sort((left, right) => left.Seq_in_index - right.Seq_in_index);
    if (
      ordered.every((entry) => Number(entry.Non_unique) === 0) &&
      ordered.map((entry) => entry.Column_name).join(',') === 'project,requestKey'
    ) {
      return ordered;
    }
  }

  return null;
}

export function assertReleaseRequestKeySchema(
  columns: Array<Pick<ColumnRow, 'Field' | 'Type' | 'Collation' | 'Null'>>,
  indexes: Array<Pick<IndexRow, 'Key_name' | 'Non_unique' | 'Seq_in_index' | 'Column_name'>>,
): void {
  if (!hasCompatibleRequestKeyColumn(columns as ColumnRow[])) {
    throw new Error(
      '数据库迁移未完成：build_releases.requestKey 必须是 nullable VARCHAR(200) CHARACTER SET ascii COLLATE ascii_bin',
    );
  }

  if (!findUniqueRequestKeyIndex(indexes as IndexRow[])) {
    throw new Error(
      '数据库迁移未完成：build_releases 缺少 (project, requestKey) 唯一索引',
    );
  }
}

async function getColumns(connection: Connection): Promise<ColumnRow[]> {
  const [rows] = await connection.query<ColumnRow[]>(
    'SHOW FULL COLUMNS FROM `build_releases`',
  );
  return rows;
}

async function getIndexes(connection: Connection): Promise<IndexRow[]> {
  const [rows] = await connection.query<IndexRow[]>('SHOW INDEX FROM `build_releases`');
  return rows;
}

async function getReleaseRows(
  connection: Connection,
  hasRequestKeyColumn: boolean,
): Promise<ReleaseRequestKeyMigrationRow[]> {
  const requestKeySelect = hasRequestKeyColumn
    ? '`requestKey`'
    : 'NULL AS `requestKey`';
  const [rows] = await connection.query<Array<RowDataPacket & ReleaseRequestKeyMigrationRow>>(
    `SELECT \`id\`, \`project\`, ${requestKeySelect}, \`buildInfo\`
       FROM \`build_releases\`
       ORDER BY \`id\` ASC`,
  );

  return rows.map((row) => ({
    id: Number(row.id),
    project: String(row.project),
    requestKey: row.requestKey == null ? null : String(row.requestKey),
    buildInfo: row.buildInfo,
  }));
}

export async function assertReleaseRequestKeyMigrationComplete(
  connection: Connection,
): Promise<void> {
  const columns = await getColumns(connection);
  const indexes = await getIndexes(connection);
  assertReleaseRequestKeySchema(columns, indexes);

  const rows = await getReleaseRows(connection, true);
  const plan = planReleaseRequestKeyMigration(rows);
  if (plan.updates.length > 0) {
    throw new Error('数据库迁移未完成：仍有 legacy requestKey 等待回填');
  }
}

export async function runReleaseRequestKeyMigration(
  connection: Connection,
  apply: boolean,
  log: (message: string) => void = console.log,
): Promise<ReleaseRequestKeyMigrationPlan> {
  let columns = await getColumns(connection);
  const initiallyHasColumn = columns.some((column) => column.Field === 'requestKey');
  const initialRows = await getReleaseRows(connection, initiallyHasColumn);
  const initialPlan = planReleaseRequestKeyMigration(initialRows);

  log(`Mode: ${apply ? 'apply' : 'dry-run'}`);
  log(`Rows scanned: ${initialPlan.rows}`);
  log(`Existing request keys: ${initialPlan.existingKeys}`);
  log(`Legacy request keys to backfill: ${initialPlan.updates.length}`);

  const initialIndexes = await getIndexes(connection);
  const columnReady = hasCompatibleRequestKeyColumn(columns);
  const indexReady = Boolean(findUniqueRequestKeyIndex(initialIndexes));
  log(`Column ready: ${columnReady ? 'yes' : 'no'}`);
  log(`Unique index ready: ${indexReady ? 'yes' : 'no'}`);

  if (!apply) {
    return initialPlan;
  }

  if (!initiallyHasColumn) {
    log('Adding build_releases.requestKey');
    await connection.query(
      'ALTER TABLE `build_releases` ADD COLUMN `requestKey` VARCHAR(200) CHARACTER SET ascii COLLATE ascii_bin NULL AFTER `version`',
    );
  } else if (!columnReady) {
    log('Normalizing build_releases.requestKey definition');
    await connection.query(
      'ALTER TABLE `build_releases` MODIFY COLUMN `requestKey` VARCHAR(200) CHARACTER SET ascii COLLATE ascii_bin NULL',
    );
  }

  columns = await getColumns(connection);
  let indexes = await getIndexes(connection);
  const namedIndex = indexes.filter((index) => index.Key_name === RELEASE_REQUEST_KEY_INDEX);
  if (namedIndex.length > 0 && !findUniqueRequestKeyIndex(namedIndex)) {
    throw new Error(`${RELEASE_REQUEST_KEY_INDEX} 已存在但定义不正确，请先人工检查`);
  }

  if (!findUniqueRequestKeyIndex(indexes)) {
    log(`Adding ${RELEASE_REQUEST_KEY_INDEX}`);
    await connection.query(
      `ALTER TABLE \`build_releases\` ADD UNIQUE INDEX \`${RELEASE_REQUEST_KEY_INDEX}\` (\`project\`, \`requestKey\`)`,
    );
  }

  // Re-read after DDL so a safely resumed migration and rows written during the preflight are
  // both included. Updates are intentionally autocommitted: MySQL DDL is non-transactional and
  // the unique index makes every partial run safe to resume.
  const rowsAfterDdl = await getReleaseRows(connection, true);
  const planAfterDdl = planReleaseRequestKeyMigration(rowsAfterDdl);
  for (const update of planAfterDdl.updates) {
    const [result] = await connection.execute<ResultSetHeader>(
      'UPDATE `build_releases` SET `requestKey` = ? WHERE `id` = ? AND `requestKey` IS NULL',
      [update.requestKey, update.id],
    );
    if (result.affectedRows > 1) {
      throw new Error(`build_releases.id=${update.id} 回填影响了异常数量的行`);
    }
  }

  const finalRows = await getReleaseRows(connection, true);
  const finalPlan = planReleaseRequestKeyMigration(finalRows);
  if (finalPlan.updates.length > 0) {
    throw new Error('仍有 legacy requestKey 未完成回填，请暂停发布流量后重跑迁移');
  }

  indexes = await getIndexes(connection);
  assertReleaseRequestKeySchema(columns, indexes);
  log(`Backfilled request keys: ${planAfterDdl.updates.length}`);
  log('Release request key migration completed.');
  return finalPlan;
}
