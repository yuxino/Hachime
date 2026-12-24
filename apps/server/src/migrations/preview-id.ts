import { randomBytes } from 'node:crypto';
import type { Connection, RowDataPacket } from 'mysql2/promise';
import type { DataSource } from 'typeorm';
import { parseProjectRuntimeEnvConfig } from '../config/project-runtime';

const INDEX = 'UQ_build_releases_preview_id';
const MIGRATE = '运行 npm run migrate:preview-id 后重试';
const INVALID_MYSQL = "previewId IS NOT NULL AND (CHAR_LENGTH(previewId) <> 24 OR NOT REGEXP_LIKE(previewId, '^[0-9a-f]{24}$', 'c'))";
const CHECK_MYSQL = `SELECT 1 FROM build_releases WHERE previewId IS NULL OR legacyPreview NOT IN (0,1) OR (${INVALID_MYSQL}) LIMIT 1`;
const LOCK = "CONCAT('hachime:preview:', LEFT(SHA2(DATABASE(), 256), 40))";

type ColumnRow = {
  Field: string; Type: string; Null: string; Collation: string | null; Default?: unknown;
};
type IndexRow = {
  Key_name: string; Column_name: string; Non_unique: number; Sub_part?: number | null;
};

function inspect(columns: ColumnRow[], indexes: IndexRow[]) {
  const column = columns.find(row => row.Field === 'previewId');
  if (column && (column.Type.toLowerCase() !== 'varchar(24)'
    || column.Null !== 'YES' || column.Collation?.toLowerCase() !== 'ascii_bin'
    || column.Default != null)) {
    throw new Error('build_releases.previewId 定义不兼容，请检查 VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL');
  }
  const legacy = columns.find(row => row.Field === 'legacyPreview');
  if (legacy && (!/^tinyint(?:\(1\))?$/i.test(legacy.Type) || legacy.Null !== 'NO' || String(legacy.Default) !== '0')) {
    throw new Error('build_releases.legacyPreview 定义不兼容，请检查 TINYINT(1) NOT NULL DEFAULT 0');
  }
  const unique = indexes.some(row => row.Column_name === 'previewId'
    && Number(row.Non_unique) === 0 && row.Sub_part == null
    && indexes.filter(other => other.Key_name === row.Key_name).length === 1);
  if (!unique && indexes.some(row => row.Key_name === INDEX)) {
    throw new Error(`索引 ${INDEX} 定义不兼容，请人工检查`);
  }
  return { column: Boolean(column), legacy: Boolean(legacy), unique };
}

export function assertPreviewIdSchema(columns: ColumnRow[], indexes: IndexRow[]): void {
  const { column, legacy, unique } = inspect(columns, indexes);
  if (!column || !legacy || !unique) {
    throw new Error(`数据库迁移未完成：缺少 previewId、legacyPreview 或预览唯一索引，${MIGRATE}`);
  }
}

export async function assertPreviewIdsPopulated(source: Pick<DataSource, 'query'>) {
  if ((await source.query(CHECK_MYSQL)).length) throw new Error(`预览标识回填未完成，${MIGRATE}`);
}

async function readSchema(connection: Connection) {
  const [columns] = await connection.query<(RowDataPacket & ColumnRow)[]>('SHOW FULL COLUMNS FROM `build_releases`');
  const [indexes] = await connection.query<(RowDataPacket & IndexRow)[]>('SHOW INDEX FROM `build_releases`');
  return { columns, indexes };
}

type Query = (sql: string, args?: unknown[]) => Promise<Array<Record<string, unknown>>>;

