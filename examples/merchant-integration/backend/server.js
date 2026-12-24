'use strict';

/**
 * Minimal Express backend for the merchant integration example.
 *
 * Endpoints:
 *   POST /api/orders            Create a signed PaymentOrder (SDK createOrder/signOrder)
 *   GET  /api/orders/:id        Fetch a stored order (used by the frontend)
 *   POST /api/webhooks/pulsar   Receive Pulsar webhooks (HMAC verified, raw body)
 *   GET  /api/receipts/:orderId Receipt fields per docs/RECEIPT_FORMAT.md
 *   GET  /api/health            Liveness probe
 *
 * Run against testnet:
 *   PULSAR_API_URL=https://testnet-api.pulsar.example \
 *   PULSAR_API_KEY=test-api-key \
 *   PULSAR_WEBHOOK_SECRET=test-webhook-secret \
 *   MERCHANT_ADDRESS=0x0000000000000000000000000000000000000001 \
 *   node server.js
 */

const crypto = require('crypto');
const express = require('express');
const cors = require('cors');

// The SDK is consumed from the monorepo source in this example.
// In a real integration you would `npm install @pulsar/sdk` instead.
const { createOrder, signOrder } = require('../../../sdk/src/index');

const PORT = Number(process.env.PORT || 4000);
const PULSAR_API_URL = process.env.PULSAR_API_URL || 'https://testnet-api.pulsar.example';
const PULSAR_API_KEY = process.env.PULSAR_API_KEY || 'test-api-key';
const PULSAR_WEBHOOK_SECRET = process.env.PULSAR_WEBHOOK_SECRET || 'test-webhook-secret';
const MERCHANT_ADDRESS = process.env.MERCHANT_ADDRESS || '0x0000000000000000000000000000000000000001';
const MERCHANT_NAME = process.env.MERCHANT_NAME || 'Example Merchant';
const DEFAULT_ASSET = process.env.DEFAULT_ASSET || 'USDC';
const DEFAULT_NETWORK = process.env.DEFAULT_NETWORK || 'testnet';

// In-memory stores. Replace with a database in production.
const orders = new Map();
const webhookEvents = [];
const receipts = new Map();

const app = express();
app.use(cors());

// ---------------------------------------------------------------------------
// Webhook receiver
//
// Must be registered BEFORE express.json() so we can read the raw request body
// and verify the HMAC signature exactly as documented in
// docs/WEBHOOK_SIGNATURE_VERIFICATION.md.
// ---------------------------------------------------------------------------
app.post(
  '/api/webhooks/pulsar',
  express.raw({ type: '*/*', limit: '1mb' }),
  (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    const signatureHeader = req.get('X-Pulsar-Signature') || '';
    const timestampHeader = req.get('X-Pulsar-Timestamp') || '';

    if (!verifySignature(rawBody, signatureHeader, timestampHeader)) {
      return res.status(401).json({ error: 'invalid_signature' });
    }

    let event;
    try {
      event = JSON.parse(rawBody.toString('utf8'));
    } catch (err) {
      return res.status(400).json({ error: 'invalid_json' });
    }

    if (!event || typeof event !== 'object' || !event.type) {
      return res.status(400).json({ error: 'invalid_event' });
    }

    webhookEvents.push({
      receivedAt: new Date().toISOString(),
      type: event.type,
      event,
    });

    if (event.type === 'payment_processed') {
      const data = event.data || {};
      const orderId = data.orderId || data.order_id;
      if (orderId) {
        const order = orders.get(orderId);
        if (order) {
          order.status = 'paid';
          order.paidAt = data.processedAt || data.processed_at || new Date().toISOString();
          order.transactionHash = data.transactionHash || data.transaction_hash || null;
          order.paidAmount = data.amount || order.amount;
          order.paidAsset = data.asset || order.asset;
          orders.set(orderId, order);
        }

        receipts.set(orderId, buildReceipt(orderId, data));
      }
    }

    // Always acknowledge quickly; Pulsar retries on non-2xx responses.
    return res.status(200).json({ received: true });
  }
);

// JSON parsing for the remaining API routes.
app.use(express.json());

