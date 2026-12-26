// SPDX-License-Identifier: MIT
/**
 * Stellar contract client — thin wrapper around stellar-sdk contract invocation.
 * Reads CONTRACT_ID, STELLAR_NETWORK, STELLAR_RPC_URL from environment.
 */
import { Contract, SorobanRpc as rpc, TransactionBuilder, Networks, Keypair, StrKey } from "@stellar/stellar-sdk";
import { CircuitBreaker } from "./circuitBreaker.js";

const CONTRACT_ID = process.env.CONTRACT_ID;
const NETWORK = process.env.STELLAR_NETWORK || "testnet";
const RPC_URL = process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const SOURCE_SECRET = process.env.SOURCE_SECRET_KEY;
const RPC_TIMEOUT_MS = Number(process.env.SOROBAN_RPC_TIMEOUT_MS) || 30000;

const NETWORK_PASSPHRASE =
  NETWORK === "mainnet" ? Networks.PUBLIC : Networks.TESTNET;

/**
 * Whether an RPC error means the network is unhealthy. A missing account (404)
 * or a rejected request is an answer from a working RPC, so it must not trip
 * the circuit.
 */
export function isRpcFailure(err) {
  const status = err?.response?.status ?? err?.code;
  if (status === 429) return true;
  if (status >= 400 && status < 500) return false;
  // JSON-RPC: invalid request, unknown method, invalid params.
  return !(status >= -32602 && status <= -32600);
}

/** Shared by every RPC call in the process; its state is exposed on /health. */
export const rpcCircuitBreaker = new CircuitBreaker({
  name: "soroban-rpc",
  failureThreshold: Number(process.env.RPC_CIRCUIT_FAILURE_THRESHOLD) || 5,
  recoveryTimeoutMs: Number(process.env.RPC_CIRCUIT_RECOVERY_MS) || 30_000,
  callTimeoutMs: Number(process.env.RPC_TIMEOUT_MS) || 10_000,
  isFailure: isRpcFailure,
});

let _server;
/** RPC server facade whose calls all go through the circuit breaker. */
function server() {
  if (!_server) {
    const target = new rpc.Server(RPC_URL);
    const guarded = (method) => (...args) =>
      rpcCircuitBreaker.execute(() => target[method](...args));
    _server = {
      getAccount: guarded("getAccount"),
      simulateTransaction: guarded("simulateTransaction"),
      sendTransaction: guarded("sendTransaction"),
      getTransaction: guarded("getTransaction"),
    };
  }
  return _server;
}

/**
 * Wrap an RPC promise with a timeout. Rejects with ContractTimeoutError
 * (status 504) if the call exceeds SOROBAN_RPC_TIMEOUT_MS.
 */
export async function withTimeout(promise, label = "rpc") {
  const startedAt = Date.now();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const elapsed = Date.now() - startedAt;
      console.error(
        `[contractClient] RPC timeout after ${elapsed}ms (limit ${RPC_TIMEOUT_MS}ms) for ${label} at ${RPC_URL}`
      );
      reject(new ContractTimeoutError(label, elapsed, RPC_URL));
    }, RPC_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Invoke a read-only (view) contract function.
 */
export async function view(fn, args = []) {
  const contract = new Contract(CONTRACT_ID);
  const op = contract.call(fn, ...args);
  const result = await withTimeout(
    server().simulateTransaction(
      new TransactionBuilder(await _sourceAccount(), { fee: "100", networkPassphrase: NETWORK_PASSPHRASE })
        .addOperation(op)
        .setTimeout(30)
        .build()
    ),
    "simulateTransaction"
  );
  if (rpc.Api.isSimulationError(result)) {
    throw new ContractError(result.error);
  }
  return result.result?.retval;
}

/**
 * Invoke a state-mutating contract function.
 */
export async function invoke(fn, args = []) {
  const keypair = Keypair.fromSecret(SOURCE_SECRET);
  const contract = new Contract(CONTRACT_ID);
  const account = await withTimeout(server().getAccount(keypair.publicKey()), "getAccount");
  const op = contract.call(fn, ...args);

  let fee = BASE_FEE;
  let lastError;

  const sim = await withTimeout(server().simulateTransaction(tx), "simulateTransaction");
  if (rpc.Api.isSimulationError(sim)) throw new ContractError(sim.error);

      let tx = new TransactionBuilder(account, {
        fee: String(fee),
        networkPassphrase: NETWORK_PASSPHRASE,
      })
        .addOperation(op)
        .setTimeout(30)
        .build();

  const sendResult = await withTimeout(server().sendTransaction(tx), "sendTransaction");
  if (sendResult.status === "ERROR") throw new ContractError(sendResult.errorResult?.result().toString());

  // Poll for result
  let getResult;
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    getResult = await withTimeout(server().getTransaction(sendResult.hash), "getTransaction");
    if (getResult.status !== rpc.Api.GetTransactionStatus.NOT_FOUND) break;
  }
  if (getResult.status === rpc.Api.GetTransactionStatus.FAILED) {
    throw new ContractError("Transaction failed");
  }

  throw lastError ?? new ContractError("Transaction failed");
}

/**
 * Invoke process_payment_with_signature for a single order and return a
 * structured result instead of throwing. Used by batch submission so a single
 * failing order does not abort the whole batch.
 *
 * @param {object} order - payment order payload
 * @returns {Promise<{success: boolean, result?: any, error?: string}>}
 */
export async function invokePaymentWithSignature(order) {
  try {
    const result = await invoke("process_payment_with_signature", order.args ?? []);
    return { success: true, result };
  } catch (err) {
    return { success: false, error: err?.message ?? String(err) };
  }
}

