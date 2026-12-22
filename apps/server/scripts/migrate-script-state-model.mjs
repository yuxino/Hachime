#!/usr/bin/env node

import mysql from 'mysql2/promise';

const APPLY = process.argv.includes('--apply');

function requireEnvironment(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const connection = await mysql.createConnection({
  host: requireEnvironment('DB_HOST'),
  port: Number(process.env.DB_PORT || 3306),
  user: requireEnvironment('DB_USER'),
  password: requireEnvironment('DB_PASSWORD'),
  database: requireEnvironment('DB_NAME'),
});

function normalizeProject(project) {
  return String(project || '').trim().toLowerCase();
}

function toBoolean(value) {
  return value === true || value === 1 || value === '1';
}

function parseProjectList(rawValue) {
  if (!rawValue) {
    return [];
  }

  try {
    const parsed = typeof rawValue === 'string' ? JSON.parse(rawValue) : rawValue;
    if (Array.isArray(parsed)) {
      return Array.from(
        new Set(parsed.map((project) => normalizeProject(project)).filter(Boolean)),
      );
    }
  } catch {
    // ignore malformed legacy payloads and fall back to an empty list
  }

  return [];
}

function hasColumn(columns, name) {
  return columns.some((column) => column.Field === name);
}

function deriveDefaultEnabled(script, hasLegacyMode) {
  if (!hasLegacyMode) {
    return toBoolean(script.defaultEnabled);
  }

  switch (script.globalMode) {
    case 'disabled':
      return false;
    case 'selected-projects':
    case 'current-projects':
      return false;
    case 'project-only':
    case 'all-projects':
    case null:
    case undefined:
      return true;
    default:
      return toBoolean(script.defaultEnabled ?? true);
  }
}

function deriveLegacyEffectiveEnabled(script, project, hasLegacyMode) {
  if (!hasLegacyMode) {
    return toBoolean(script.defaultEnabled);
  }

  switch (script.globalMode) {
    case 'disabled':
      return false;
    case 'selected-projects':
    case 'current-projects':
      return script.selectedProjects.has(project);
    case 'project-only':
    case 'all-projects':
    case null:
    case undefined:
      return true;
    default:
      return true;
  }
}

function describeScript(script) {
  return `${script.id}:${script.name}`;
}

async function getColumns(tableName) {
  const [rows] = await connection.query(`SHOW COLUMNS FROM \`${tableName}\``);
  return rows;
}

async function main() {
  const scriptColumns = await getColumns('script_library');
  const configColumns = await getColumns('project_script_configs');

  const hasDefaultEnabled = hasColumn(scriptColumns, 'defaultEnabled');
  const hasGlobalMode = hasColumn(scriptColumns, 'globalMode');
  const hasGlobalProjects = hasColumn(scriptColumns, 'globalProjects');
  const hasSortOrder = hasColumn(configColumns, 'sortOrder');

  if (!hasDefaultEnabled && APPLY) {
    console.log('Adding script_library.defaultEnabled');
    await connection.query(
      "ALTER TABLE `script_library` ADD COLUMN `defaultEnabled` TINYINT(1) NOT NULL DEFAULT 0 AFTER `defaultInjectPosition`",
    );
  }

  const scriptSelectColumns = [
    '`id`',
    '`name`',
    hasDefaultEnabled || APPLY ? '`defaultEnabled`' : '1 AS `defaultEnabled`',
    hasGlobalMode ? '`globalMode`' : 'NULL AS `globalMode`',
    hasGlobalProjects ? '`globalProjects`' : 'NULL AS `globalProjects`',
  ];

  const [rawScripts] = await connection.query(
    `SELECT ${scriptSelectColumns.join(', ')} FROM \`script_library\` ORDER BY \`id\` ASC`,
  );

  const [rawConfigs] = await connection.query(
    `SELECT \`id\`, \`project\`, \`scriptId\`, \`enabled\`, \`customInjectPosition\`, \`createdAt\`, \`updatedAt\`
     FROM \`project_script_configs\`
     ORDER BY \`updatedAt\` DESC, \`id\` DESC`,
  );

  const [rawProjects] = await connection.query(`
    SELECT DISTINCT project
    FROM (
      SELECT project FROM build_releases
      UNION
      SELECT project FROM project_runtime_configs
      UNION
      SELECT project FROM project_script_configs
    ) AS all_projects
    WHERE project IS NOT NULL AND project <> ''
    ORDER BY project ASC
  `);

  const scripts = rawScripts.map((script) => {
    const selectedProjects = new Set(parseProjectList(script.globalProjects));
    return {
      id: Number(script.id),
      name: String(script.name),
      defaultEnabled: deriveDefaultEnabled(script, hasGlobalMode),
      globalMode: script.globalMode,
      selectedProjects,
    };
  });

  const existingProjects = new Set(
    rawProjects.map((row) => normalizeProject(row.project)).filter(Boolean),
  );

  for (const script of scripts) {
    for (const project of script.selectedProjects) {
      existingProjects.add(project);
    }
  }

  const existingScriptIds = new Set(scripts.map((script) => script.id));
  const duplicateConfigIds = [];
  const staleConfigIds = [];
  const configMap = new Map();

  for (const row of rawConfigs) {
    const project = normalizeProject(row.project);
    const scriptId = row.scriptId == null ? null : Number(row.scriptId);

    if (!project || scriptId == null || !existingScriptIds.has(scriptId)) {
      staleConfigIds.push(Number(row.id));
      continue;
    }

    const key = `${scriptId}:${project}`;
    if (configMap.has(key)) {
      duplicateConfigIds.push(Number(row.id));
      continue;
    }

    configMap.set(key, {
      id: Number(row.id),
      project,
      scriptId,
      enabled: toBoolean(row.enabled),
      customInjectPosition: row.customInjectPosition || null,
    });
  }

  const configDeletes = [...staleConfigIds, ...duplicateConfigIds];
  const configUpdates = [];
  const configInserts = [];
  const perScriptStats = [];

  for (const script of scripts) {
    let enabledCount = 0;
    let keptConfigCount = 0;

    for (const project of existingProjects) {
      const key = `${script.id}:${project}`;
      const existingConfig = configMap.get(key) || null;
      const legacyEffectiveEnabled = existingConfig
        ? existingConfig.enabled
        : deriveLegacyEffectiveEnabled(script, project, hasGlobalMode);
      const customInjectPosition = existingConfig?.customInjectPosition ?? null;
      const shouldKeepConfig =
        legacyEffectiveEnabled !== script.defaultEnabled || Boolean(customInjectPosition);

      if (legacyEffectiveEnabled) {
        enabledCount += 1;
      }

      if (!shouldKeepConfig) {
        if (existingConfig) {
          configDeletes.push(existingConfig.id);
        }
        continue;
      }

      if (existingConfig) {
        keptConfigCount += 1;
        if (
          existingConfig.enabled !== legacyEffectiveEnabled ||
          existingConfig.customInjectPosition !== customInjectPosition
        ) {
          configUpdates.push({
            id: existingConfig.id,
            enabled: legacyEffectiveEnabled,
            customInjectPosition,
          });
        }
        continue;
      }

      keptConfigCount += 1;
      configInserts.push({
        project,
        scriptId: script.id,
        enabled: legacyEffectiveEnabled,
        customInjectPosition,
      });
    }

    perScriptStats.push({
      script,
      enabledCount,
      keptConfigCount,
    });
  }

  console.log(`Mode: ${APPLY ? 'apply' : 'dry-run'}`);
  console.log(`Scripts: ${scripts.length}`);
  console.log(`Projects in scope: ${existingProjects.size}`);
  console.log(`Script defaults to update: ${scripts.length}`);
  console.log(`Config rows to insert: ${configInserts.length}`);
  console.log(`Config rows to update: ${configUpdates.length}`);
  console.log(`Config rows to delete: ${configDeletes.length}`);

  for (const stats of perScriptStats) {
    console.log(
      `- ${describeScript(stats.script)} -> defaultEnabled=${stats.script.defaultEnabled}, enabled=${stats.enabledCount}/${existingProjects.size}, overrides=${stats.keptConfigCount}`,
    );
  }

  if (!APPLY) {
    if (hasGlobalMode || hasGlobalProjects || hasSortOrder) {
      console.log('Legacy columns still present and will be dropped during --apply');
    }
    return;
  }

  await connection.beginTransaction();
  try {
    for (const script of scripts) {
      await connection.query(
        'UPDATE `script_library` SET `defaultEnabled` = ? WHERE `id` = ?',
        [script.defaultEnabled ? 1 : 0, script.id],
      );
    }

    if (configDeletes.length > 0) {
      await connection.query(
        `DELETE FROM \`project_script_configs\` WHERE \`id\` IN (${configDeletes.map(() => '?').join(', ')})`,
        configDeletes,
      );
    }

    for (const update of configUpdates) {
      await connection.query(
        'UPDATE `project_script_configs` SET `enabled` = ?, `customInjectPosition` = ? WHERE `id` = ?',
        [update.enabled ? 1 : 0, update.customInjectPosition, update.id],
      );
    }

    for (const insert of configInserts) {
      await connection.query(
        `INSERT INTO \`project_script_configs\` (
          \`project\`,
          \`scriptId\`,
          \`enabled\`,
          \`customInjectPosition\`
        ) VALUES (?, ?, ?, ?)`,
        [insert.project, insert.scriptId, insert.enabled ? 1 : 0, insert.customInjectPosition],
      );
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  }

  if (hasGlobalMode) {
    console.log('Dropping script_library.globalMode');
    await connection.query('ALTER TABLE `script_library` DROP COLUMN `globalMode`');
  }

  if (hasGlobalProjects) {
    console.log('Dropping script_library.globalProjects');
    await connection.query('ALTER TABLE `script_library` DROP COLUMN `globalProjects`');
  }

  if (hasSortOrder) {
    console.log('Dropping project_script_configs.sortOrder');
    await connection.query('ALTER TABLE `project_script_configs` DROP COLUMN `sortOrder`');
  }

  console.log('Script state model migration completed.');
}

try {
  await main();
} finally {
  await connection.end();
}
