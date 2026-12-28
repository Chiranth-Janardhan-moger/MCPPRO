import { describe, expect, it } from 'vitest';
import { validateRemoteHttpUrl } from '@/lib/security/remote-url';

describe('validateRemoteHttpUrl', () => {
  it('accepts public HTTP(S) targets', () => {
    expect(validateRemoteHttpUrl('https://example.com/path').hostname).toBe('example.com');
  });

  it.each([
    'http://127.0.0.1/admin',
    'http://10.0.0.1/internal',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/',
    'http://service.internal/',
    'https://user:password@example.com/',
  ])('rejects unsafe target %s', (target) => {
    expect(() => validateRemoteHttpUrl(target)).toThrow();
  });
});

