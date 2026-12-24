#!/usr/bin/env node
import mysql from 'mysql2/promise';
import { runPreviewGrantMigration } from '../migrations/preview-grant';

function required(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !['--check', '--apply'].includes(args[0]))) {
    throw new Error('Expected --check, --apply or no argument for a dry run.');
  }
  const port = Number(process.env.DB_PORT || '3306');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DB_PORT');
  const db = await mysql.createConnection({
    host: required('DB_HOST'),
    port,
    user: required('DB_USER'),
    password: required('DB_PASSWORD'),
    database: required('DB_NAME'),
    charset: 'utf8mb4',
  });
  try {
    console.log(
      await runPreviewGrantMigration(db, args[0] === '--apply' ? 'apply' : args[0] ? 'check' : 'plan'),
    );
  } finally {
    await db.end();
  }
}

main().catch((error: unknown) => {
  console.error(
    'Preview grant migration failed.',
    error instanceof Error ? error.message : 'Unknown database error',
  );
  process.exitCode = 1;
});
