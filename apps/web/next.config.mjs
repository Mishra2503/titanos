import { fileURLToPath } from "url";
import path from "path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  ...(process.env.TITANOS_SOCIAL_VERIFY_BUILD === "1" ? { distDir: ".next-social-verification" } : {}),
  // ffmpeg-static resolves its binary path at runtime from node_modules —
  // bundling it would break the computed path, so keep it external.
  serverExternalPackages: ["ffmpeg-static"],
  webpack: (config) => {
    config.resolve.alias["@"] = __dirname;
    return config;
  },
  // OAuth/MCP discovery lives at fixed /.well-known/* URLs (RFC 8414 / 9728) that
  // connectors probe. Serve them from normal route handlers via rewrites so we
  // don't depend on dot-prefixed app-dir folders. Clients also probe the
  // resource-suffixed variants, so map those to the same handlers.
  async rewrites() {
    return [
      { source: "/.well-known/oauth-authorization-server", destination: "/api/oauth/meta/authorization-server" },
      { source: "/.well-known/oauth-authorization-server/api/mcp", destination: "/api/oauth/meta/authorization-server" },
      { source: "/.well-known/oauth-protected-resource", destination: "/api/oauth/meta/protected-resource" },
      { source: "/.well-known/oauth-protected-resource/api/mcp", destination: "/api/oauth/meta/protected-resource" },
      // Some connectors probe the OIDC path first and give up if it 404s with
      // an HTML body. Our metadata is a superset of what they read there.
      { source: "/.well-known/openid-configuration", destination: "/api/oauth/meta/authorization-server" },
      { source: "/.well-known/openid-configuration/api/mcp", destination: "/api/oauth/meta/authorization-server" },
    ];
  },
  experimental: {
    // Next.js caps request bodies passing through middleware at 10MB by
    // default. Our middleware matches every route (including
    // /api/media/upload), so without raising this, any reel over ~10MB is
    // silently truncated before it reaches the route handler — the real
    // cause of "Failed to parse body as FormData" on real-world video sizes.
    middlewareClientMaxBodySize: "500mb",
  },
};

export default nextConfig;
