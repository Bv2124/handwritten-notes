// The app runs entirely in the browser and talks to no other site, so the browser is told to allow only this one.
// The one exception is Google AdSense, and only once a publisher id is set (see lib/ads.ts): then its loader,
// its ad frames and Google's consent message are let in too. Your text and files are still never sent anywhere.
// 'unsafe-inline' is needed for the inline scripts and styles Next.js puts in a prerendered page.
// data: and blob: cover pasted pictures, photo previews, personal fonts and the PDF worker.
// 'wasm-unsafe-eval' lets the text reader (OCR), served from /ocr on this site, run its WebAssembly.
// Same default publisher id as lib/ads.ts.
const adsOn = /^ca-pub-\d{10,20}$/.test((process.env.NEXT_PUBLIC_ADSENSE_CLIENT ?? "ca-pub-3189771791826338").trim());
const google = [
  "https://pagead2.googlesyndication.com",
  "https://*.googlesyndication.com",
  "https://*.doubleclick.net",
  "https://*.google.com",
  "https://*.gstatic.com",
  "https://*.adtrafficquality.google",
  "https://fundingchoicesmessages.google.com",
].join(" ");
const ad = (sources) => (adsOn ? ` ${sources}` : "");

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${ad(google)}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: blob:${ad("https:")}`,
  `font-src 'self' data: blob:${ad("https://fonts.gstatic.com")}`,
  `connect-src 'self' data: blob:${ad(google)}`,
  ...(adsOn ? [`frame-src ${google}`] : []),
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The camera is allowed for this site only, for Scan to PDF; nothing embedded from elsewhere can ask for it.
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
  // Development mode needs eval and a websocket, so the policy is only sent by production builds.
  ...(process.env.NODE_ENV === "production" ? [{ key: "Content-Security-Policy", value: csp }] : []),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // File names don't change when the GIFs do, so a day of caching rather than forever.
      { source: "/gif/:path*", headers: [{ key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" }] },
    ];
  },
};

export default nextConfig;
