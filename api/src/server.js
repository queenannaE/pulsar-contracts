// SPDX-License-Identifier: MIT
import express from "express";
import morgan from "morgan";
import { randomUUID } from "crypto";
import { errorMiddleware } from "./middleware/errors.js";
import { auditMiddleware } from "./middleware/audit.js";
import merchantsRouter from "./routes/merchants.js";
import paymentsRouter from "./routes/payments.js";
import healthRouter from "./routes/health.js";

export function buildCorsOptions(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  const isProduction = nodeEnv === "production";

  if (!isProduction) {
    // Development: allow all origins.
    return {
      origin: true,
      credentials: true,
    };
  }

  // Production: restrict to explicitly allowed origins.
  const allowed = (env.CORS_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    origin: allowed.length > 0 ? allowed : false,
    credentials: true,
  };
}

// Redact sensitive values from a URL string (e.g. token query parameters).
function redactUrl(url) {
  if (!url) return url;
  try {
    const parsed = new URL(url, "http://localhost");
    let changed = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/token|secret|key|password|auth/i.test(key)) {
        parsed.searchParams.set(key, "[REDACTED]");
        changed = true;
      }
    }
    if (!changed) return url;
    return parsed.pathname + parsed.search;
  } catch {
    return url;
  }
}

// Custom morgan token that redacts sensitive query parameters from the URL.
morgan.token("redacted-url", (req) => redactUrl(req.originalUrl || req.url));

// Custom morgan token that masks the Authorization header value.
morgan.token("redacted-auth", (req) => {
  const auth = req.headers && req.headers.authorization;
  if (!auth) return "-";
  return "[REDACTED]";
});

// Build a morgan format string that never logs raw auth headers or tokens.
function buildLogFormat(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  const base = nodeEnv === "production" ? "combined" : "dev";
  // Replace the default URL token with the redacted variant and append a
  // masked authorization field so raw credentials are never emitted.
  return base.replace(":url", ":redacted-url") + " auth=:redacted-auth";
}

export function createAccessLogger(env = process.env) {
  return morgan(buildLogFormat(env), {
    stream: process.stdout,
  });
}

// Supported API versions and their lifecycle metadata.
// When v2 is introduced, add it here and set a deprecationDate for v1
// (6 months out) so both versions are served during the overlap period.
export const API_VERSIONS = [
  {
    version: "v1",
    status: "current",
    deprecationDate: null,
  },
];

// Build the versioned routers. Handlers stay version-agnostic so the same
// routers can be mounted under multiple versions during an overlap period.
function buildVersionRouters() {
  return {
    v1: {
      merchants: merchantsRouter,
      payments: paymentsRouter,
    },
  };
}

export function createApp() {
  const app = express();

  // Access logging must be registered early so all requests are captured.
  app.use(createAccessLogger());

  // Attach a request ID to every request for inclusion in error responses.
  app.use((req, res, next) => {
    req.id = req.headers["x-request-id"] || randomUUID();
    res.setHeader("x-request-id", req.id);
    next();
  });

  app.use(express.json());
  app.use(auditMiddleware);

  // Health endpoint (no auth required)
  app.use("/health", healthRouter);

  // Meta endpoint listing supported versions with deprecation dates.
  app.get("/api", (req, res) => {
    res.json({ versions: API_VERSIONS });
  });

  // Mount versioned routers under /api/<version>/.
  const versionRouters = buildVersionRouters();
  for (const { version } of API_VERSIONS) {
    const routers = versionRouters[version];
    if (!routers) continue;
    const base = `/api/${version}`;
    app.use(`${base}/merchants`, routers.merchants);
    app.use(`${base}/payments`, routers.payments);
  }

  // 404 handler for unmatched routes, using the standard error format.
  app.use((req, res, next) => {
    const err = new Error("Not Found");
    err.status = 404;
    err.code = "NOT_FOUND";
    next(err);
  });

  // Shared error middleware must be registered last, after all routes.
  app.use(errorMiddleware);

  return app;
}

const app = createApp();

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Pulsar API running on port ${PORT}`));

export default app;