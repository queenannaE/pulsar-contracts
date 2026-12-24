// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { Pool } from "pg";
import { createAnalyticsApp } from "./api";

const ROUTES = ["summary", "trends", "segments", "custom-report", "tokens", "timeseries"];

describe("analytics API", () => {
  let server: Server;
  let queries: number;

  async function start(): Promise<void> {
    queries = 0;
    const pool = {
      query: async () => {
        queries += 1;
        return { rows: [{ payment_count: 2, refund_count: 1 }] };
      },
    } as unknown as Pool;
    server = createAnalyticsApp("", pool).listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
  }

  const get = (route: string, authorization?: string) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/analytics/${route}`, {
      headers: authorization ? { authorization } : {},
    });

  beforeEach(() => {
    process.env.ANALYTICS_API_KEYS = "key-a,key-b";
  });

  afterEach(async () => {
    delete process.env.ANALYTICS_API_KEYS;
    delete process.env.ANALYTICS_RATE_LIMIT_MAX;
    delete process.env.ANALYTICS_RATE_LIMIT_WINDOW_SECONDS;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it("protects every analytics route", async () => {
    await start();
    for (const route of ROUTES) {
      assert.equal((await get(route)).status, 401, route);
      assert.equal((await get(route, "Basic abc")).status, 401, route);
      assert.equal((await get(route, "Bearer wrong")).status, 403, route);
    }
    assert.equal(queries, 0);
  });

  it("serves the summary to a valid key", async () => {
    await start();
    const res = await get("summary", "Bearer key-a");
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { refund_rate: number }).refund_rate, 0.5);
  });

  it("serves the remaining reports to a valid key", async () => {
    await start();
    for (const route of ["trends", "segments", "custom-report?merchant_id=m", "tokens"]) {
      assert.equal((await get(route, "Bearer key-a")).status, 200, route);
    }
  });

  it("defaults to 60 requests per minute", async () => {
    await start();
    for (let i = 0; i < 60; i += 1) {
      assert.equal((await get("summary", "Bearer key-a")).status, 200);
    }
    assert.equal((await get("summary", "Bearer key-a")).status, 429);
  });

  it("limits each key separately, with Retry-After and no database access", async () => {
    process.env.ANALYTICS_RATE_LIMIT_MAX = "2";
    process.env.ANALYTICS_RATE_LIMIT_WINDOW_SECONDS = "30";
    await start();
    await get("summary", "Bearer key-a");
    await get("trends", "Bearer key-a");
    const before = queries;

    const limited = await get("summary", "bearer   key-a");
    assert.equal(limited.status, 429);
    const retryAfter = Number(limited.headers.get("retry-after"));
    assert.ok(retryAfter > 0 && retryAfter <= 30);
    assert.equal(queries, before);

    assert.equal((await get("summary", "Bearer key-b")).status, 200);
  });

  it("returns an empty-state meta payload for trends when no data exists", async () => {
    await start();
    const start = "2024-01-01";
    const end = "2024-01-31";
    const res = await get(`trends?start=${start}&end=${end}`, "Bearer key-a");

    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      trends: unknown[];
      meta: { start: string; end: string; record_count: number };
      empty: boolean;
    };
    assert.deepEqual(body.trends, []);
    assert.deepEqual(body.meta, { start, end, record_count: 0 });
    assert.equal(body.empty, true);
  });

  it("matches the summary response snapshot", async () => {
    await start();
    const res = await get("summary", "Bearer key-a");

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      payment_count: 2,
      refund_count: 1,
      refund_rate: 0.5,
    });
  });
});
