import type { NextConfig } from 'next';

const isDev = process.env.NODE_ENV === 'development';

const cspReportOnly = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const securityHeaders = [
  {
    key: 'X-DNS-Prefetch-Control',
    value: 'on',
  },
  {
    key: 'X-Frame-Options',
    value: 'DENY',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
  {
    key: 'Referrer-Policy',
    value: 'strict-origin-when-cross-origin',
  },
  {
    key: 'Permissions-Policy',
    value: 'camera=(self), microphone=(), geolocation=()',
  },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
  {
    key: 'Content-Security-Policy-Report-Only',
    value: cspReportOnly,
  },
];

const productionAllowedOrigins = [
  'psmi-app.vercel.app',
  ...(process.env.VERCEL_URL ? [process.env.VERCEL_URL] : []),
];

const nextConfig: NextConfig = {
  productionBrowserSourceMaps: false,
  ...(isDev ? { allowedDevOrigins: ['*.trycloudflare.com', '*.devtunnels.ms'] } : {}),

  // Allow larger file uploads via Server Actions (default is 1MB)
  experimental: {
    serverActions: {
      bodySizeLimit: '10mb',
      allowedOrigins: isDev
        ? ['localhost:3000', '*.trycloudflare.com', '*.devtunnels.ms']
        : productionAllowedOrigins,
    },
  },

  // Apply security headers to all routes
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ];
  },

  // Suppress Next.js console logs in production for cleaner output
  logging: {
    fetches: {
      fullUrl: isDev,
    },
  },
};

export default nextConfig;
