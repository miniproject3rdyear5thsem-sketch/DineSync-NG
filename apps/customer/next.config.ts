
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,

  allowedDevOrigins: [
    "geek-operational-kit-airline.trycloudflare.com",
  ],

  async rewrites() {
    return [
      {
        source: "/auth/:path*",
        destination: "http://127.0.0.1:4000/auth/:path*",
      },
      {
        source: "/reservations/:path*",
        destination: "http://127.0.0.1:4000/reservations/:path*",
      },
    ];
  },

  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
