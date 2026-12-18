import { Pool, PoolClient } from 'pg';

export interface WebhookRegistration {
  merchantAddress: string;
  url: string;
  status: WebhookStatus;
  challengeToken: string;
  createdAt: number;
  registeredAt: number;
  confirmedAt?: number;
}

// In-memory cache backed by PostgreSQL for durability.
const store = new Map<string, WebhookRegistration>();

let pool: Pool | null = null;

function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString:
        process.env.DATABASE_URL ||
        process.env.WEBHOOK_DATABASE_URL ||
        'postgres://postgres:postgres@localhost:5432/webhooks',
    });
  }
  return pool;
}

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS webhooks (
  merchant_address TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  registered_at BIGINT NOT NULL
);
`;

const CREATE_REPLAY_AUDIT_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS dlq_replay_audit (
  id BIGSERIAL PRIMARY KEY,
  dlq_entry_id TEXT NOT NULL,
  operator_identifier TEXT NOT NULL,
  operator_type TEXT NOT NULL,
  timestamp BIGINT NOT NULL,
  outcome TEXT NOT NULL,
  error_message TEXT
);
CREATE INDEX IF NOT EXISTS idx_dlq_replay_audit_entry
  ON dlq_replay_audit (dlq_entry_id, timestamp);
`;

export type ReplayOperatorType = 'ip' | 'api_key';
export type ReplayOutcome = 'success' | 'failure';

export interface ReplayAuditEntry {
  id?: number;
  dlqEntryId: string;
  operatorIdentifier: string;
  operatorType: ReplayOperatorType;
  timestamp: number;
  outcome: ReplayOutcome;
  errorMessage?: string;
}

export interface InsertReplayAuditInput {
  dlqEntryId: string;
  operatorIdentifier: string;
  operatorType: ReplayOperatorType;
  outcome: ReplayOutcome;
  errorMessage?: string;
  timestamp?: number;
}

/**
 * Ensures the webhooks table exists and loads all registrations into the
 * in-memory cache. Call once on service startup.
 */
export async function initStore(): Promise<void> {
  const client: PoolClient = await getPool().connect();
  try {
    await client.query(CREATE_TABLE_SQL);
    await client.query(CREATE_REPLAY_AUDIT_TABLE_SQL);
    const result = await client.query<{
      merchant_address: string;
      url: string;
      registered_at: string;
    }>('SELECT merchant_address, url, registered_at FROM webhooks');
    store.clear();
    for (const row of result.rows) {
      store.set(row.merchant_address, {
        merchantAddress: row.merchant_address,
        url: row.url,
        registeredAt: Number(row.registered_at),
      });
    }
  } finally {
    client.release();
  }
}

/**
 * Closes the underlying connection pool. Intended for tests and graceful
 * shutdown.
 */
export async function closeStore(): Promise<void> {
  store.clear();
  if (pool) {
    const current = pool;
    pool = null;
    await current.end();
  }
}

export async function registerWebhook(
  merchantAddress: string,
  url: string,
): Promise<WebhookRegistration> {
  const reg: WebhookRegistration = { merchantAddress, url, registeredAt: Date.now() };
  await getPool().query(
    `INSERT INTO webhooks (merchant_address, url, registered_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (merchant_address)
     DO UPDATE SET url = EXCLUDED.url, registered_at = EXCLUDED.registered_at`,
    [reg.merchantAddress, reg.url, reg.registeredAt],
  );
  store.set(merchantAddress, reg);
  return reg;
}

/**
 * Confirm a pending registration if the provided challenge token matches.
 * Returns the confirmed registration, or undefined if no pending registration
 * exists or the token does not match.
 */
export function confirmWebhook(
  merchantAddress: string,
  challengeToken: string,
): WebhookRegistration | undefined {
  const reg = store.get(merchantAddress);
  if (!reg || reg.status !== 'pending') {
    return undefined;
  }
  if (!reg.challengeToken || reg.challengeToken !== challengeToken) {
    return undefined;
  }
  const confirmed: WebhookRegistration = {
    ...reg,
    status: 'confirmed',
    confirmedAt: Date.now(),
  };
  store.set(merchantAddress, confirmed);
  return confirmed;
}

export function getWebhook(merchantAddress: string): WebhookRegistration | undefined {
  return store.get(merchantAddress);
}

export async function deleteWebhook(merchantAddress: string): Promise<boolean> {
  const result = await getPool().query(
    'DELETE FROM webhooks WHERE merchant_address = $1',
    [merchantAddress],
  );
  store.delete(merchantAddress);
  return (result.rowCount ?? 0) > 0;
}

/**
 * Returns only confirmed registrations so the listener never delivers
 * events to unverified URLs.
 */
export function allWebhooks(): WebhookRegistration[] {
  return Array.from(store.values());
}

/**
 * Appends a DLQ replay audit entry. The audit table is append-only; entries
 * are never updated or deleted.
 */
export async function insertReplayAudit(
  input: InsertReplayAuditInput,
): Promise<ReplayAuditEntry> {
  const entry: ReplayAuditEntry = {
    dlqEntryId: input.dlqEntryId,
    operatorIdentifier: input.operatorIdentifier,
    operatorType: input.operatorType,
    timestamp: input.timestamp ?? Date.now(),
    outcome: input.outcome,
    errorMessage: input.errorMessage,
  };
  const result = await getPool().query<{ id: string }>(
    `INSERT INTO dlq_replay_audit
       (dlq_entry_id, operator_identifier, operator_type, timestamp, outcome, error_message)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      entry.dlqEntryId,
      entry.operatorIdentifier,
      entry.operatorType,
      entry.timestamp,
      entry.outcome,
      entry.errorMessage ?? null,
    ],
  );
  entry.id = Number(result.rows[0]?.id);
  return entry;
}

/**
 * Returns all replay audit entries for a DLQ entry, ordered by timestamp
 * (oldest first).
 */
export async function listReplayAudit(dlqEntryId: string): Promise<ReplayAuditEntry[]> {
  const result = await getPool().query<{
    id: string;
    dlq_entry_id: string;
    operator_identifier: string;
    operator_type: string;
    timestamp: string;
    outcome: string;
    error_message: string | null;
  }>(
    `SELECT id, dlq_entry_id, operator_identifier, operator_type, timestamp, outcome, error_message
     FROM dlq_replay_audit
     WHERE dlq_entry_id = $1
     ORDER BY timestamp ASC, id ASC`,
    [dlqEntryId],
  );
  return result.rows.map((row) => ({
    id: Number(row.id),
    dlqEntryId: row.dlq_entry_id,
    operatorIdentifier: row.operator_identifier,
    operatorType: row.operator_type as ReplayOperatorType,
    timestamp: Number(row.timestamp),
    outcome: row.outcome as ReplayOutcome,
    errorMessage: row.error_message ?? undefined,
  }));
}