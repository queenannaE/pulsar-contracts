// SPDX-License-Identifier: MIT
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { AnalyticsCache } from "./cache";

test("evicts expired entries and calls the loader again", async () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    const cache = new AnalyticsCache(1);
    const loader = mock.fn(async () => "value");
    await cache.getOrCompute("key", loader);
    await cache.getOrCompute("key", loader);
    assert.equal(loader.mock.callCount(), 1);
    mock.timers.tick(1100);
    assert.equal(await cache.getOrCompute("key", loader), "value");
    assert.equal(loader.mock.callCount(), 2);
    assert.equal(cache.size, 1);
  } finally {
    mock.timers.reset();
  }
});