// Only an ID collision is retryable. The conditional update never rewrites a
// locator assigned by a worker or an earlier attempt. Keep original timestamps.
async function backfill(query: Query, preserveUpdatedAt: boolean, sqlite = false) {
  const occupied = new Set(Object.keys(parseProjectRuntimeEnvConfig()));
  const adminOrigin = process.env.MOFU_ADMIN_ORIGIN || process.env.HACHIME_ADMIN_ORIGIN;
  if (adminOrigin) occupied.add(new URL(adminOrigin).hostname.split('.')[0]);
  let lastId = 0;
  for (;;) {
    const page = await query('SELECT id FROM build_releases WHERE previewId IS NULL AND id > ? ORDER BY id LIMIT 250', [lastId]);
    if (!page.length) return;
    if (!lastId) {
      // Very old SQLite files can predate runtime settings or custom domains.
      const tables = sqlite
        ? new Set((await query("SELECT name FROM sqlite_master WHERE type = 'table'")).map(row => row.name))
        : null;
      const readLabels = async (sql: string) => {
        for (const { label } of await query(sql)) occupied.add(String(label).split('.')[0].toLowerCase());
      };
      await readLabels("SELECT DISTINCT project AS label FROM build_releases WHERE project LIKE 'pv-%'");
      if (!tables || tables.has('project_runtime_configs')) {
        await readLabels("SELECT DISTINCT project AS label FROM project_runtime_configs WHERE project LIKE 'pv-%'");
      }
      if (!tables || tables.has('domain_bindings')) {
        await readLabels("SELECT host AS label FROM domain_bindings WHERE host LIKE 'pv-%'");
      }
    }
    for (const row of page) {
      lastId = Number(row.id);
      for (let attempt = 1; ; attempt++) {
        const locator = randomBytes(12).toString('hex');
        if (occupied.has('pv-' + locator)) {
          if (attempt >= 5) throw new Error('无法为历史版本分配预览域名');
          continue;
        }
        try {
          await query('UPDATE build_releases SET previewId = ?' + (preserveUpdatedAt ? ', updatedAt = updatedAt' : '')
            + ' WHERE id = ? AND previewId IS NULL', [locator, lastId]);
          break;
        } catch (error) {
          const code = (error as {code?: string; driverError?: {code?: string}});
          if (attempt >= 5 || !['ER_DUP_ENTRY', 'SQLITE_CONSTRAINT_UNIQUE'].includes(code.code ?? code.driverError?.code ?? '')) throw error;
        }
      }
    }
  }
}

// DDL commits independently in MySQL. Persist the exact pre-upgrade ID set
// before adding columns. Row zero marks a complete snapshot, even on an empty
// instance. A resumed migration cannot grant legacy access to later inserts.
async function snapshotLegacyIds(query: Query, hasColumn: boolean) {
  await query('CREATE TABLE IF NOT EXISTS hachime_preview_legacy_ids (id INT NOT NULL PRIMARY KEY) ENGINE=InnoDB');
  const completed = await query('SELECT id FROM hachime_preview_legacy_ids WHERE id = 0');
  if (!completed.length) {
    await query('INSERT INTO hachime_preview_legacy_ids (id) SELECT id FROM build_releases WHERE id > 0'
      + (hasColumn ? ' AND previewId IS NULL' : '') + ' UNION ALL SELECT 0');
  }
}

