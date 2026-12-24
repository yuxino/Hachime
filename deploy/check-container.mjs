// Run inside a disposable CI container, with no ports exposed. Never print credentials.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const phase = process.argv[2];
assert.ok(phase === 'setup' || phase === 'restart');
const origin = 'http://127.0.0.1:' + (process.env.PORT || '2003');
const request = (path, init) => fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(5000), ...init });
const ready = { status: 'ok', database: 'connected' };

for (let attempt = 0; ; attempt++) {
  try {
    const response = await request('/readyz');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), phase === 'setup'
      ? { status: 'setup_required', database: 'unconfigured' }
      : ready);
    break;
  } catch (error) {
    if (error.cause?.code !== 'ECONNREFUSED' || attempt >= 60) throw error;
    await delay(500);
  }
}

if (phase === 'setup') {
  assert.ok(process.env.MOFU_SETUP_TOKEN);
  const response = await request('/api/v1/setup/complete', {
    method: 'POST',
    headers: { 'X-Setup-Token': process.env.MOFU_SETUP_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ adminOrigin: origin }),
  });
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.databaseType, 'sqlite');
  assert.equal(data.storageDriver, 'local');
  if (process.argv[3] === '--measure') {
    await (await import('file:///tmp/measure-spa.mjs')).measure(origin, data);
  }
  assert.deepEqual(await (await request('/readyz')).json(), ready);
}

// The CI workflows copy the sampler into the disposable container before
// setup. Docker restart retains it, while standalone console checks omit it.
if (phase === 'restart' && existsSync('/tmp/measure-spa.mjs')) {
  await (await import('file:///tmp/measure-spa.mjs')).verifyRecovery(origin, 'restart');
}

const html = await request('/');
assert.equal(html.status, 200);
const src = (await html.text()).match(/<script[^>]+src="([^"]+\.js)"/)?.[1];
assert.ok(src?.startsWith('/assets/'));
const entry = await request(src);
assert.equal(entry.status, 200);
assert.match(entry.headers.get('content-type'), /javascript/);
console.log('Hachime container check passed (' + phase + ')');
