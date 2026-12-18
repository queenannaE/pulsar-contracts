import express from "express";
import { randomUUID } from "crypto";
import { errorMiddleware } from "./middleware/errors.js";
import { auditMiddleware } from "./middleware/audit.js";
import merchantsRouter from "./routes/merchants.js";
import paymentsRouter from "./routes/payments.js";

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

  // Production: restrict to configured origins.
  const allowed = (env.CORS_ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  return {
    origin: allowed.length > 0 ? allowed : false,
    credentials: true,
  };
}

function normalizeIp(ip) {
  if (!ip) return "";
  // Strip IPv4-mapped IPv6 prefix (e.g. "::ffff:127.0.0.1" -> "127.0.0.1").
  if (ip.startsWith("::ffff:")) return ip.slice(7);
  return ip;
}

function ipv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    value = (value << 8) | num;
  }
  return value >>> 0;
}

function matchesEntry(clientIp, entry) {
  const ip = normalizeIp(clientIp);
  const rule = entry.trim();
  if (!rule) return false;

  if (rule.includes("/")) {
    const [network, bitsRaw] = rule.split("/");
    const bits = Number(bitsRaw);
    const clientInt = ipv4ToInt(ip);
    const networkInt = ipv4ToInt(network);
    if (clientInt === null || networkInt === null) return false;
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
    if (bits === 0) return true;
    const mask = (0xffffffff << (32 - bits)) >>> 0;
    return (clientInt & mask) === (networkInt & mask);
  }

  return ip === normalizeIp(rule);
}

export function parseAllowedIps(env = process.env) {
  return (env.ADMIN_ALLOWED_IPS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isIpAllowed(clientIp, allowedIps) {
  if (!allowedIps || allowedIps.length === 0) return false;
  return allowedIps.some((entry) => matchesEntry(clientIp, entry));
}

export function buildAdminIpAllowlist(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  const isProduction = nodeEnv === "production";
  const allowedIps = parseAllowedIps(env);

  return function adminIpAllowlist(req, res, next) {
    // Development (or non-production) with no configuration: allow all.
    if (!isProduction && allowedIps.length === 0) {
      return next();
    }

    // Production with no configuration: deny all.
    if (allowedIps.length === 0) {
      const err = new Error("Forbidden");
      err.status = 403;
      err.code = "FORBIDDEN";
      return next(err);
    }

    const clientIp =
      req.ip ||
      (req.socket && req.socket.remoteAddress) ||
      (req.connection && req.connection.remoteAddress) ||
      "";

    if (isIpAllowed(clientIp, allowedIps)) {
      return next();
    }

    const err = new Error("Forbidden");
    err.status = 403;
    err.code = "FORBIDDEN";
    return next(err);
  };
}

export function createApp(env = process.env) {
  const app = express();

  // Attach a request ID to every request for inclusion in error responses.
  app.use((req, res, next) => {
    req.id = req.headers["x-request-id"] || randomUUID();
    res.setHeader("x-request-id", req.id);
    next();
  });

  app.use(express.json());
  app.use(auditMiddleware);

  // Admin endpoints are restricted by IP allowlist (SEC-027).
  const adminIpAllowlist = buildAdminIpAllowlist(env);
  app.use("/admin", adminIpAllowlist);

  app.use("/merchants", merchantsRouter);
  app.use("/payments", paymentsRouter);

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
if (process.env.NODE_ENV !== "test") {
  app.listen(PORT, () => console.log(`Pulsar API running on port ${PORT}`));
}

export default app;