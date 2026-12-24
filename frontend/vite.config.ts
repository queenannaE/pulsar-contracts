// SPDX-License-Identifier: MIT
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const securityHeaders = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self' https://horizon-testnet.stellar.org https://soroban-testnet.stellar.org",
    "img-src 'self' data:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
  ].join("; "),
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

export default defineConfig({
  plugins: [react()],
  server: {
    headers: securityHeaders,
  },
  test: {
    environment: "jsdom",
    exclude: ["**/node_modules/**", "tests/e2e/**"],
    coverage: {
      reporter: ["text", "lcov", "json-summary"],
      reportOnFailure: true,
      thresholds: { lines: 70 },
    },
  },
  preview: {
    headers: securityHeaders,
  },
});