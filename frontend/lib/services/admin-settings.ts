import supabaseAdmin from '@/lib/supabase/admin';

export interface SystemApiKeys {
  openai?: string;
  anthropic?: string;
  google?: string;
  gemini?: string;
  groq?: string;
  xai?: string;
  openrouter?: string;
  tavily?: string;
  browserbase_api_key?: string;
  browserbase_project_id?: string;
  backend_token?: string;
  [key: string]: string | undefined;
}

export interface RouterConfig {
  enabled: boolean;
  provider: 'google' | 'groq' | 'openai' | 'openrouter';
  model: string;
  api_key?: string;
  system_knowledge_description?: string;
}

export interface FeatureFlags {
  allow_user_uploads: boolean;
}

export interface SystemSettings {
  api_keys: SystemApiKeys;
  default_model: string;
  routing: RouterConfig;
  features: FeatureFlags;
  admin_emails: string[];
  updated_at?: string;
  updated_by?: string;
}

export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = {
  api_keys: {
    openai: '',
    anthropic: '',
    google: process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GEMINI_API_KEY || '',
    gemini: process.env.GEMINI_API_KEY || '',
    groq: process.env.GROQ_API_KEY || '',
    xai: process.env.XAI_API_KEY || '',
    openrouter: process.env.OPENROUTER_API_KEY || '',
    tavily: process.env.TAVILY_API_KEY || '',
    browserbase_api_key: process.env.BROWSERBASE_API_KEY || '',
    browserbase_project_id: process.env.BROWSERBASE_PROJECT_ID || '',
    backend_token: process.env.BACKEND_BEARER_TOKEN || process.env.BEARER_TOKEN || '',
  },
  default_model: 'gemini-3.6-flash',
  routing: {
    enabled: true,
    provider: 'google',
    model: 'gemini-2.5-flash',
    api_key: '',
    system_knowledge_description: 'Corporate policies, standard operating procedures, documentation, user manuals, and fixed knowledge base documents.',
  },
  features: {
    allow_user_uploads: true,
  },
  admin_emails: [],
};

// In-memory cache to minimize Supabase roundtrips on high-frequency chat streams.
let cachedSettings: SystemSettings | null = null;
let cacheExpiry = 0;
let settingsRead: Promise<SystemSettings> | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes (writes update cache immediately)
export const REDACTED_API_KEY = '***';
export type SystemSettingsUpdate = Partial<Omit<SystemSettings, 'routing' | 'features'>> & {
  routing?: Partial<RouterConfig>;
  features?: Partial<FeatureFlags>;
};

async function readPersistedSettings(): Promise<Partial<SystemSettings>> {
  const { data, error } = await supabaseAdmin()
    .from('app_system_settings')
    .select('value, updated_at, updated_by')
    .eq('key', 'global')
    .maybeSingle();
  if (error) throw error;
  return { ...data?.value, updated_at: data?.updated_at, updated_by: data?.updated_by };
}

function combineSettings(persisted: Partial<SystemSettings>): SystemSettings {
  const defaults = getDefaultWithEnv();
  return {
    ...defaults,
    default_model: persisted.default_model || defaults.default_model,
    admin_emails: persisted.admin_emails ?? defaults.admin_emails,
    updated_at: persisted.updated_at,
    updated_by: persisted.updated_by,
    api_keys: { ...defaults.api_keys, ...persisted.api_keys },
    routing: { ...defaults.routing, ...persisted.routing },
    features: { ...defaults.features, ...persisted.features },
  };
}

export async function getSystemSettings(forceRefresh = false): Promise<SystemSettings> {
  if (!forceRefresh && cachedSettings && Date.now() < cacheExpiry) return cachedSettings;
  if (settingsRead) return settingsRead;

  const read = readPersistedSettings()
    .then((persisted) => ({ settings: combineSettings(persisted), ttl: CACHE_TTL_MS }))
    .catch(() => ({ settings: getDefaultWithEnv(), ttl: 5_000 }))
    .then(({ settings, ttl }) => {
      // A committed admin write can supersede an older read in flight.
      if (settingsRead !== read) return cachedSettings ?? settings;
      cachedSettings = settings;
      cacheExpiry = Date.now() + ttl;
      settingsRead = null;
      return settings;
    });
  settingsRead = read;
  return read;
}

