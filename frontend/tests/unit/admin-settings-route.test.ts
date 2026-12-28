import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/admin/settings/route';
import type { SystemSettings } from '@/lib/services/admin-settings';

const { getSystemSettings, requireAdmin, updateSystemSettings } = vi.hoisted(() => ({
  getSystemSettings: vi.fn(),
  requireAdmin: vi.fn(),
  updateSystemSettings: vi.fn(),
}));

vi.mock('@/lib/auth/admin', () => ({ requireAdmin }));
vi.mock('@/lib/services/admin-settings', () => ({
  REDACTED_API_KEY: '***',
  getSystemSettings,
  updateSystemSettings,
}));

const settings: SystemSettings = {
  api_keys: { openai: 'full-provider-key', anthropic: '', backend_token: 'full-backend-token' },
  default_model: 'test-model',
  routing: { enabled: true, provider: 'google', model: 'test-router', api_key: 'full-router-key' },
  features: { allow_user_uploads: true },
  admin_emails: [],
};

const updates = { api_keys: { openai: '***' }, routing: { api_key: '***' } };
const post = (body: unknown = updates) => POST(new Request('https://example.com/api/admin/settings', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
}));

describe('admin settings route', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    requireAdmin.mockResolvedValue({ email: 'admin@example.com' });
    getSystemSettings.mockResolvedValue(settings);
    updateSystemSettings.mockResolvedValue({ success: true, settings });
  });

  it.each([['GET', GET], ['POST', () => post()]] as const)('redacts credentials and disables caching on %s', async (method, send) => {
    const result = await send();
    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(await result.json()).toEqual({
      success: true,
      settings: {
        ...settings,
        api_keys: { openai: '***', anthropic: '', backend_token: '***' },
        routing: { ...settings.routing, api_key: '***' },
      },
    });
    if (method === 'POST') expect(updateSystemSettings).toHaveBeenCalledWith(updates, 'admin@example.com');
  });

  it('rejects malformed settings before calling the persistence service', async () => {
    const result = await post({ routing: { enabled: 'true' } });
    expect(result.status).toBe(400);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(updateSystemSettings).not.toHaveBeenCalled();
  });

  it('returns a safe 503 when saving fails', async () => {
    updateSystemSettings.mockResolvedValue({ success: false, error: 'Settings could not be saved to the database.' });
    const result = await post();
    expect(result.status).toBe(503);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(await result.json()).toEqual({ success: false, error: 'Settings could not be saved to the database.' });
  });

  it('does not expose unexpected service errors', async () => {
    updateSystemSettings.mockRejectedValue(new Error('private database diagnostic'));
    const result = await post();
    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ success: false, error: 'Settings are unavailable.' });
  });

  it.each([['UNAUTHORIZED', 401], ['FORBIDDEN', 403]] as const)('blocks %s requests before reading or writing settings', async (code, status) => {
    requireAdmin.mockRejectedValue(new Error(code));
    expect((await GET()).status).toBe(status);
    expect((await post()).status).toBe(status);
    expect(getSystemSettings).not.toHaveBeenCalled();
    expect(updateSystemSettings).not.toHaveBeenCalled();
  });
});
