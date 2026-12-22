import { BlockList, isIP } from 'node:net';

const localAddresses = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) localAddresses.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  localAddresses.addSubnet(network, prefix, 'ipv6');
}

function hostnameOf(ip: string): string {
  const hostname = new URL('http://[' + ip + ']').hostname;
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

export function normalizeAnalyticsClientIp(value: string | undefined): string | null {
  if (!value || value.length > 64 || value.includes('%')) return null;
  value = value.trim();
  if (isIP(value) === 6) value = hostnameOf(value);
  const dotted = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (dotted) value = dotted[1];
  else if (/^::ffff:/i.test(value)) {
    try {
      const parts = hostnameOf(value).slice(7).split(':');
      const n = parseInt(parts[0], 16) * 65536 + parseInt(parts[1], 16);
      value = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    } catch { return null; }
  }
  const family = isIP(value);
  if (!family || localAddresses.check(value, family === 4 ? 'ipv4' : 'ipv6')) return null;
  return family === 6 ? hostnameOf(value) : value;
}

export type AnalyticsClientIpSource = 'direct' | 'aliyun-cdn' | 'legacy-unverified' | 'cdn-node';
export type AnalyticsIpProvenance = { clientIpSource: AnalyticsClientIpSource; connectionIp: string | null };
type ProvenanceRequest = { ip?: string; headers: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } };

function loopbackPeer(value: string | undefined): boolean {
  if (!value || !isIP(value)) return false;
  const address = isIP(value) === 6 ? hostnameOf(value) : value;
  return address === '::1' || /^127\./.test(address) || /^::ffff:127\./i.test(address) || /^::ffff:7f[0-9a-f]{2}:/i.test(address);
}

/** Only the local reverse proxy may attest connection provenance; req.ip remains authoritative. */
export function analyticsIpProvenance(req: ProvenanceRequest): AnalyticsIpProvenance {
  const peer = req.socket?.remoteAddress;
  if (!loopbackPeer(peer)) return { clientIpSource: peer && isIP(peer) ? 'direct' : 'legacy-unverified', connectionIp: normalizeAnalyticsClientIp(peer) };
  const source = req.headers['x-mofu-client-ip-source'];
  const rawConnection = req.headers['x-mofu-connection-ip'];
  const connectionIp = typeof rawConnection === 'string' ? normalizeAnalyticsClientIp(rawConnection) : null;
  const clientIp = normalizeAnalyticsClientIp(req.ip);
  if (connectionIp && clientIp && (source === 'aliyun-cdn' || (source === 'direct' && connectionIp === clientIp))) return { clientIpSource: source, connectionIp };
  return { clientIpSource: 'legacy-unverified', connectionIp: null };
}

export function storedIpProvenance(event: { clientIpSource?: string; connectionIp?: string; clientIp?: string }): AnalyticsIpProvenance {
  const source = event.clientIpSource;
  const clientIpSource = source === 'direct' || source === 'aliyun-cdn' || source === 'cdn-node' ? source : 'legacy-unverified';
  return { clientIpSource, connectionIp: normalizeAnalyticsClientIp(event.connectionIp) ?? (clientIpSource === 'cdn-node' ? normalizeAnalyticsClientIp(event.clientIp) : null) };
}
