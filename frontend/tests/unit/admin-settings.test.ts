import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SystemSettings } from '@/lib/services/admin-settings';

const { maybeSingle, upsert, from, existsSync, readFileSync, writeFileSync } = vi.hoisted(() => {
  const maybeSingle = vi.fn();
  const upsert = vi.fn();
  return {
    maybeSingle,
    upsert,
    from: vi.fn(() => ({
      select: () => ({ eq: () => ({ maybeSingle }) }),
      upsert,
    })),
    existsSync: vi.fn(() => true),
    readFileSync: vi.fn(() => JSON.stringify({ api_keys: { openai: 'legacy-disk-key' } })),
    writeFileSync: vi.fn(),
  };
});

vi.mock('@/lib/supabase/admin', () => ({ default: () => ({ from }) }));
vi.mock('fs', () => ({ default: { existsSync, readFileSync, writeFileSync } }));

const row = (value: Partial<SystemSettings>) => ({ data: { value }, error: null });
const unavailable = { data: null, error: { message: 'Database unavailable' } };

describe('system settings storage', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    maybeSingle.mockReset().mockResolvedValue({ data: null, error: null });
    upsert.mockReset().mockResolvedValue({ error: null });
    vi.stubEnv('OPENAI_API_KEY', 'environment-openai-key');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('shares concurrent cold reads and reuses the result until the cache expires', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    maybeSingle.mockResolvedValueOnce(row({ default_model: 'saved-model' }));
    const { getSystemSettings } = await import('@/lib/services/admin-settings');

    const settings = await Promise.all(Array.from({ length: 5 }, () => getSystemSettings()));
    expect(settings.map(({ default_model }) => default_model)).toEqual(Array(5).fill('saved-model'));
    expect(maybeSingle).toHaveBeenCalledTimes(1);
    expect(await getSystemSettings()).toMatchObject({ default_model: 'saved-model' });
    expect(maybeSingle).toHaveBeenCalledTimes(1);

    clock.mockReturnValue(302_000);
    maybeSingle.mockResolvedValueOnce(row({ default_model: 'refreshed-model' }));
    expect(await getSystemSettings()).toMatchObject({ default_model: 'refreshed-model' });
    expect(maybeSingle).toHaveBeenCalledTimes(2);
  });

  it('falls back to environment and defaults without accessing a legacy backup', async () => {
    maybeSingle.mockResolvedValue(unavailable);
    const { DEFAULT_SYSTEM_SETTINGS, getSystemSettings } = await import('@/lib/services/admin-settings');

    expect(await getSystemSettings()).toMatchObject({
      api_keys: { openai: 'environment-openai-key' },
      default_model: DEFAULT_SYSTEM_SETTINGS.default_model,
    });
    expect(existsSync).not.toHaveBeenCalled();
    expect(readFileSync).not.toHaveBeenCalled();
    expect(writeFileSync).not.toHaveBeenCalled();
  });

  it.each(['read', 'write'] as const)('returns failure without changing cached settings when the %s fails', async (stage) => {
    maybeSingle.mockResolvedValue(row({ default_model: 'saved-model' }));
    const { getSystemSettings, updateSystemSettings } = await import('@/lib/services/admin-settings');
    await getSystemSettings();

    if (stage === 'read') maybeSingle.mockResolvedValueOnce(unavailable);
    else upsert.mockResolvedValueOnce(unavailable);

    expect(await updateSystemSettings({ default_model: 'unsaved-model' })).toMatchObject({ success: false });
    expect(upsert).toHaveBeenCalledTimes(stage === 'read' ? 0 : 1);
    expect(await getSystemSettings()).toMatchObject({ default_model: 'saved-model' });
    expect(writeFileSync).not.toHaveBeenCalled();
  });

  it('keeps redacted saved keys, writes explicit keys, and leaves environment keys out of storage', async () => {
    const routing = { enabled: true, provider: 'google', model: 'test-router' } as const;
    maybeSingle.mockResolvedValue(row({
      api_keys: { groq: 'saved-groq-key' },
      routing: { ...routing, api_key: 'saved-router-key' },
    }));
    const { getSystemSettings, updateSystemSettings } = await import('@/lib/services/admin-settings');

    expect(await updateSystemSettings({
      api_keys: { groq: '***', openai: '***', anthropic: 'new-anthropic-key' },
      routing: { ...routing, api_key: '***' },
    }, 'admin@example.com')).toMatchObject({ success: true });

    expect(from).toHaveBeenCalledWith('app_system_settings');
    expect(upsert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      key: 'global',
      updated_by: 'admin@example.com',
      value: expect.objectContaining({
        api_keys: { groq: 'saved-groq-key', anthropic: 'new-anthropic-key' },
        routing: expect.objectContaining({ api_key: 'saved-router-key' }),
      }),
    }));
    expect(await getSystemSettings()).toMatchObject({
      api_keys: { openai: 'environment-openai-key', groq: 'saved-groq-key', anthropic: 'new-anthropic-key' },
      routing: { api_key: 'saved-router-key' },
    });
    expect(writeFileSync).not.toHaveBeenCalled();
  });
});
