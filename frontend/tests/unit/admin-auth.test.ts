import { describe, expect, it } from 'vitest';
import { hasAdminIdentity } from '@/lib/auth/admin';

describe('hasAdminIdentity', () => {
  it('denies ordinary and missing identities', () => {
    expect(hasAdminIdentity(null)).toBe(false);
    expect(hasAdminIdentity({ email: 'user@example.com', app_metadata: {} })).toBe(false);
    expect(hasAdminIdentity(
      { email: 'admin@example.com', app_metadata: {} },
      ['admin@example.com'],
    )).toBe(false);
  });

  it('accepts only server-controlled role or configured email', () => {
    expect(hasAdminIdentity({ email: 'user@example.com', app_metadata: { role: 'admin' } })).toBe(true);
    expect(hasAdminIdentity(
      { email: 'ADMIN@example.com', email_confirmed_at: '2026-01-01T00:00:00Z', app_metadata: {} },
      ['admin@example.com'],
    )).toBe(true);
  });
});
