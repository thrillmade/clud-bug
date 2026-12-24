import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  // Pages of the older site.
  redirects: async () =>
    ['/docs', '/docs/:path*', '/pricing', '/terms'].map((source) => ({ source, destination: '/', permanent: false })),
};

export default config;
