import { describe, expect, it } from 'vitest';
import { parseSourceAccess, parseSourceReceipt, sourceHistoryCandidates } from '../src/analytics/source-history';

const line = (query = '?ref=producthunt', second = '12') => `203.0.113.1 - - [08/Oct/2026:22:00:${second} +0800] "POST /api/v1/analytics/collect HTTP/1.1" 204 0 "https://atlas.example/${query}" "Browser"`;
const access = parseSourceAccess(line())!;
const receipt = parseSourceReceipt(JSON.stringify({ timestamp: access.second + 0.5, method: 'POST', path: '/api/v1/analytics/collect', status: 204, host: 'atlas.example', requestPeer: '203.0.113.1', project: 'atlas-web', eventHash: 'a'.repeat(64), outcome: 'stored', clientIp: '203.0.113.2', clientIpSource: 'direct', connectionIp: '203.0.113.2' }))!;

describe('unconfirmed historical source candidates', () => {
  it('retains only the allowlisted label, sanitized page URL and matching fields', () => {
    expect(parseSourceAccess(line('?ref=producthunt&sessionid=private&flow_extra=private'))).toMatchObject({ second: Date.parse('2026-10-08T14:00:12Z') / 1000, pageUrl: 'https://atlas.example/', source: { param: 'ref', value: 'producthunt.com' } });
    expect(JSON.stringify(parseSourceAccess(line('?ref=producthunt&sessionid=private')))).not.toContain('private');
    expect(parseSourceAccess(line('?ref=producthunt&ref=xinquji'))?.source).toBeNull();
    expect(parseSourceAccess(line('?lang=zh&sessionid=private'))?.source).toBeNull();
  });
  it('accepts a unique time/peer/host/status candidate but refuses multiple possibilities', () => {
    expect(sourceHistoryCandidates([access], [receipt])).toHaveLength(1);
    expect(sourceHistoryCandidates([access, parseSourceAccess(line(''))!], [receipt])).toEqual([]);
    expect(sourceHistoryCandidates([access], [receipt, receipt])).toEqual([]);
    expect(sourceHistoryCandidates([access], [{ ...receipt, host: 'another.example' }])).toEqual([]);
    expect(sourceHistoryCandidates([access], [{ ...receipt, outcome: 'duplicate' }])).toEqual([]);
  });
  it('refuses a repeated event with conflicting candidate sources', () => {
    expect(sourceHistoryCandidates([access, parseSourceAccess(line('?ref=xinquji', '13'))!], [receipt, { ...receipt, second: receipt.second + 1 }])).toEqual([]);
  });
});
