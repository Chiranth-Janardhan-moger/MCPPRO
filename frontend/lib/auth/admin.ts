import { User } from '@supabase/supabase-js';
import { getSystemSettings } from '@/lib/services/admin-settings';
import { getUser } from '@/app/chat/hooks/get-user';

export function hasAdminIdentity(
  user: Pick<User, 'email' | 'email_confirmed_at' | 'app_metadata'> | null,
  configuredEmails: string[] = [],
): boolean {
  if (!user) return false;
  if (user.app_metadata?.role === 'admin') return true;
  if (!user.email || !user.email_confirmed_at) return false;

  const email = user.email.toLowerCase().trim();
  return configuredEmails.some((candidate) => candidate.toLowerCase().trim() === email);
}

/**
 * Determine if a given Supabase user has admin privileges.
 * STRICT CHECK: Only returns true for verified administrator accounts.
 * Note: Only app_metadata (service-role controlled) or verified admin emails are accepted.
 */
export async function isUserAdmin(user: User | null): Promise<boolean> {
  if (!user) return false;
  const envAdminEmails = (process.env.ADMIN_EMAILS || '')
    .split(',')
    .filter(Boolean);
  if (hasAdminIdentity(user, envAdminEmails)) return true;
  if (!user.email_confirmed_at) return false;

  // 3. Check system settings DB admin list
  try {
    const settings = await getSystemSettings();
    return hasAdminIdentity(user, settings.admin_emails || []);
  } catch {
    // DB lookup failed, do not grant admin
  }

  // Strictly non-admin for all other users
  return false;
}

/**
 * Server-side helper to require admin rights in API routes.
 */
export async function requireAdmin(): Promise<User> {
  const user = await getUser();
  if (!user) {
    throw new Error('UNAUTHORIZED');
  }

  const isAdmin = await isUserAdmin(user);
  if (!isAdmin) {
    throw new Error('FORBIDDEN');
  }

  return user;
}
