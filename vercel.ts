import type { VercelConfig } from "@vercel/config/v1";

function renderApiOrigin(value: string | undefined): string {
  if (!value?.trim()) throw new Error("Set RENDER_API_ORIGIN to the HTTPS origin of the existing Render API service.");
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new Error("RENDER_API_ORIGIN must be a valid HTTPS origin."); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("RENDER_API_ORIGIN must contain only an HTTPS scheme, hostname, and optional port.");
  }
  return url.origin;
}

// Evaluated by Vercel at build time. This value is a public service origin;
// database credentials and the session secret belong only on the backend.
const apiOrigin = renderApiOrigin(process.env.RENDER_API_ORIGIN);
const appRoutes = ["/", "/login", "/register", "/logout", "/app"];
const apiHeaders = [
  { key: "Cache-Control", value: "private, no-store" },
  { key: "CDN-Cache-Control", value: "no-store" },
  { key: "Vercel-CDN-Cache-Control", value: "no-store" },
  { key: "x-vercel-enable-rewrite-caching", value: "0" },
  { key: "Vary", value: "Cookie" },
];
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "upgrade-insecure-requests",
].join("; ");

export const config: VercelConfig = {
  framework: "vite",
  installCommand: "npm ci --include=dev",
  buildCommand: "npm run build",
  outputDirectory: "dist",
  cleanUrls: false,
  rewrites: [
    // The browser keeps a first-party session cookie on the frontend origin.
    // Preserve Cookie, Set-Cookie, Origin, and the existing CSRF/account headers.
    { source: "/api", destination: `${apiOrigin}/api` },
    { source: "/api/:path*", destination: `${apiOrigin}/api/:path*` },
    // Restrict the SPA fallback to actual UI routes; API/asset misses stay 404s.
    ...appRoutes.map((source) => ({ source, destination: "/index.html" })),
  ],
  headers: [
    {
      source: "/(.*)",
      headers: [
        { key: "Content-Security-Policy", value: contentSecurityPolicy },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
      ],
    },
    { source: "/api", headers: apiHeaders },
    { source: "/api/:path*", headers: apiHeaders },
    ...[...appRoutes, "/index.html"].map((source) => ({
      source,
      headers: [{ key: "Cache-Control", value: "no-store" }],
    })),
    {
      source: "/assets/:path*",
      headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
    },
  ],
};
