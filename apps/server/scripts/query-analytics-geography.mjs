#!/usr/bin/env node
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { createIpLocationLookup } = require('../dist/analytics/ip-location.js');
const { normalizeAnalyticsClientIp } = require('../dist/analytics/client-ip.js');
const args = process.argv.slice(2);
const value = name => { const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1]; };
async function main() {
  const provider = value('--provider'), input = value('--ips'), output = value('--out');
  if (!['ipinfo', 'ipwhois'].includes(provider) || !input || !output) throw new Error('Use --provider ipinfo|ipwhois --ips private-ips.json --out private-results.json');
  if (provider === 'ipinfo' && !process.env.IPINFO_TOKEN) throw new Error('IPinfo Core token required');
  const ips = JSON.parse(readFileSync(input, 'utf8'));
  if (!Array.isArray(ips) || ips.length > 800 || ips.some(ip => typeof ip !== 'string' || normalizeAnalyticsClientIp(ip) !== ip)) throw new Error('Expected at most 800 normalized public IPs');
  const path = resolve(output), results = {};
  writeFileSync(path, '{}', { mode: 0o600, flag: 'wx' });
  const lookup = createIpLocationLookup({ provider: () => provider, token: () => process.env.IPINFO_TOKEN });
  let completed = 0, failed = 0;
  const unique = [...new Set(ips)];
  for (const ip of unique) {
    const result = await lookup.lookup(ip);
    if (result.network.geoSource === provider) results[ip] = result.network;
    else failed++;
    const tmp = path + '.tmp';
    writeFileSync(tmp, JSON.stringify(results), { mode: 0o600 }); renameSync(tmp, path);
    completed++;
    if (completed % 25 === 0 || completed === unique.length) console.log(JSON.stringify({ provider, completed, total: unique.length, succeeded: Object.keys(results).length, failed }));
    // Use a modest, explicit rate; never retry through a provider limit.
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
main().catch(() => { console.error('IP requery failed; check private input, provider configuration and build output. No credentials or lookup data emitted.'); process.exitCode = 1; });
