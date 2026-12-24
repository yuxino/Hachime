// Disposable Linux cgroup v2 sample. The driver and service share the CPU and
// memory limits. VmRSS is a point-in-time reading of the server alone.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'node:http';

function serviceRssBytes() {
  // The runtime image starts "node dist/app.js" as PID 1. Do not accidentally
  // report this docker exec driver's RSS or an init process after an image change.
  const [command, entry] = readFileSync('/proc/1/cmdline', 'utf8').split('\0');
  assert.ok(/(?:^|\/)node$/.test(command) && /(?:^|\/)dist\/app\.js$/.test(entry), 'Expected Hachime as PID 1');
  const rss = readFileSync('/proc/1/status', 'utf8').match(/^VmRSS:\s+(\d+)\s+kB$/m);
  assert.ok(rss && Number(rss[1]) > 0, 'Missing service VmRSS');
  return Number(rss[1]) * 1024;
}

// Nearest rank over the 100 warmed, concurrent deep-link GETs only. Durations
// run from request start through the end of the body, including local queuing.
export function burstLatencyMs(samples) {
  assert.equal(samples.length, 100);
  assert.ok(samples.every(ms => Number.isFinite(ms) && ms >= 0));
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = fraction => Number(sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(3));
  return { count: samples.length, p50: rank(0.5), p95: rank(0.95), max: rank(1) };
}

function route(origin, path, expected) {
  const started = performance.now();
  return new Promise((resolve, reject) => {
    get(origin + path, { headers: { Host: 'sora.localhost' }, signal: AbortSignal.timeout(5000) }, res => {
      let text = '';
      res.on('data', buf => { text += buf; });
      res.on('error', reject);
      res.on('end', () => {
        const elapsed = performance.now() - started;
        if (res.statusCode !== 200 || !text.includes(expected)) reject(new Error('Unexpected page ' + path));
        else resolve(elapsed);
      });
    }).on('error', reject);
  });
}

// These persistence probes are outside the original timing and request counts.
// The rollback document itself is the last request of the original workload.
export async function verifyRecovery(origin, phase) {
  assert.ok(phase === 'rollback' || phase === 'restart');
  if (phase === 'restart') await route(origin, '/work/42', 'sora-1');
  await route(origin, '/assets/app.js', 'window.version=1;');
  console.log('SPA recovery', JSON.stringify({
    phase, restoredVersion: 1, extraDeepLinkRequests: Number(phase === 'restart'), extraAssetRequests: 1,
    serviceRssBytes: serviceRssBytes(),
  }));
}

export async function measure(origin, { adminToken, releaseToken }) {
  const read = file => readFileSync('/sys/fs/cgroup/' + file, 'utf8').trim();
  assert.equal(Number(read('memory.max')), 2 * 1024 ** 3);
  const [quota, period] = read('cpu.max').split(' ').map(Number);
  assert.equal(quota / period, 2);
  const usage = () => Number(read('cpu.stat').match(/usage_usec (\d+)/)[1]);
  const rss = { afterSetup: serviceRssBytes() };
  const baseline = usage();
  const started = performance.now();
  const post = async (path, value, token = releaseToken) => {
    const result = await fetch(origin + '/api/v1/releases/' + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(value),
    });
    assert.equal(result.status, 200, path);
    return (await result.json()).data;
  };

  const releases = [];
  let bytes = 0;
  for (const version of [1, 2]) {
    const files = [
      { path: 'index.html', contentType: 'text/html; charset=utf-8', text: '<!doctype html><html><body>sora-' + version + '<script src="/assets/app.js"></script></body></html>' },
      { path: 'assets/app.js', contentType: 'application/javascript', text: 'window.version=' + version + ';/*' + 'x'.repeat(128 * 1024) + '*/' },
    ];
    const { id } = await post('builds/reserve', { project: 'sora', requestKey: 'sample:sora:' + version });
    const { urls } = await post('builds/' + id + '/upload-urls', {
      files: files.map(({ path, contentType }) => ({ path, contentType, cacheControl: 'no-store' })),
    });
    for (const { path, text, contentType } of files) {
      const url = new URL(urls.find(item => item.path === path).url);
      const result = await fetch(origin + url.pathname + url.search, {
        method: 'PUT', body: text, headers: { 'Content-Type': contentType }, redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      assert.equal(result.status, 200);
      bytes += Buffer.byteLength(text);
    }
    const current = await post('builds/' + id + '/finalize', { buildInfo: { fileCount: 2, deploySource: 'cli' } });
    assert.equal(current.id, id);
    assert.equal(current.version, version);
    assert.equal(current.isCurrent, true);
    releases.push(id);
    await route(origin, '/work/42', 'sora-' + version);
    await route(origin, '/assets/app.js', 'window.version=' + version + ';');
  }
  rss.afterTwoReleases = serviceRssBytes();
  const samples = [];
  const concurrency = 4;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let i = 0; i < 25; i++) samples.push(await route(origin, '/work/42', 'sora-2'));
  }));
  rss.afterBurst = serviceRssBytes();
  const restored = await post('projects/sora/builds/rollback-previous', { expectedCurrentBuildId: releases[1] }, adminToken);
  assert.equal(restored.id, releases[0]);
  assert.equal(restored.version, 1);
  assert.equal(restored.isCurrent, true);
  await route(origin, '/work/42', 'sora-1');
  const wallMs = Math.round(performance.now() - started);
  const cpuMs = Math.round((usage() - baseline) / 1000);
  const peakCgroupBytesSinceBoot = Number(read('memory.peak'));
  rss.afterRollback = serviceRssBytes();
  console.log('SPA sample', JSON.stringify({
    os: readFileSync('/etc/os-release', 'utf8').match(/PRETTY_NAME="(.+)"/)[1], node: process.version, arch: process.arch,
    cpuLimit: quota / period, memoryLimitBytes: Number(read('memory.max')), swapLimitBytes: read('memory.swap.max'),
    uploads: releases.length, bytes, deepLinkRequests: releases.length + samples.length + 1,
    assetRequests: releases.length, concurrency, rollbacks: 1,
    wallMs, cpuMs, peakCgroupBytesSinceBoot,
    serviceRssBytes: rss, deepLinkBurstMs: burstLatencyMs(samples),
  }));
  await verifyRecovery(origin, 'rollback');
}
