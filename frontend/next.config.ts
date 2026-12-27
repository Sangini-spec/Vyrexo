import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import path from "path";

export default function nextConfig(phase: string): NextConfig {
  const isDev = phase === PHASE_DEVELOPMENT_SERVER;
  return {
    reactStrictMode: false,
    distDir: isDev ? ".next-dev" : ".next",
    // Lint and TypeScript validation run separately (npm run lint / tsc --noEmit)
    // to keep Cloud Run deployment builds well under the control-plane timeout.
    eslint: {
      ignoreDuringBuilds: true,
    },
    typescript: {
      ignoreBuildErrors: true,
    },
    images: {
      unoptimized: true,
    },
    outputFileTracingRoot: path.resolve(__dirname, ".."),
    outputFileTracingExcludes: {
      "*": [
        "./workspaces/**",
        "../workspaces/**",
        "./.data/**",
        "../.data/**",
        "./.next-dev/**",
        "../.next-dev/**",
        "./public/assets/**",
        "../public/assets/**",
        "../packages/**",
        "../backend/**",
        "./mockup*.html",
        "./tests/**",
        "**/sharp/**",
        "**/@img/**",
        "../node_modules/.bun/@img*/**",
        "../node_modules/.bun/sharp*/**",
        // Core runtime packages below are copied flat & symlink-free by scripts/postbuild.cjs.
        // Excluding them from @vercel/nft avoids re-parsing ~1,200 framework ASTs per build.
        "**/caniuse-lite/**",
        "**/postcss/**",
        "**/source-map-js/**",
        "**/node_modules/.bun/next@*/**",
        "**/node_modules/.bun/react@*/**",
        "**/node_modules/.bun/react-dom@*/**",
        "**/node_modules/.bun/styled-jsx@*/**",
        "**/node_modules/.bun/@swc+helpers@*/**",
        "**/node_modules/.bun/@next+env@*/**",
        "**/node_modules/.bun/client-only@*/**",
        "**/node_modules/next/dist/**",
        "**/node_modules/react/**",
        "**/node_modules/react-dom/**",
        "**/node_modules/styled-jsx/**",
        "**/node_modules/@swc/helpers/**",
        "**/node_modules/@next/env/**",
        "**/node_modules/client-only/**",
      ],
    },
    experimental: {
      webpackBuildWorker: false,
      webpackMemoryOptimizations: true,
      serverMinification: false,
      serverSourceMaps: false,
      parallelServerCompiles: false,
      parallelServerBuildTraces: false,
      gzipSize: false,
      optimizePackageImports: ["lucide-react"],
    },
    onDemandEntries: {
      // Keep compiled pages in memory for a long time in dev so chunks never vanish mid-session
      maxInactiveAge: 1000 * 60 * 60,
      pagesBufferLength: 20,
    },
    async headers() {
      return [
        {
          source: "/(.*)",
          headers: [
            { key: "X-Content-Type-Options", value: "nosniff" },
            { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
            { key: "X-DNS-Prefetch-Control", value: "off" },
            {
              key: "Permissions-Policy",
              value: "camera=(), geolocation=(), microphone=(self)",
            },
          ],
        },
      ];
    },
  };
}