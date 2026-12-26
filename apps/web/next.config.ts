import type { NextConfig } from "next";

/**
 * Other sites may show one page of ours in a frame: the checkout at /pay/<id>, which embed.js opens. It has nothing that a
 * click alone can take from a visitor, because the wallet asks. X-Frame-Options can't be taken back by a later rule, so the
 * checkout is left out of this one instead.
 */
const FRAMING = {
  source: "/((?!pay/(?:pl|cs)_[1-9A-HJ-NP-Za-km-z]{16}/?$).*)",
  headers: [
    { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
    { key: "X-Frame-Options", value: "SAMEORIGIN" },
  ],
};

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@pq402xyz/sdk"],
  serverExternalPackages: [],
  // API tools in a browser read the description from other origins, as they do the API.
  headers: async () => [FRAMING, { source: "/openapi.json", headers: [{ key: "Access-Control-Allow-Origin", value: "*" }] }],
};

export default nextConfig;
