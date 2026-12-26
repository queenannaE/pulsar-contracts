// SPDX-License-Identifier: MIT
import express from "express";
import morgan from "morgan";
import { randomUUID } from "crypto";
import { createAnalyticsRouter, adminRegistry } from "./api";
import {
  requestIdMiddleware,
  errorHandler,
  notFoundHandler,
} from "@shared/error-middleware";

const PORT = Number(process.env.PORT ?? 3100);
const DATABASE_URL = process.env.DATABASE_URL ?? "";
const SHUTDOWN_TIMEOUT_MS = 10_000;
const CONTRACT_ID = process.env.CONTRACT_ID ?? "";
const RPC_URL = process.env.RPC_URL ?? "";
const EVENT_POLL_INTERVAL_MS = Number(
  process.env.ADMIN_EVENT_POLL_INTERVAL_MS ?? 5_000,
);

if (!DATABASE_URL) {
  console.error("DATABASE_URL environment variable is required");
  process.exit(1);
}

if (process.env.INITIAL_ADMIN_ADDRESS) {
  adminRegistry.setAdmin(process.env.INITIAL_ADMIN_ADDRESS);
}

let eventPollTimer: NodeJS.Timeout | null = null;
let lastLedgerCursor: string | null = null;

/**
 * Polls the contract for `admin_transferred` events and updates the cached
 * admin address used to authorize admin-only analytics endpoints.
 */
async function pollAdminTransferredEvents(): Promise<void> {
  if (!CONTRACT_ID || !RPC_URL) {
    return;
  }
  try {
    const response = await fetch(
      `${RPC_URL.replace(/\/$/, "")}/contracts/${CONTRACT_ID}/events?type=admin_transferred${
        lastLedgerCursor ? `&cursor=${encodeURIComponent(lastLedgerCursor)}` : ""
      }`,
    );
    if (!response.ok) {
      console.error(
        `[analytics] Failed to fetch admin_transferred events: ${response.status}`,
      );
      return;
    }
    const payload = (await response.json()) as {
      events?: Array<{
        type?: string;
        cursor?: string;
        new_admin?: string;
        admin?: string;
      }>;
      cursor?: string;
    };
    for (const event of payload.events ?? []) {
      if (event.type !== "admin_transferred") continue;
      const newAdmin = event.new_admin ?? event.admin;
      if (newAdmin) {
        adminRegistry.setAdmin(newAdmin);
        console.log(
          `[analytics] Cached admin address updated via admin_transferred event: ${newAdmin}`,
        );
      }
      if (event.cursor) {
        lastLedgerCursor = event.cursor;
      }
    }
    if (payload.cursor) {
      lastLedgerCursor = payload.cursor;
    }
  } catch (err) {
    console.error("[analytics] Error polling admin_transferred events:", err);
  }
}

function startAdminEventSubscription(): void {
  if (!CONTRACT_ID || !RPC_URL) {
    console.warn(
      "[analytics] CONTRACT_ID or RPC_URL not set; admin_transferred event subscription disabled",
    );
    return;
  }
  void pollAdminTransferredEvents();
  eventPollTimer = setInterval(() => {
    void pollAdminTransferredEvents();
  }, EVENT_POLL_INTERVAL_MS);
  eventPollTimer.unref?.();
}

function stopAdminEventSubscription(): void {
  if (eventPollTimer) {
    clearInterval(eventPollTimer);
    eventPollTimer = null;
  }
}
=======

let shuttingDown = false;
let inFlightOperations = 0;
let resolveDrained: (() => void) | null = null;

function trackOperation<T>(operation: Promise<T>): Promise<T> {
  inFlightOperations += 1;
  return operation.finally(() => {
    inFlightOperations -= 1;
    if (shuttingDown && inFlightOperations === 0 && resolveDrained) {
      resolveDrained();
    }
  });
}

function waitForDrain(timeoutMs: number): Promise<void> {
  if (inFlightOperations === 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      resolveDrained = null;
      resolve();
    }, timeoutMs);
    resolveDrained = () => {
      clearTimeout(timer);
      resolveDrained = null;
      resolve();
    };
  });
}

const app = express();

const isProduction = process.env.NODE_ENV === "production";
const logFormat = isProduction ? "combined" : "dev";

// Redact credentials from logged URLs (e.g. ?token=..., ?access_token=...)
function redactUrl(url: string): string {
  return url.replace(
    /([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|secret|password)=)[^&#]*/gi,
    "$1[REDACTED]"
  );
}

morgan.token("redacted-url", (req) => redactUrl(req.originalUrl || req.url));
morgan.token("redacted-auth", (req) => {
  const auth = req.headers.authorization;
  return auth ? "[REDACTED]" : "-";
});

const morganFormat = isProduction
  ? ':remote-addr - :remote-user [:date[clf]] ":method :redacted-url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent" auth=":redacted-auth"'
  : ":method :redacted-url :status :response-time ms - :res[content-length] auth=:redacted-auth";

app.use(morgan(morganFormat, { stream: process.stdout }));

app.use(requestIdMiddleware);
app.use(express.json());

app.get("/health", (_req, res) => {
  if (shuttingDown) {
    res.status(503).json({ status: "shutting_down" });
    return;
  }
  res.status(200).json({ status: "ok" });
});

app.use(createAnalyticsApp(DATABASE_URL));

const server = app.listen(PORT, () => {
  console.log(`[analytics] Service listening on port ${PORT}`);
  startAdminEventSubscription();
});

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[analytics] Received ${signal}, shutting down...`);
  stopAdminEventSubscription();
  server.close(() => {
    void waitForDrain(SHUTDOWN_TIMEOUT_MS).then(() => process.exit(0));
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
