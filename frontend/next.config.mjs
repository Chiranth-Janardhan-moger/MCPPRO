const appIcon = URL.canParse(process.env.NEXT_PUBLIC_APP_ICON || '')
  ? new URL(process.env.NEXT_PUBLIC_APP_ICON)
  : null;

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(process.env.MCPPRO_LOCAL_DEMO === '1'
    ? { distDir: '.next-demo', env: { NEXT_PUBLIC_MCPPRO_LOCAL_DEMO: '1' } }
    : {}),
  poweredByHeader: false,
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'" },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      ],
    }];
  },
  images: {
    maximumRedirects: 0,
    remotePatterns: [
      { hostname: 'avatars.githubusercontent.com', protocol: 'https' },
      { hostname: 'lh3.googleusercontent.com', protocol: 'https' },
      ...(appIcon?.protocol === 'https:' ? [appIcon] : []),
    ],
  },
};

export default nextConfig;
