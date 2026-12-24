import { isIP } from 'node:net';

export function trustedProxies(raw?: string): string[] {
  const peers =
    raw
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean) ?? [];
  if (peers.some((address) => !isIP(address) || address.includes('%'))) {
    throw new Error('HACHIME_TRUSTED_PROXY_IPS requires a comma-separated list of exact IP addresses');
  }
  return ['loopback', ...new Set(peers)];
}
