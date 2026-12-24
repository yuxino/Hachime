#!/usr/bin/env node
import mysql from 'mysql2/promise';
import { runPreviewIdMigration } from '../migrations/preview-id';

function required(key: string): string {
  const value = process.env[key];
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !['--check', '--apply', '--dry-run'].includes(args[0]))) {
    throw new Error('Use --check, --apply or --dry-run');
  }
  const mode = args[0] === '--apply' ? 'apply' : args[0] === '--check' ? 'check' : 'dry-run';
  const port = Number(process.env.DB_PORT || '3306');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DB_PORT');
  const connection = await mysql.createConnection({
    host: required('DB_HOST'), port, user: required('DB_USER'),
    password: required('DB_PASSWORD'), database: required('DB_NAME'),
    charset: 'utf8mb4', connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS || 10000),
  });
  try {
    const changes = await runPreviewIdMigration(connection, mode);
    console.log(`Preview ID migration (${mode})`, changes.length ? changes.join(', ') : 'schema ready');
  } finally {
    await connection.end();
  }
}

main().catch(error => {
  console.error('Preview ID migration failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
