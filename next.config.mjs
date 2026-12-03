/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Keep original browser source maps out of the public deployment. Code that
  // must stay private still belongs on the server; minification is not access control.
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
  // Placeholder images are served locally from /public. When you add remote
  // image hosts (e.g. a CDN or Supabase storage), whitelist them here:
  // images: { remotePatterns: [{ protocol: 'https', hostname: 'your-cdn.com' }] },
  // The installable PWA lives at /app. Serve its shell + service worker with
  // must-revalidate so a new deploy reaches installed apps immediately instead
  // of being pinned to a stale cached copy.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // The installed /app shell frames relative, same-origin portal routes.
          // Desktop windows load this site directly. Neither needs an external
          // frame ancestor, and API CORS is independent of this policy.
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
      {
        source: "/app/sw.js",
        headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
      },
      {
        source: "/app/index.html",
        headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
      },
      {
        source: "/app/manifest.webmanifest",
        headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
      },
      {
        // Preview build of the new unified trade-card app (separate from live /app).
        source: "/app-next/index.html",
        headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
      },
    ];
  },
};

export default nextConfig;