export async function runPreviewIdMigration(connection: Connection, mode: 'check' | 'apply' | 'dry-run') {
  const query: Query = async (sql, args) => (await connection.query<RowDataPacket[]>(sql, args))[0];
  const apply = mode === 'apply';
  if (apply && Number((await query(`SELECT GET_LOCK(${LOCK}, 10) AS acquired`))[0]?.acquired) !== 1) {
    throw new Error('无法取得预览迁移锁，请稍后重试');
  }
  try {
    const { columns, indexes } = await readSchema(connection);
    const { column, legacy, unique } = inspect(columns, indexes);
    if (column && (await query(`SELECT 1 FROM build_releases WHERE ${INVALID_MYSQL} LIMIT 1`)).length) {
      throw new Error('现有 previewId 格式不合法，请人工检查');
    }
    const changes: string[] = [];
    if (!column) changes.push('ADD COLUMN `previewId` VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL');
    if (!legacy) changes.push('ADD COLUMN `legacyPreview` TINYINT(1) NOT NULL DEFAULT 0');
    if (!unique) changes.push(`ADD UNIQUE INDEX \`${INDEX}\` (\`previewId\`)`);
    if (mode === 'check') assertPreviewIdSchema(columns, indexes);
    if (mode === 'dry-run') {
      const [pending] = await query('SELECT COUNT(*) AS pending FROM build_releases' + (column ? ' WHERE previewId IS NULL' : ''));
      if (Number(pending.pending)) changes.push(`Backfill ${pending.pending} preview IDs`);
      return changes;
    }
    if (apply && changes.length) {
      if (!legacy) await snapshotLegacyIds(query, column);
      await query('ALTER TABLE `build_releases` ' + changes.join(', '));
      const updated = await readSchema(connection);
      assertPreviewIdSchema(updated.columns, updated.indexes);
    }
    if (apply) {
      const preserveUpdatedAt = columns.some(row => row.Field === 'updatedAt');
      const snapshot = await query("SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'hachime_preview_legacy_ids'");
      if (snapshot.length) {
        await query('UPDATE build_releases AS b JOIN hachime_preview_legacy_ids AS legacy_ids ON b.id = legacy_ids.id'
          + ' SET b.legacyPreview = 1' + (preserveUpdatedAt ? ', b.updatedAt = b.updatedAt' : '')
          + ' WHERE b.previewId IS NULL AND b.id > 0');
      }
      await backfill(query, preserveUpdatedAt);
      if (snapshot.length) await query('DELETE FROM hachime_preview_legacy_ids WHERE id > 0');
    }
    if ((await query(CHECK_MYSQL)).length) throw new Error(`预览标识回填未完成，${MIGRATE}`);
    return changes;
  } finally {
    if (apply) await query(`SELECT RELEASE_LOCK(${LOCK})`);
  }
}

export async function migrateSqlitePreviewId(source: DataSource): Promise<void> {
  await source.transaction(async manager => {
    const columns = await manager.query('PRAGMA table_info("build_releases")') as Array<{
      name: string; type: string; notnull: number; dflt_value: string | null;
    }>;
    if (!columns.length) return; // Fresh installs are created by synchronize().
    const field = columns.find(row => row.name === 'previewId');
    if (field && (field.type.toLowerCase() !== 'varchar(24)' || field.notnull || field.dflt_value != null)) {
      throw new Error('SQLite build_releases.previewId 定义不兼容，请人工检查');
    }
    if (!field) await manager.query('ALTER TABLE "build_releases" ADD COLUMN "previewId" varchar(24)');
    const legacy = columns.find(row => row.name === 'legacyPreview');
    if (!legacy) {
      // SQLite serializes writers across this whole transaction, including DDL.
      await manager.query('ALTER TABLE "build_releases" ADD COLUMN "legacyPreview" boolean NOT NULL DEFAULT 0');
      await manager.query('UPDATE build_releases SET legacyPreview = 1 WHERE previewId IS NULL');
    } else if (!legacy.notnull || String(legacy.dflt_value) !== '0') {
      throw new Error('SQLite build_releases.legacyPreview 定义不兼容，请人工检查');
    }
    await manager.query(`CREATE UNIQUE INDEX IF NOT EXISTS "${INDEX}" ON "build_releases" ("previewId")`);
    const [index] = await manager.query("SELECT * FROM pragma_index_list('build_releases') WHERE name = ?", [INDEX]);
    const indexed = await manager.query('SELECT * FROM pragma_index_info(?)', [INDEX]);
    if (index?.unique !== 1 || index.partial || indexed.length !== 1 || indexed[0].name !== 'previewId') {
      throw new Error(`SQLite 索引 ${INDEX} 定义不兼容，请人工检查`);
    }
    await backfill((sql, args) => manager.query(sql, args), false, true);
    const invalid = await manager.query(
      "SELECT 1 FROM build_releases WHERE previewId IS NULL OR length(previewId) <> 24 OR previewId GLOB '*[^0-9a-f]*' OR legacyPreview NOT IN (0,1) LIMIT 1",
    );
    if (invalid.length) throw new Error('SQLite 现有预览数据不合法，请人工检查');
  });
}
