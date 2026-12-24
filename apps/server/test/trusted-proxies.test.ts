import { expect, it } from 'vitest';
import { trustedProxies } from '../src/config/trusted-proxies';

it('only adds individually configured peers to the loopback default', () => {
  expect(trustedProxies()).toEqual(['loopback']);
  expect(trustedProxies('172.18.0.1, ::1,172.18.0.1')).toEqual(['loopback', '172.18.0.1', '::1']);
  for (const bad of ['true', '0.0.0.0/0', '::/0', 'private', '172.18.0.1, *.test', 'fe80::2%en0']) {
    expect(() => trustedProxies(bad)).toThrow('HACHIME_TRUSTED_PROXY_IPS');
  }
});
