import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertAnonymousAdminSessionIsRejected,
  buildAdminSessionUrl,
  readDotEnvValue,
} from './check-production-auth.mjs';

test('reads the configured API base URL without exposing other values', () => {
  const source = [
    '# production',
    'OTHER_TOKEN=secret',
    'VITE_API_BASE_URL="https://api.example.com/api/v1"',
  ].join('\n');

  assert.equal(readDotEnvValue(source, 'VITE_API_BASE_URL'), 'https://api.example.com/api/v1');
});

test('builds only a credential-free HTTPS admin session endpoint', () => {
  assert.equal(
    buildAdminSessionUrl('https://api.example.com/api/v1/').href,
    'https://api.example.com/api/v1/admin/session',
  );
  assert.throws(
    () => buildAdminSessionUrl('http://api.example.com/api/v1'),
    /credential-free HTTPS/,
  );
  assert.throws(
    () => buildAdminSessionUrl('https://token@api.example.com/api/v1'),
    /credential-free HTTPS/,
  );
});

test('accepts the anonymous Bearer challenge used when admin auth is enabled', async () => {
  const response = new Response(null, {
    status: 401,
    headers: { 'WWW-Authenticate': 'Bearer' },
  });

  await assert.doesNotReject(() => assertAnonymousAdminSessionIsRejected(response));
});

test('blocks a release when production admin authentication is disabled', async () => {
  const response = Response.json({
    code: 0,
    data: { authenticated: true, authRequired: false },
  });

  await assert.rejects(
    () => assertAnonymousAdminSessionIsRejected(response),
    /anonymously accessible/,
  );
});

test('fails closed on unexpected auth responses', async () => {
  await assert.rejects(
    () => assertAnonymousAdminSessionIsRejected(new Response(null, { status: 503 })),
    /received HTTP 503/,
  );
  await assert.rejects(
    () => assertAnonymousAdminSessionIsRejected(new Response(null, { status: 401 })),
    /received HTTP 401/,
  );
});