function getDefaultWithEnv(): SystemSettings {
  return {
    ...DEFAULT_SYSTEM_SETTINGS,
    api_keys: {
      ...DEFAULT_SYSTEM_SETTINGS.api_keys,
      openai: process.env.OPENAI_API_KEY || '',
      anthropic: process.env.ANTHROPIC_API_KEY || '',
      google: process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GEMINI_API_KEY || '',
      gemini: process.env.GEMINI_API_KEY || '',
      groq: process.env.GROQ_API_KEY || '',
      xai: process.env.XAI_API_KEY || '',
      openrouter: process.env.OPENROUTER_API_KEY || '',
      tavily: process.env.TAVILY_API_KEY || '',
      backend_token: process.env.BACKEND_BEARER_TOKEN || process.env.BEARER_TOKEN || '',
    },
    admin_emails: (process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  };
}

export async function updateSystemSettings(
  updates: SystemSettingsUpdate,
  updatedByEmail?: string
): Promise<{ success: boolean; settings?: SystemSettings; error?: string }> {
  try {
    // Do not use the env fallback as the base for a durable write.
    const current = await readPersistedSettings();
    const { api_key: routerKey, ...routing } = updates.routing ?? {};
    const updated: Partial<SystemSettings> = {
      ...current,
      api_keys: {
        ...current.api_keys,
        ...Object.fromEntries(Object.entries(updates.api_keys ?? {}).filter(([, value]) =>
          typeof value === 'string' && value !== REDACTED_API_KEY)),
      },
      default_model: updates.default_model || current.default_model,
      routing: {
        ...DEFAULT_SYSTEM_SETTINGS.routing,
        ...current.routing,
        ...routing,
        ...(routerKey !== undefined && routerKey !== REDACTED_API_KEY ? { api_key: routerKey } : {}),
      },
      features: {
        ...DEFAULT_SYSTEM_SETTINGS.features,
        ...current.features,
        ...(updates.features || {}),
      },
      admin_emails: updates.admin_emails ?? current.admin_emails,
      updated_at: new Date().toISOString(),
      updated_by: updatedByEmail || 'admin',
    };

    const { error } = await supabaseAdmin().from('app_system_settings').upsert({
      key: 'global', value: updated, updated_at: updated.updated_at, updated_by: updated.updated_by,
    });
    if (error) throw error;

    settingsRead = null;
    cachedSettings = combineSettings(updated);
    cacheExpiry = Date.now() + CACHE_TTL_MS;
    return { success: true, settings: cachedSettings };
  } catch {
    return { success: false, error: 'Settings could not be saved to the database.' };
  }
}

/**
 * Resolve effective API key for a provider taking into account custom user key,
 * admin-configured system key, and environment variables.
 */
export async function getEffectiveApiKey(
  provider: string,
  userCustomKey?: string
): Promise<string | undefined> {
  if (userCustomKey?.trim()) {
    return userCustomKey.trim();
  }

  const settings = await getSystemSettings();
  const normalizedProvider = provider.toLowerCase();
  
  const systemKey =
    settings.api_keys[normalizedProvider] ||
    (normalizedProvider === 'google' ? settings.api_keys.gemini : undefined);

  if (systemKey && systemKey.trim() && !systemKey.startsWith('dummy')) {
    return systemKey.trim();
  }

  // Fallback to env vars
  switch (normalizedProvider) {
    case 'openai':
      return process.env.OPENAI_API_KEY;
    case 'anthropic':
      return process.env.ANTHROPIC_API_KEY;
    case 'google':
      return process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GEMINI_API_KEY;
    case 'gemini':
      return process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    case 'groq':
      return process.env.GROQ_API_KEY;
    case 'xai':
      return process.env.XAI_API_KEY;
    case 'openrouter':
      return process.env.OPENROUTER_API_KEY;
    default:
      return undefined;
  }
}

/**
 * Get effective Tavily API key for web search.
 */
export async function getEffectiveTavilyKey(userKey?: string): Promise<string> {
  if (userKey?.trim()) return userKey.trim();
  const settings = await getSystemSettings();
  if (settings.api_keys.tavily?.trim()) return settings.api_keys.tavily.trim();
  return process.env.TAVILY_API_KEY || '';
}

/**
 * Check if standard users are allowed to upload documents.
 */
export async function isUserUploadAllowed(): Promise<boolean> {
  const settings = await getSystemSettings();
  return settings.features.allow_user_uploads ?? true;
}
