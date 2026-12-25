import assert from 'node:assert/strict';

const script = '/__hachime/debug/console.js';
const session = '/__hachime/debug/session';
const navigation = { Accept: 'text/html', 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' };
const cookieOf = response => response.headers['set-cookie'][0].split(';')[0];

// The same staged files are reachable via a share, a debug session and a real canary rule.
export async function checkMobileDebug({ api, admin, releaseToken, candidate, gateway, exchange }) {
  const target = { project: 'demo', version: candidate.version };
  const live = 'demo.localhost';
  async function control({ debug = true, method = 'POST', extra, headers = admin, expected = 200 } = {}) {
    const result = await fetch(api + '/admin/previews' + (debug ? '/debug' : ''), {
      method, headers, body: JSON.stringify({ ...target, ...(debug && { previewId: candidate.previewId }), ...extra }),
    });
    assert.equal(result.status, expected);
    if (expected === 200) {
      assert.match(result.headers.get('cache-control'), /no-store/);
      return (await result.json()).data;
    }
  }
  const status = async () => (await control({ extra: { status: true } })).state;
  const read = (host, path, cookie = '') => gateway(host, path, {
    method: path === session ? 'HEAD' : 'GET',
    headers: { Cookie: cookie, ...(path === script || path === session ? {} : navigation) },
  });
  async function ordinary(host, cookie, version, path = '/') {
    const response = await read(host, path, cookie);
    assert.equal(response.status, 200);
    assert.match(response.body, version);
    assert.doesNotMatch(response.body, /__hachime\/debug\//);
    assert.equal((await read(host, script, cookie)).status, 404);
  }
  async function denied(host, cookie) {
    for (const path of ['/', script, session, '/app.js']) {
      assert.equal((await read(host, path, cookie)).status, 404, 'Expected access denied on ' + path);
    }
  }
  async function connect(access) {
    const attempts = await Promise.all([exchange(access), exchange(access)]);
    assert.deepEqual(attempts.map(result => result.status).sort(), [204, 404]);
    const success = attempts.find(result => result.status === 204);
    const setCookie = success.headers['set-cookie'][0];
    assert.ok(setCookie.includes('HttpOnly') && !/Domain=/i.test(setCookie));
    assert.equal(await status(), 'connected');
    return cookieOf(success);
  }

  await control({ headers: { ...admin, Authorization: 'Bearer ' + releaseToken }, expected: 403 });
  await control({ extra: { version: 2 }, expected: 404 });
  await control({ extra: { previewId: undefined }, expected: 400 });
  const share = new URL((await control({ debug: false, extra: { mode: 'share' } })).url);
  const visitor = cookieOf(await exchange(share));
  const other = new URL((await control({ debug: false, extra: { project: 'review', version: 2, mode: 'private' } })).url);
  const old = new URL((await control()).url);
  const before = Date.now();
  const ticket = await control();
  const issuedAt = Date.parse(ticket.expiresAt) - 10 * 60_000;
  assert.ok(issuedAt >= before && issuedAt <= Date.now());
  const debug = new URL(ticket.url);
  assert.ok(debug.hostname.startsWith('pv-' + candidate.previewId + '-'));
  assert.match(debug.hostname, /^pv-[a-f0-9]{24}-[a-f0-9]{24}\.localhost$/);
  assert.notEqual(old.host, debug.host);
  assert.equal((await exchange(old)).status, 404);
  assert.equal((await exchange(share, debug.hash.slice(1))).status, 404);
  assert.equal(await status(), 'waiting');
  await denied(debug.host);
  await denied(debug.host, visitor);
  const cookie = await connect(debug);
  assert.equal((await read(share.host, '/', cookie)).status, 404);
  assert.equal((await read(other.host, '/', cookie)).status, 404);
  await ordinary(other.host, cookieOf(await exchange(other)), /Next draft/);
  for (const path of ['/', '/deep/link', '/index.html', '/api/v1/releases/index']) {
    const page = await read(debug.host, path, cookie);
    assert.equal(page.status, 200);
    assert.match(page.headers['cache-control'], /no-store/);
    assert.match(page.body, /Unpublished/);
    const injection = page.body.indexOf('src="' + script + '"');
    assert.ok(injection >= 0 && injection < page.body.indexOf('src="/app.js"'));
  }
  const asset = await read(debug.host, script, cookie);
  assert.equal(asset.status, 200);
  assert.match(asset.headers['content-type'], /javascript/);
  assert.match(asset.headers['cache-control'], /no-store/);
  assert.match(asset.body, /__hachime\/debug\//);
  assert.equal((await read(debug.host, session, cookie)).status, 204);
  await ordinary(share.host, visitor, /Unpublished/);
  await ordinary(live, '', /Version 2/, '/stable');
  await ordinary(live, cookie, /Unpublished/, '/canary');
  const replacement = new URL((await control()).url);
  await denied(debug.host, cookie);
  const replacementCookie = await connect(replacement);
  await control({ method: 'DELETE' });
  assert.equal(await status(), 'inactive');
  await denied(replacement.host, replacementCookie);
  await ordinary(share.host, visitor, /Unpublished/);
  const second = new URL((await control()).url);
  const secondCookie = await connect(second);
  await control({ debug: false, method: 'DELETE' });
  await denied(second.host, secondCookie);
  assert.equal((await read(share.host, '/', visitor)).status, 404);

  const last = new URL((await control()).url);
  const lastCookie = await connect(last);
  return async version => {
    await ordinary(live, lastCookie, version);
    await denied(last.host, lastCookie);
    await control({ expected: 409 });
  };
}
