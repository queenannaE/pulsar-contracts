// SPDX-License-Identifier: MIT
import express from "express";
import { randomUUID } from "crypto";
import { errorMiddleware } from "./middleware/errors.js";
import { auditMiddleware } from "./middleware/audit.js";
import merchantsRouter from "./routes/merchants.js";
import paymentsRouter from "./routes/payments.js";
import { subscribeToAdminTransfers, getCurrentAdmin } from "./contractClient.js";

// Cached admin address used to authorize off-chain admin requests.
// Updated whenever an `admin_transferred` contract event is received.
let cachedAdminAddress = null;

// Sessions issued to the previous admin are invalidated on transfer.
const invalidatedAdminSessions = new Set();

export function getCachedAdminAddress() {
  return cachedAdminAddress;
}

export function isAdminSessionValid(sessionAdminAddress) {
  if (!sessionAdminAddress) return false;
  if (invalidatedAdminSessions.has(sessionAdminAddress)) return false;
  if (!cachedAdminAddress) return false;
  return sessionAdminAddress === cachedAdminAddress;
}

export function invalidateAdminSessions(oldAdminAddress) {
  if (oldAdminAddress) {
    invalidatedAdminSessions.add(oldAdminAddress);
  }
}

export function handleAdminTransferred(event) {
  const oldAdmin = event?.old_admin ?? event?.oldAdmin ?? null;
  const newAdmin = event?.new_admin ?? event?.newAdmin ?? null;
  if (oldAdmin) {
    invalidateAdminSessions(oldAdmin);
  }
  if (newAdmin) {
    cachedAdminAddress = newAdmin;
  }
  return cachedAdminAddress;
}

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
  const allowed = (env.CORS_ORIGINS || env.CORS_ALLOWED_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  return {
    origin: allowed.length > 0 ? allowed : false,
    credentials: true,
  };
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

  // Attach a request ID to every request for inclusion in error responses.
  app.use((req, res, next) => {
    req.id = req.headers["x-request-id"] || randomUUID();
    res.setHeader("x-request-id", req.id);
    next();
  });

  app.use(express.json());
  app.use(auditMiddleware);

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

export async function startAdminSubscription() {
  try {
    cachedAdminAddress = await getCurrentAdmin();
  } catch (err) {
    console.error("Failed to fetch current admin address:", err);
  }

  return subscribeToAdminTransfers((event) => {
    const previous = cachedAdminAddress;
    const next = handleAdminTransferred(event);
    console.log(
      `Admin transfer event received: ${previous ?? "unknown"} -> ${next ?? "unknown"}`
    );
  });
}

const app = createApp();

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Pulsar API running on port ${PORT}`));

startAdminSubscription().catch((err) => {
  console.error("Failed to start admin transfer subscription:", err);
});