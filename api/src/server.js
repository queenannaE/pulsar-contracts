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

  return {
    origin: (env.CORS_ALLOWED_ORIGINS || "").split(",").filter(Boolean),
    credentials: true,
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

  app.use("/api/merchants", merchantsRouter);
  app.use("/api/payments", paymentsRouter);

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