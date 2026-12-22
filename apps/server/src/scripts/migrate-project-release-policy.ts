#!/usr/bin/env node

import mysql from 'mysql2/promise';
import {
  assertProjectReleasePolicyMigrationComplete,
  runProjectReleasePolicyMigration,
} from '../migrations/project-release-policy';

function requireEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function databasePort(): number {
  const rawValue = process.env.DB_PORT?.trim() || '3306';
  if (!/^\d+$/.test(rawValue)) {
    throw new Error('DB_PORT must be a positive integer');
  }

  const value = Number(rawValue);
  if (!Number.isSafeInteger(value) || value <= 0 || value > 65535) {
    throw new Error('DB_PORT must be a positive integer no greater than 65535');
  }
  return value;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const check = process.argv.includes('--check');
  if (apply && check) {
    throw new Error('--apply and --check cannot be used together');
  }

  const connection = await mysql.createConnection({
    host: requireEnvironment('DB_HOST'),
    port: databasePort(),
    user: requireEnvironment('DB_USER'),
    password: requireEnvironment('DB_PASSWORD'),
    database: requireEnvironment('DB_NAME'),
    charset: 'utf8mb4',
    connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS || 10000),
  });

  try {
    await runProjectReleasePolicyMigration(connection, apply);
    if (check) {
      await assertProjectReleasePolicyMigrationComplete(connection);
      console.log('Project release-policy schema check passed.');
    } else if (!apply) {
      console.log('Dry-run only. Re-run with --apply to change the schema.');
    }
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error('Project release-policy migration failed:', error);
  process.exitCode = 1;
});
