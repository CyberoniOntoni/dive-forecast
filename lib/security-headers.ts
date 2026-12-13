/**
 * Headers on every response. next.config.ts sets them on pages; on Cloudflare, static assets skip Next, so
 * scripts/cf-assets.ts writes the same list into the assets' _headers file.
 * S4: nosniff, DENY, strict-origin-when-cross-origin, HSTS. No CSP this wave.
 */
export const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // HTTPS only for a year once a browser has seen the site over HTTPS (browsers ignore it over plain HTTP, so next dev
  // is unaffected). No includeSubDomains: other 50bar.app names (the Mailgun sending domain) are not ours to promise.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];
