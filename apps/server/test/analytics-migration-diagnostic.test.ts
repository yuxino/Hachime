import { describe, expect, it } from 'vitest';
import { migrationFailureDiagnostic } from '../src/scripts/migrate-analytics';

describe('safe production migration diagnostics', () => {
  it('distinguishes a denied schema operation without exposing database error details', () => {
    const result = migrationFailureDiagnostic({ code: 'ER_TABLEACCESS_DENIED_ERROR', message: 'private connection identity', sql: 'private SQL', password: 'private password' }, 'visitor identities');
    expect(result).toContain('visitor identities (ER_TABLEACCESS_DENIED_ERROR)');
    expect(result).not.toContain('private');
  });
  it.each([undefined, new Error('private password'), { code: 'private-secret' }, { code: 'ER_TABLEACCESS_DENIED_ERROR\nprivate' }])('suppresses uncontrolled diagnostic content', error => {
    const result = migrationFailureDiagnostic(error, 'connection');
    expect(result).toContain('connection (SCHEMA_CHECK_FAILED)');
    expect(result).not.toContain('private');
  });
});
