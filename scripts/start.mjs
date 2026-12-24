#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serverEntry = resolve(root, 'apps/server/dist/app.js');
const consoleIndex = resolve(root, 'apps/console/dist/index.html');

if (!existsSync(serverEntry) || !existsSync(consoleIndex)) {
  console.error('未找到构建产物。请先在仓库根目录运行 npm run build。');
  process.exit(1);
}

const env = {
  ...process.env,
  NODE_ENV: process.env.NODE_ENV?.trim() || 'production',
  PORT: process.env.PORT?.trim() || '2003',
  MOFU_SETUP_ENABLED: process.env.MOFU_SETUP_ENABLED?.trim() || process.env.HACHIME_SETUP_ENABLED?.trim() || 'true',
  MOFU_DATA_DIR: process.env.MOFU_DATA_DIR?.trim() || process.env.HACHIME_DATA_DIR?.trim() || resolve(root, 'data'),
  MOFU_CONSOLE_DIST_DIR:
    process.env.MOFU_CONSOLE_DIST_DIR?.trim() || process.env.HACHIME_CONSOLE_DIST_DIR?.trim() || resolve(root, 'apps/console/dist'),
};

const child = spawn(process.execPath, [serverEntry], {
  cwd: resolve(root, 'apps/server'),
  env,
  stdio: 'inherit',
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
