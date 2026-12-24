# Merchant Integration Example

A minimal but complete reference integration for accepting payments with the Stellar payment SDK. It shows the full merchant flow end to end:

- **Express backend** that creates signed orders and verifies webhooks
- **React frontend** that renders `CheckoutWidget` and displays receipts
- **Webhook handler** that verifies signatures before trusting a payment event
- **Receipt display** that renders the canonical receipt payload

Everything runs against **testnet** using the test credentials below. No real funds are involved.

---

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Project layout](#project-layout)
3. [Environment variables](#environment-variables)
4. [Install dependencies](#install-dependencies)
5. [Run the order-creation backend](#run-the-order-creation-backend)
6. [Run the React frontend](#run-the-react-frontend)
7. [Register the webhook URL](#register-the-webhook-url)
8. [View receipts](#view-receipts)
9. [Troubleshooting](#troubleshooting)
10. [Further reading](#further-reading)

---

## Prerequisites

| Requirement | Version | Notes |
| --- | --- | --- |
| Node.js | 18.x or newer | 20.x LTS recommended |
| npm | 9.x or newer | pnpm/yarn also work |
| A Stellar testnet account | — | Funded via Friendbot (see below) |
| `curl` | any | Used to test the webhook endpoint |

You do **not** need a deployed contract to try this example — the default `CONTRACT_ID` points at the shared testnet deployment. If you want to deploy your own, see the contract deployment guide in the repository root.

### Fund a testnet account

Generate a keypair and fund it with Friendbot:

```bash
# Using the Stellar CLI
stellar keys generate --global merchant-test --network testnet
stellar keys fund merchant-test --network testnet
stellar keys address merchant-test
```

Or fund any public key directly:

```bash
curl "https://friendbot.stellar.org?addr=<YOUR_PUBLIC_KEY>"
```

Keep the secret key for the merchant account and a second funded account to act as the **payer** in the checkout flow.

---

## Project layout

```
examples/merchant-integration/
├── README.md                  # this file
├── .env.example               # copy to .env and fill in
├── backend/
│   ├── package.json
│   └── src/
│       ├── server.js          # Express app: order creation + webhook handler
│       ├── orders.js          # in-memory order store (swap for your DB)
│       └── webhook.js         # signature verification
└── frontend/
    ├── package.json
    └── src/
        ├── App.jsx            # CheckoutWidget + receipt display
        └── main.jsx
```

---

## Environment variables

Copy the example file and fill in your values:

```bash
cp .env.example .env
```

| Variable | Required | Example | Description |
| --- | --- | --- | --- |
| `CONTRACT_ID` | yes | `C...` (56 chars) | The payment contract the widget talks to. Defaults to the shared testnet deployment. |
| `STELLAR_NETWORK` | yes | `testnet` | Must be `testnet` for this example. |
| `STELLAR_RPC_URL` | yes | `https://soroban-testnet.stellar.org` | Soroban RPC endpoint for the selected network. |
| `MERCHANT_PUBLIC_KEY` | yes | `G...` | Public key that receives payments. |
| `MERCHANT_SECRET_KEY` | yes | `S...` | Signs order payloads. **Never commit this.** |
| `PAYER_PUBLIC_KEY` | yes | `G...` | Test payer account used by the widget. |
| `PAYER_SECRET_KEY` | yes | `S...` | Signs the payment transaction in the browser demo. **Testnet only.** |
| `WEBHOOK_SECRET` | yes | any random string | Shared secret used to sign and verify webhook deliveries. |
| `WEBHOOK_URL` | no | `http://localhost:4000/webhooks/payment` | Where the backend expects deliveries. |
| `PORT` | no | `4000` | Backend port. |
| `VITE_API_URL` | no | `http://localhost:4000` | Backend URL used by the frontend. |

> **Security note:** the payer secret is exposed to the browser in this example purely so the demo runs without a wallet extension. In production, the payer signs with their own wallet and the merchant never sees a payer secret. Use throwaway testnet keys here.

Generate a webhook secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## Install dependencies

Install both workspaces from the example root:

```bash
cd examples/merchant-integration
npm install --workspaces
```

Or install each side separately:

```bash
cd backend  && npm install
cd ../frontend && npm install
```

---

## Run the order-creation backend

The backend exposes two routes:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/orders` | Creates an order and returns a signed order payload for the widget |
| `POST` | `/webhooks/payment` | Receives payment events and verifies the signature |
| `GET` | `/api/orders/:id` | Returns the current status and receipt for an order |

Start it:

```bash
cd backend
npm run dev
```

You should see:

```
Merchant backend listening on http://localhost:4000
Network: testnet
Contract: C...
```

Smoke-test order creation:

```bash
curl -s -X POST http://localhost:4000/api/orders \
  -H 'Content-Type: application/json' \
  -d '{"amount":"10.00","currency":"USD","description":"Test order"}' | jq
```

The response contains an `orderId` and a `signature` over the order payload. The frontend passes both to `CheckoutWidget`.

---

## Run the React frontend

In a second terminal:

```bash
cd frontend
npm run dev
```

Open <http://localhost:5173>. The page:

1. Calls `POST /api/orders` to create an order.
2. Renders `CheckoutWidget` with the signed order payload.
3. Waits for the payment to confirm on testnet.
4. Polls `GET /api/orders/:id` and renders the receipt once the webhook has been processed.

Approve the transaction in your wallet (or with the test payer key) to complete the flow.

---

## Register the webhook URL

The backend must be reachable by the payment service. For local development, expose it with a tunnel:

```bash
# Option A: cloudflared
cloudflared tunnel --url http://localhost:4000

# Option B: ngrok
ngrok http 4000
```

Take the public HTTPS URL and register it as your webhook endpoint:

```bash
curl -X POST "$STELLAR_RPC_URL/../webhooks" \
  -H "Authorization: Bearer $MERCHANT_SECRET_KEY" \
  -H 'Content-Type: application/json' \
  -d "{\"url\":\"https://<your-tunnel-host>/webhooks/payment\",\"secret\":\"$WEBHOOK_SECRET\"}"
```

> The exact registration endpoint depends on your deployment. If you are running the reference webhook relay locally, point it at `WEBHOOK_URL` in your `.env` instead.

### Verify the handler locally

Send a signed test delivery to confirm verification works:

```bash
BODY='{"event":"payment.confirmed","orderId":"ord_test_123","amount":"10.00","txHash":"abc123"}'
SIG=$(node -e "
  const crypto = require('crypto');
  const body = process.argv[1];
  const secret = process.argv[2];
  console.log(crypto.createHmac('sha256', secret).update(body).digest('hex'));
" "$BODY" "$WEBHOOK_SECRET")

curl -s -X POST http://localhost:4000/webhooks/payment \
  -H 'Content-Type: application/json' \
  -H "X-Webhook-Signature: $SIG" \
  -d "$BODY" | jq
```

A `200` response means the signature verified and the order was marked paid. A `401` means the signature did not match — check that `WEBHOOK_SECRET` is identical on both sides.

The handler compares signatures in constant time and rejects any request whose body was modified in transit. See [`docs/WEBHOOK_SIGNATURE_VERIFICATION.md`](../../docs/WEBHOOK_SIGNATURE_VERIFICATION.md) for the full algorithm, header names, and replay-protection guidance.

---

## View receipts

Once a payment is confirmed, the backend stores the receipt on the order. Fetch it:

```bash
curl -s http://localhost:4000/api/orders/<ORDER_ID> | jq '.receipt'
```

The frontend renders the same payload in the **Receipt** panel, including:

- order id, amount, and currency
- payer and merchant public keys
- transaction hash and ledger number
- confirmation timestamp
- the receipt signature

The receipt schema, field meanings, and canonical serialization rules are documented in [`docs/RECEIPT_FORMAT.md`](../../docs/RECEIPT_FORMAT.md). Use that document when building your own receipt renderer or verifying receipts server-side.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `Error: CONTRACT_ID is not set` | `.env` missing or not loaded | Copy `.env.example` to `.env` and restart the backend. |
| `Account not found` from RPC | Testnet account not funded | Run `stellar keys fund <name> --network testnet` or hit Friendbot. |
| Widget shows "network mismatch" | `STELLAR_NETWORK` is not `testnet` | Set `STELLAR_NETWORK=testnet` and restart both processes. |
| Webhook returns `401` | Signature mismatch | Confirm `WEBHOOK_SECRET` matches on sender and receiver, and that the raw body is used for verification (not re-serialized JSON). |
| Webhook never arrives | Backend not publicly reachable | Start a tunnel and re-register the HTTPS URL. |
| Order stays `pending` forever | Webhook not processed | Check backend logs; confirm the tunnel forwards to port `4000`. |
| `CORS` error in the browser | Frontend origin not allowed | Ensure `VITE_API_URL` points at the backend and that the backend allows `http://localhost:5173`. |
| `Transaction simulation failed` | Insufficient testnet balance or stale sequence number | Re-fund the payer account and retry. |
| Receipt panel empty | Payment not yet confirmed | Wait a few seconds; the frontend polls every 2s. |
| `EADDRINUSE` on port 4000 | Another process is using the port | Set `PORT=4001` in `.env` and update `VITE_API_URL`. |

Still stuck? Open an issue with the backend log output and the order id.

---

## Further reading

- [Webhook signature verification](../../docs/WEBHOOK_SIGNATURE_VERIFICATION.md) — canonical signing algorithm, headers, replay protection
- [Receipt format](../../docs/RECEIPT_FORMAT.md) — receipt schema and verification rules
- [Main README](../../README.md) — SDK overview and other examples

---

## Next steps for production

This example is intentionally small. Before going live you should:

- Replace the in-memory order store with a durable database.
- Move order signing to a KMS or HSM; never ship `MERCHANT_SECRET_KEY` in an app server's environment.
- Remove `PAYER_SECRET_KEY` entirely and let the payer sign with their own wallet.
- Persist webhook deliveries and make the handler idempotent on `eventId`.
- Serve the frontend over HTTPS and pin the backend origin in CORS.