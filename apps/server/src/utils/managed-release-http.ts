import axios, { AxiosRequestConfig, AxiosResponse } from 'axios';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import express from 'express';
import { getEnvironment } from '../config/env';
import { resolveLocalObjectPath } from '../services/storage-driver.service';
import { localByteRange } from './webm-range';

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
  const headers: Record<string, string> = { 'content-type': express.static.mime.lookup(target) };
  let status = 200;
  try {
    const file = await stat(target);
    if (!file.isFile()) throw new Error('Not a regular file');
    if (config.responseType !== 'stream') {
      data = await readFile(target, config.responseType === 'arraybuffer' ? null : 'utf8');
    } else if (/\.web[ma]$/i.test(target)) {
      headers['accept-ranges'] = 'bytes';
      headers['content-length'] = String(file.size);
      const range = config.headers?.Range;
      if (typeof range === 'string') {
        const span = localByteRange(range, file.size);
        if (!span) {
          throw new axios.AxiosError('Range not satisfiable', 'ERR_BAD_REQUEST', undefined, undefined, {
            status: 416, statusText: 'Range Not Satisfiable', headers: { 'content-range': 'bytes */' + file.size },
            data: null, config: { headers: new axios.AxiosHeaders() },
          });
        }
        status = 206;
        headers['content-range'] = `bytes ${span.start}-${span.end}/${file.size}`;
        headers['content-length'] = String(span.end - span.start + 1);
        data = createReadStream(target, span);
      } else {
        data = config.method === 'HEAD' ? Readable.from([]) : createReadStream(target);
      }
    } else {
      data = createReadStream(target);
    }
  } catch (error) {
    if (axios.isAxiosError(error)) throw error;
    // Static path candidates and SPA fallbacks use the same 404 contract as HTTP.
    throw new axios.AxiosError('Local release object not found', 'ERR_BAD_REQUEST',
      undefined, undefined, { status: 404 } as AxiosResponse);
  }
  return {
    data: data as T, status, statusText: status === 206 ? 'Partial Content' : 'OK',
    headers,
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
  if (config.method === 'HEAD') return axios.head<T>(url, buildManagedReleaseRequestConfig(config));
  return axios.get<T>(url, buildManagedReleaseRequestConfig(config));
}
