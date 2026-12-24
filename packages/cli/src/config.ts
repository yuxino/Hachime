import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { HachimeCliConfig } from './types.js';

export function readEnvValue(env: NodeJS.ProcessEnv, name: string): string {
  return env[`HACHIME_${name}`]?.trim() || env[`MOFU_${name}`]?.trim() || '';
}

export function normalizeApiBaseUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error('请输入 Hachime 的完整 API 地址，例如 http://localhost:2003/api/v1');
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('API 地址仅支持 HTTP(S)，不能包含凭证、参数或片段');
  }
  if (url.pathname === '/') url.pathname = '/api/v1';
  return url.href.replace(/\/+$/, '');
}

export function getCliConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const customPath = readEnvValue(env, 'CONFIG_PATH');
  if (customPath) {
    return path.resolve(customPath);
  }
  return path.join(os.homedir(), '.hachime', 'config.json');
}

export async function readCliConfig(env: NodeJS.ProcessEnv = process.env): Promise<HachimeCliConfig> {
  const configPath = getCliConfigPath(env);
  let raw = await fs.readFile(configPath, 'utf8').catch(() => null);
  if (!raw && !readEnvValue(env, 'CONFIG_PATH')) {
    raw = await fs.readFile(path.join(os.homedir(), '.mofu', 'config.json'), 'utf8').catch(() => null);
  }
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as HachimeCliConfig;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function writeCliConfig(
  next: HachimeCliConfig,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const configPath = getCliConfigPath(env);
  await fs.mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });
  const cleaned: HachimeCliConfig = {};
  if (next.apiBaseUrl?.trim()) cleaned.apiBaseUrl = next.apiBaseUrl.trim().replace(/\/+$/, '');
  if (next.releaseToken?.trim()) cleaned.releaseToken = next.releaseToken.trim();
  if (next.adminToken?.trim()) cleaned.adminToken = next.adminToken.trim();
  await fs.writeFile(configPath, `${JSON.stringify(cleaned, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  await fs.chmod(configPath, 0o600).catch(() => undefined);
  return configPath;
}

export function maskToken(token?: string | null): string {
  if (!token) return '(未配置)';
  if (token.length <= 8) return '***';
  return `${token.slice(0, 4)}...${token.slice(-4)}`;
}