// ---------------------------------------------------------------------------
// Order creation
// ---------------------------------------------------------------------------
app.post('/api/orders', async (req, res) => {
  try {
    const body = req.body || {};
    const amount = body.amount;
    const asset = body.asset || DEFAULT_ASSET;
    const description = body.description || 'Example order';

    if (amount === undefined || amount === null || Number.isNaN(Number(amount)) || Number(amount) <= 0) {
      return res.status(400).json({ error: 'amount must be a positive number' });
    }

    const orderInput = {
      merchantAddress: MERCHANT_ADDRESS,
      merchantName: MERCHANT_NAME,
      amount: String(amount),
      asset,
      network: body.network || DEFAULT_NETWORK,
      description,
      metadata: body.metadata || {},
    };

    // createOrder builds the unsigned PaymentOrder payload.
    const unsignedOrder = await createOrder(orderInput);

    // signOrder attaches the merchant signature required by the API.
    const signedOrder = await signOrder(unsignedOrder, {
      apiKey: PULSAR_API_KEY,
      apiUrl: PULSAR_API_URL,
    });

    const orderId =
      signedOrder.id ||
      signedOrder.orderId ||
      unsignedOrder.id ||
      crypto.randomUUID();

    const stored = {
      id: orderId,
      status: 'pending',
      amount: String(amount),
      asset,
      network: orderInput.network,
      description,
      merchantAddress: MERCHANT_ADDRESS,
      merchantName: MERCHANT_NAME,
      createdAt: new Date().toISOString(),
      signedOrder,
    };

    orders.set(orderId, stored);

    return res.status(201).json({
      order: {
        id: stored.id,
        status: stored.status,
        amount: stored.amount,
        asset: stored.asset,
        network: stored.network,
        description: stored.description,
        merchantAddress: stored.merchantAddress,
        merchantName: stored.merchantName,
        createdAt: stored.createdAt,
      },
      signedOrder,
    });
  } catch (err) {
    console.error('Failed to create order:', err);
    return res.status(500).json({ error: 'order_creation_failed', message: err.message });
  }
});

app.get('/api/orders/:id', (req, res) => {
  const order = orders.get(req.params.id);
  if (!order) {
    return res.status(404).json({ error: 'order_not_found' });
  }
  return res.json({
    order: {
      id: order.id,
      status: order.status,
      amount: order.amount,
      asset: order.asset,
      network: order.network,
      description: order.description,
      merchantAddress: order.merchantAddress,
      merchantName: order.merchantName,
      createdAt: order.createdAt,
      paidAt: order.paidAt || null,
      transactionHash: order.transactionHash || null,
    },
  });
});

// ---------------------------------------------------------------------------
// Receipt endpoint (fields per docs/RECEIPT_FORMAT.md)
// ---------------------------------------------------------------------------
app.get('/api/receipts/:orderId', (req, res) => {
  const receipt = receipts.get(req.params.orderId);
  if (!receipt) {
    const order = orders.get(req.params.orderId);
    if (order && order.status === 'paid') {
      return res.json(buildReceipt(order.id, order));
    }
    return res.status(404).json({ error: 'receipt_not_found' });
  }
  return res.json(receipt);
});

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', network: DEFAULT_NETWORK });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Verify the X-Pulsar-Signature header.
 *
 * Per docs/WEBHOOK_SIGNATURE_VERIFICATION.md the header is formatted as
 *   t=<unix_timestamp>,v1=<hex_hmac_sha256>
 * where the HMAC is computed over `${timestamp}.${rawBody}` using the shared
 * webhook secret. A bare hex signature (no `t=` prefix) is also accepted and
 * computed over the raw body alone.
 */
function verifySignature(rawBody, signatureHeader, timestampHeader) {
  if (!signatureHeader) return false;

  const parts = {};
  for (const segment of signatureHeader.split(',')) {
    const idx = segment.indexOf('=');
    if (idx === -1) continue;
    parts[segment.slice(0, idx).trim()] = segment.slice(idx + 1).trim();
  }

  const timestamp = parts.t || timestampHeader || '';
  const provided = parts.v1 || parts.v0 || (parts.t ? '' : signatureHeader.trim());
  if (!provided) return false;

  // Reject stale timestamps (5 minute tolerance) when a timestamp is present.
  if (timestamp) {
    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) return false;
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSeconds - ts) > 300) return false;
  }

  const signedPayload = timestamp
    ? Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody])
    : rawBody;

  const expected = crypto
    .createHmac('sha256', PULSAR_WEBHOOK_SECRET)
    .update(signedPayload)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided.toLowerCase(), 'utf8');

  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Build the receipt object returned by GET /api/receipts/:orderId.
 * Field names follow docs/RECEIPT_FORMAT.md.
 */
function buildReceipt(orderId, data) {
  const order = orders.get(orderId) || {};
  return {
    receiptId: data.receiptId || data.receipt_id || `rcpt_${orderId}`,
    orderId,
    status: 'paid',
    merchantName: order.merchantName || MERCHANT_NAME,
    merchantAddress: order.merchantAddress || MERCHANT_ADDRESS,
    amount: String(data.paidAmount || data.amount || order.amount || '0'),
    asset: data.paidAsset || data.asset || order.asset || DEFAULT_ASSET,
    network: order.network || DEFAULT_NETWORK,
    transactionHash: data.transactionHash || data.transaction_hash || order.transactionHash || null,
    processedAt: data.processedAt || data.processed_at || order.paidAt || new Date().toISOString(),
    description: order.description || 'Example order',
  };
}

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Merchant example backend listening on http://localhost:${PORT}`);
    console.log(`Pulsar API: ${PULSAR_API_URL} (network: ${DEFAULT_NETWORK})`);
  });
}

module.exports = { app, verifySignature, buildReceipt };