/**
 * Submit each order as a separate Soroban transaction, collecting per-order
 * success/failure. Never throws for individual order failures; the caller
 * receives a result entry for every order in the input array.
 *
 * @param {Array<object>} orders - array of payment orders
 * @returns {Promise<Array<{success: boolean, result?: any, error?: string}>>}
 */
export async function batchInvoke(orders = []) {
  const results = [];
  for (const order of orders) {
    results.push(await invokePaymentWithSignature(order));
  }
  return results;
}

async function _sourceAccount() {
  const keypair = SOURCE_SECRET ? Keypair.fromSecret(SOURCE_SECRET) : Keypair.random();
  return withTimeout(server().getAccount(keypair.publicKey()), "getAccount").catch((err) => {
    if (err instanceof ContractTimeoutError) throw err;
    return { accountId: () => keypair.publicKey(), sequenceNumber: () => "0", incrementSequenceNumber: () => {} };
  });
}

/**
 * Validate that a value is a well-formed Stellar Ed25519 public key (G-address).
 * @param {unknown} address
 * @returns {boolean}
 */
export function validateStellarAddress(address) {
  if (typeof address !== "string") return false;
  try {
    return StrKey.isValidEd25519PublicKey(address);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Admin address cache + admin_transferred event subscription (SEC-028)
// ---------------------------------------------------------------------------

let _cachedAdmin = process.env.ADMIN_ADDRESS || null;
let _cachedAdminUpdatedAt = null;

/**
 * Return the currently cached admin address (or null if unknown).
 * @returns {string | null}
 */
export function getCachedAdmin() {
  return _cachedAdmin;
}

/**
 * Update the cached admin address. Called by the event subscription and by
 * startup config loading.
 * @param {string | null} address
 */
export function setCachedAdmin(address) {
  if (address !== null && !validateStellarAddress(address)) {
    throw new ContractError(`Invalid admin address: ${address}`);
  }
  _cachedAdmin = address;
  _cachedAdminUpdatedAt = new Date();
}

/**
 * Timestamp of the last cached admin update, or null if never updated.
 * @returns {Date | null}
 */
export function getCachedAdminUpdatedAt() {
  return _cachedAdminUpdatedAt;
}

/**
 * Check whether an address is the currently authoritative admin.
 * @param {unknown} address
 * @returns {boolean}
 */
export function isCurrentAdmin(address) {
  return typeof address === "string" && _cachedAdmin !== null && address === _cachedAdmin;
}

/**
 * Extract the new admin address from a Soroban event value. Handles both
 * decoded SDK values (address string) and raw XDR/base64-encoded values.
 * @param {any} event
 * @returns {string | null}
 */
function _extractAdminFromEvent(event) {
  const candidates = [
    event?.value,
    event?.body?.value,
    event?.topics?.[1],
    event?.body?.topics?.[1],
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && validateStellarAddress(candidate)) {
      return candidate;
    }
    // Address objects from the SDK expose toString() / address()
    if (candidate && typeof candidate === "object") {
      const asString =
        typeof candidate.address === "function" ? candidate.address() :
        typeof candidate.toString === "function" ? candidate.toString() : null;
      if (typeof asString === "string" && validateStellarAddress(asString)) {
        return asString;
      }
    }
  }
  return null;
}

/**
 * Poll the Soroban RPC for `admin_transferred` contract events and invoke
 * `onAdminTransferred(newAdmin, event)` whenever a new admin is observed.
 * The cached admin is updated before the callback runs so that request
 * handlers immediately reject the old admin.
 *
 * @param {object} [options]
 * @param {(newAdmin: string, event: any) => void | Promise<void>} [options.onAdminTransferred]
 * @param {number} [options.intervalMs=5000] - polling interval
 * @param {number} [options.startLedger] - ledger to start from (defaults to latest)
 * @returns {{ stop: () => void }}
 */
export function subscribeAdminTransferred(options = {}) {
  const {
    onAdminTransferred,
    intervalMs = 5000,
    startLedger,
  } = options;

  let cursor = startLedger ?? null;
  let stopped = false;
  let timer = null;

  const poll = async () => {
    if (stopped) return;
    try {
      const filters = [{ type: "contract", contractIds: [CONTRACT_ID] }];
      const request = cursor !== null
        ? { filters, cursor }
        : { filters, startLedger: cursor ?? 0 };
      const response = await server().getEvents(request);
      const events = response?.events ?? [];
      for (const event of events) {
        const topicNames = (event.topic ?? []).map((t) =>
          typeof t === "string" ? t : t?.toString?.() ?? ""
        );
        const isAdminTransfer =
          topicNames.some((t) => t.includes("admin_transferred")) ||
          event?.type === "admin_transferred";
        if (!isAdminTransfer) continue;
        const newAdmin = _extractAdminFromEvent(event);
        if (!newAdmin) continue;
        if (newAdmin === _cachedAdmin) continue;
        setCachedAdmin(newAdmin);
        if (typeof onAdminTransferred === "function") {
          await onAdminTransferred(newAdmin, event);
        }
      }
      if (response?.cursor) cursor = response.cursor;
    } catch (err) {
      // Polling errors are non-fatal; log and retry on next tick.
      console.error("[contractClient] admin_transferred poll error:", err?.message ?? err);
    } finally {
      if (!stopped) {
        timer = setTimeout(poll, intervalMs);
      }
    }
  };

  poll();

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

export class ContractError extends Error {
  constructor(message) {
    super(message);
    this.name = "ContractError";
  }
}

export class ContractTimeoutError extends ContractError {
  constructor(label, elapsedMs, url) {
    super(`Soroban RPC timeout after ${elapsedMs}ms for ${label} at ${url}`);
    this.name = "ContractTimeoutError";
    this.isTimeout = true;
    this.status = 504;
    this.label = label;
    this.elapsedMs = elapsedMs;
    this.url = url;
  }
}
