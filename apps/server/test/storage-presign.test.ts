import { afterEach, expect, it, vi } from 'vitest';
import * as environment from '../src/config/env';
import { storageDriverService } from '../src/services/storage-driver.service';

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  ['s3', 'us-east-1', 'http://127.0.0.1:9000', '127.0.0.1:9000'],
  ['cloudflare-r2', 'auto', 'https://account.r2.cloudflarestorage.com', 'sites.account.r2.cloudflarestorage.com'],
  ['tencent-cos', 'ap-guangzhou', '', 'sites.cos.ap-guangzhou.myqcloud.com'],
])('presigns %s uploads without a checksum of an absent body', async (driver, region, endpoint, host) => {
  const env = environment.loadEnvironment({
    NODE_ENV: 'test', DB_TYPE: 'sqlite', STORAGE_DRIVER: driver,
    MOFU_ADMIN_TOKEN: 'test-admin-token', MOFU_RELEASE_TOKEN: 'r'.repeat(40),
    MOFU_ADMIN_ORIGIN: 'https://console.example.com', AUTH_GATE_ENABLED: 'false',
    OSS_REGION: region, OSS_ENDPOINT: endpoint, OSS_BUCKET: 'sites',
    OSS_ACCESS_KEY_ID: 'fixture-id', OSS_ACCESS_KEY_SECRET: 'fixture-key',
    RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com',
  });
  vi.spyOn(environment, 'getEnvironment').mockReturnValue(env);
  const { urls } = await storageDriverService.createPresignedUploadUrls({
      previewId: 'a'.repeat(24),
    project: 'docs', version: 3, buildId: 42, ossPrefix: 'fe-build/docs/3/',
    files: [
      { path: 'assets/入口.js', contentType: 'application/javascript', cacheControl: 'no-store' },
      { path: 'images/lake.avif' },
      { path: 'images/lake.AVIF', contentType: 'application/octet-stream', cacheControl: 'no-cache' },
      { path: 'images/movie.avif', contentType: 'image/avif-sequence' },
      { path: 'images/lake.avif.bin' },
      { path: 'media/demo.WEBM' },
      { path: 'media/track.WEBA', contentType: 'binary/octet-stream' },
      { path: 'media/mic.webm', contentType: 'audio/webm; codecs=opus' },
    ],
  });
  const url = new URL(urls[0].url);
  expect(url.host).toBe(host);
  expect(decodeURIComponent(url.pathname)).toMatch(/\/fe-upload\/a{24}\/assets\/入口\.js$/);
  expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
  expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
  expect(urls[0].headers).toEqual({ 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
  expect(urls.slice(1).map(item => item.headers)).toEqual([
    { 'Content-Type': 'image/avif' },
    { 'Content-Type': 'image/avif', 'Cache-Control': 'no-cache' },
    { 'Content-Type': 'image/avif-sequence' },
    { 'Content-Type': 'application/octet-stream' },
    { 'Content-Type': 'video/webm' },
    { 'Content-Type': 'audio/webm' },
    { 'Content-Type': 'audio/webm; codecs=opus' },
  ]);
  // Only the uploader has the bytes. A computed checksum at this point describes an empty file.
  expect(url.searchParams.has('x-amz-checksum-crc32')).toBe(false);
  expect(url.searchParams.has('x-amz-sdk-checksum-algorithm')).toBe(false);
});
