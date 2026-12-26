const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const indexerRoot = path.resolve(__dirname, '..');

// Load the indexer module with a mocked `pg` so no live database is required.
function loadIndexerWithMockedPool() {
  const poolConfigs = [];
  const poolErrorHandlers = [];
  const logs = [];

  const poolModulePath = require.resolve('pg', { paths: [indexerRoot] });
  const originalCache = require.cache[poolModulePath];

  class MockPool {
    constructor(config) {
      poolConfigs.push(config);
      this.config = config;
      this.on = (event, handler) => {
        if (event === 'error') {
          poolErrorHandlers.push(handler);
        }
      };
      this.query = async () => ({ rows: [] });
      this.connect = async () => {
        const err = new Error('timeout exceeded when trying to connect');
        err.code = 'ETIMEDOUT';
        throw err;
      };
      this.end = async () => {};
    }
  }

  require.cache[poolModulePath] = {
    id: poolModulePath,
    filename: poolModulePath,
    loaded: true,
    exports: { Pool: MockPool },
  };

  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  const capture = (...args) => {
    logs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
  console.log = capture;
  console.error = capture;
  console.warn = capture;

  // Clear any cached indexer modules so the pool is constructed fresh.
  const indexerEntry = require.resolve(path.join(indexerRoot, 'src', 'index.js'));
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(path.join(indexerRoot, 'src'))) {
      delete require.cache[key];
    }
  }

  let loadError = null;
  try {
    require(indexerEntry);
  } catch (err) {
    loadError = err;
  }

  const restore = () => {
    console.log = originalLog;
    console.error = originalError;
    console.warn = originalWarn;
    if (originalCache) {
      require.cache[poolModulePath] = originalCache;
    } else {
      delete require.cache[poolModulePath];
    }
  };

  return { poolConfigs, poolErrorHandlers, logs, loadError, restore };
}

test('indexer pool is configured with connection and idle timeouts', () => {
  const { poolConfigs, loadError, restore } = loadIndexerWithMockedPool();
  try {
    assert.strictEqual(loadError, null, `indexer failed to load: ${loadError && loadError.message}`);
    assert.ok(poolConfigs.length > 0, 'expected a pg Pool to be constructed');
    const config = poolConfigs[0];
    assert.strictEqual(
      Number(config.connectionTimeoutMillis),
      5000,
      'connectionTimeoutMillis should default to 5000'
    );
    assert.strictEqual(
      Number(config.idleTimeoutMillis),
      30000,
      'idleTimeoutMillis should default to 30000'
    );
  } finally {
    restore();
  }
});

test('pool error handler logs a clear error when connection timeout is exceeded', () => {
  const { poolErrorHandlers, logs, loadError, restore } = loadIndexerWithMockedPool();
  try {
    assert.strictEqual(loadError, null, `indexer failed to load: ${loadError && loadError.message}`);
    assert.ok(poolErrorHandlers.length > 0, 'expected an error handler to be registered on the pool');

    const timeoutError = new Error('timeout exceeded when trying to connect');
    timeoutError.code = 'ETIMEDOUT';

    for (const handler of poolErrorHandlers) {
      handler(timeoutError);
    }

    const combined = logs.join('\n').toLowerCase();
    assert.match(
      combined,
      /timeout|timed out/,
      `expected a timeout error to be logged, got: ${combined}`
    );
  } finally {
    restore();
  }
});

test('pool connect rejects with a timeout error when the database is unavailable', async () => {
  const { poolConfigs, loadError, restore } = loadIndexerWithMockedPool();
  try {
    assert.strictEqual(loadError, null, `indexer failed to load: ${loadError && loadError.message}`);
    assert.ok(poolConfigs.length > 0, 'expected a pg Pool to be constructed');

    const MockPool = require(require.resolve('pg', { paths: [indexerRoot] })).Pool;
    const pool = new MockPool(poolConfigs[0]);

    await assert.rejects(
      () => pool.connect(),
      (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message.toLowerCase(), /timeout|timed out/);
        return true;
      }
    );
  } finally {
    restore();
  }
});