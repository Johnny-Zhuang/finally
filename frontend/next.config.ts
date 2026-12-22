import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:8001";

// The production build is a static export served by FastAPI on the same origin.
// Rewrites do not work with static export, so the API proxy exists only in dev.
export default function config(phase: string): NextConfig {
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    return {
      compress: false, // compression would buffer the SSE stream
      rewrites: async () => [{ source: "/api/:path*", destination: `${BACKEND_URL}/api/:path*` }],
    };
  }
  return { output: "export" };
}
