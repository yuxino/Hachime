import axios, { AxiosRequestConfig, AxiosResponse } from 'axios';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import express from 'express';
import { getEnvironment } from '../config/env';
import { resolveLocalObjectPath } from '../services/storage-driver.service';

const LOCAL_RELEASE_PREFIX = '/__local-releases/';

// Local Disk files are read straight from disk: the stored public URL points at the
// externally visible origin, which may not be reachable from inside the container
// (for example when Docker publishes the port on a different host port).
async function readLocalRelease<T>(url: string, config: AxiosRequestConfig): Promise<AxiosResponse<T> | null> {
  const env = getEnvironment();
  if (env.storage.driver !== 'local') return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!parsed.pathname.startsWith(LOCAL_RELEASE_PREFIX)) return null;
  const relative = decodeURIComponent(parsed.pathname.slice(LOCAL_RELEASE_PREFIX.length));
  const target = resolveLocalObjectPath(env.storage.localRootDir, relative);
  let data: unknown;
  try {
    if (!(await stat(target)).isFile()) throw new Error('Not a regular file');
    data = config.responseType === 'stream'
      ? createReadStream(target)
      : await readFile(target, config.responseType === 'arraybuffer' ? null : 'utf8');
  } catch {
    // Static path candidates and SPA fallbacks use the same 404 contract as HTTP.
    throw new axios.AxiosError('Local release object not found', 'ERR_BAD_REQUEST',
      undefined, undefined, { status: 404 } as AxiosResponse);
  }
  return {
    data: data as T, status: 200, statusText: 'OK',
    headers: { 'content-type': express.static.mime.lookup(target) },
    config: {},
  } as AxiosResponse<T>;
}

export function buildManagedReleaseRequestConfig(
  config: AxiosRequestConfig = {},
): AxiosRequestConfig {
  return {
    ...config,
    maxRedirects: 0,
    validateStatus: (status) => status >= 200 && status < 300,
  };
}

export async function fetchManagedRelease<T = any>(
  url: string,
  config: AxiosRequestConfig = {},
): Promise<AxiosResponse<T>> {
  const local = await readLocalRelease<T>(url, config);
  if (local) return local;
  return axios.get<T>(url, buildManagedReleaseRequestConfig(config));
}
