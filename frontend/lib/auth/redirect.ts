const LOCAL_ORIGIN = 'https://mcppro.invalid';

export function safeAuthRedirect(value: string | null | undefined, fallback = '/chat'): string {
  if (!value || !value.startsWith('/') || /[\\\u0000-\u0020\u007f]/.test(value)) return fallback;
  try {
    const url = new URL(value, LOCAL_ORIGIN);
    if (value.startsWith('//') || url.origin !== LOCAL_ORIGIN || url.pathname.startsWith('//')) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}
