import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@pq402xyz/sdk"],
  serverExternalPackages: [],
  // API tools in a browser read the description from other origins, as they do the API.
  headers: async () => [{ source: "/openapi.json", headers: [{ key: "Access-Control-Allow-Origin", value: "*" }] }],
};

export default nextConfig;
