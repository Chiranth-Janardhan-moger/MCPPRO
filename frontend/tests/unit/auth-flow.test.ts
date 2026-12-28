import { afterEach, describe, expect, it, vi } from 'vitest';
import { safeAuthRedirect } from '@/lib/auth/redirect';
import { POST } from '@/app/api/auth/signup/route';

const signUp = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createSupabaseServer: async () => ({ auth: { signUp } }) }));

afterEach(() => {
  vi.unstubAllEnvs();
  signUp.mockReset();
});

describe('auth destinations', () => {
  it('preserves a local path and its query', () => {
    expect(safeAuthRedirect('/chat/abc?tab=files#top')).toBe('/chat/abc?tab=files#top');
  });

  it.each(['//example.test', '/\\example.test', 'https://example.test', '/path/..//example.test'])(
    'rejects a non-local destination %s',
    (value) => expect(safeAuthRedirect(value)).toBe('/chat'),
  );
});

it('passes a local callback to Supabase and returns only signup state', async () => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost:54321');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test-key');
  signUp.mockResolvedValue({ data: { session: null, user: { id: 'private-id' } }, error: null });
  const response = await POST(new Request('http://localhost:3000/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'reader@example.test', password: 'fixture-password', next: '/chat?tab=files' }),
  }));
  expect(signUp).toHaveBeenCalledWith({
    email: 'reader@example.test',
    password: 'fixture-password',
    options: { emailRedirectTo: 'http://localhost:3000/auth/callback?next=%2Fchat%3Ftab%3Dfiles' },
  });
  expect(await response.json()).toEqual({ success: true, signedIn: false });
});
