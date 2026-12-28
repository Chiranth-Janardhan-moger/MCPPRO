import { inputErrorResponse, readJsonBody } from '@/lib/api/input';
import { adminSettingsUpdateSchema } from '@/lib/api/schemas';
import { requireAdmin } from '@/lib/auth/admin';
import {
  getSystemSettings, REDACTED_API_KEY, type SystemSettings, updateSystemSettings,
} from '@/lib/services/admin-settings';

export const dynamic = 'force-dynamic';

function response(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function redact(settings: SystemSettings): SystemSettings {
  return {
    ...settings,
    api_keys: Object.fromEntries(Object.entries(settings.api_keys).map(([key, value]) =>
      [key, value ? REDACTED_API_KEY : ''])),
    routing: { ...settings.routing, api_key: settings.routing.api_key ? REDACTED_API_KEY : '' },
  };
}

function authError(error: unknown) {
  if (error instanceof Error) {
    if (error.message === 'UNAUTHORIZED') return response({ success: false, error: 'Unauthorized' }, 401);
    if (error.message === 'FORBIDDEN') return response({ success: false, error: 'Forbidden' }, 403);
  }
  return response({ success: false, error: 'Settings are unavailable.' }, 500);
}

export async function GET() {
  try {
    await requireAdmin();
    return response({ success: true, settings: redact(await getSystemSettings(true)) });
  } catch (error) {
    return authError(error);
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireAdmin();
    let updates;
    try {
      updates = adminSettingsUpdateSchema.parse(await readJsonBody(req, 64 * 1024));
    } catch (error) {
      const invalid = inputErrorResponse(error);
      return response({ success: false, ...await invalid.json() }, invalid.status);
    }

    const result = await updateSystemSettings(updates, user.email || 'admin');
    if (!result.success || !result.settings) return response({ success: false, error: result.error }, 503);
    return response({ success: true, settings: redact(result.settings) });
  } catch (error) {
    return authError(error);
  }
}
