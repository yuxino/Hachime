import { describe, expect, it } from 'vitest';
import { loadEnvironment } from '../src/config/env';

const environment = {
  NODE_ENV: 'production', MOFU_ADMIN_TOKEN: 'test-admin-token',
  MOFU_RELEASE_TOKEN: 'test-release-token-of-at-least-32-characters',
  MOFU_ADMIN_ORIGIN: 'https://hachime.example.com',
  DB_HOST: 'localhost', DB_USER: 'test', DB_PASSWORD: 'test', DB_NAME: 'test',
  OSS_REGION: 'test', OSS_BUCKET: 'test', OSS_ACCESS_KEY_ID: 'test', OSS_ACCESS_KEY_SECRET: 'test',
  RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com', AUTH_GATE_ENABLED: 'false',
};

describe('production authentication and analytics configuration', () => {
  it.each(['false', '0'])('rejects disabled production API authentication (%s)', (value) => {
    expect(() => loadEnvironment({ ...environment, MOFU_ADMIN_AUTH_ENABLED: value }))
      .toThrow('生产环境必须启用 MOFU_ADMIN_AUTH_ENABLED');
  });
  it('keeps explicit local development mode compatible', () => {
    expect(loadEnvironment({ ...environment, NODE_ENV: 'development', MOFU_ADMIN_AUTH_ENABLED: 'false' }).adminAuthEnabled).toBe(false);
  });
  it('defaults collection off and requires a valid explicit flag', () => {
    expect(loadEnvironment(environment).analyticsEnabled).toBe(false);
    expect(loadEnvironment({ ...environment, ANALYTICS_ENABLED: 'true' }).analyticsEnabled).toBe(true);
    expect(() => loadEnvironment({ ...environment, ANALYTICS_ENABLED: 'yes' })).toThrow('布尔环境变量');
  });
  it('accepts only supported explicit HTTPS providers and requires an IPinfo Core token', () => {
    expect(loadEnvironment(environment).analyticsGeoProvider).toBeNull();
    expect(loadEnvironment({ ...environment, ANALYTICS_GEO_PROVIDER: 'ipwhois' }).analyticsGeoProvider).toBe('ipwhois');
    expect(() => loadEnvironment({ ...environment, ANALYTICS_GEO_PROVIDER: 'ipinfo' })).toThrow('IPINFO_TOKEN');
    expect(loadEnvironment({ ...environment, ANALYTICS_GEO_PROVIDER: 'ipinfo', IPINFO_TOKEN: 'test-token123' }).analyticsGeoProvider).toBe('ipinfo');
    expect(() => loadEnvironment({ ...environment, ANALYTICS_GEO_PROVIDER: 'http://untrusted.test' })).toThrow('ANALYTICS_GEO_PROVIDER');
    expect(() => loadEnvironment({ ...environment, IPINFO_TOKEN: 'secret\nheader' })).toThrow('IPINFO_TOKEN');
    expect(() => loadEnvironment({ ...environment, ANALYTICS_GEO_DAILY_LIMIT: '100001' })).toThrow('ANALYTICS_GEO_DAILY_LIMIT');
  });
});
