# Checkout Widget Guide

This guide walks you through integrating the Pulsar `CheckoutWidget` into a React application, handling the `onSuccess` callback, and verifying the payment on-chain.

---

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Install the SDK](#install-the-sdk)
3. [Create a Vite React Starter](#create-a-vite-react-starter)
4. [Configure Environment Variables](#configure-environment-variables)
5. [Embed the CheckoutWidget](#embed-the-checkoutwidget)
6. [Full `App.tsx` Example](#full-apptsx-example)
7. [Verify the Payment On-Chain](#verify-the-payment-on-chain)
8. [Troubleshooting & FAQ](#troubleshooting--faq)

---

## Prerequisites

Before you begin, make sure you have the following:

- **Node.js ≥ 18** — check with `node --version`
- **npm** (or your preferred package manager: `pnpm`, `yarn`)
- **Freighter wallet** — install the [Freighter browser extension](https://www.freighter.app/) and create or import a Stellar account
- **API base URL** — the URL of your running Pulsar backend (for local development this is typically `http://localhost:3000`)
- A **merchant Stellar address** (`G...`) that will receive the payment

> **Tip:** If you are testing on the Stellar Testnet, fund your Freighter account using [Friendbot](https://friendbot.stellar.org/).

---

## Install the SDK

Add the Pulsar SDK to your project:

```bash
npm install @pulsar-contracts/sdk
```

If you are using the `CheckoutWidget` component directly from the repository, copy `frontend/src/components/CheckoutWidget.tsx` into your project's `src/components/` directory (see [Embed the CheckoutWidget](#embed-the-checkoutwidget)).

---

## Create a Vite React Starter

Scaffold a new Vite + React + TypeScript project:

```bash
npm create vite@latest pulsar-checkout-demo -- --template react-ts
cd pulsar-checkout-demo
npm install
npm install @pulsar-contracts/sdk
```

Start the dev server to confirm everything works:

```bash
npm run dev
```

---

## Configure Environment Variables

Create a `.env` file in the project root:

```env
VITE_STELLAR_NETWORK=testnet
VITE_API_BASE_URL=http://localhost:3000
```

- `VITE_STELLAR_NETWORK` — either `testnet` or `mainnet`
- `VITE_API_BASE_URL` — the base URL of your Pulsar API

> **Note:** Vite only exposes variables prefixed with `VITE_` to client-side code. Never put secrets in these variables.

---

## Embed the CheckoutWidget

Copy `frontend/src/components/CheckoutWidget.tsx` from the Pulsar repository into your project at `src/components/CheckoutWidget.tsx`.

The widget accepts the following props (matching the `CheckoutWidgetProps` interface):

| Prop | Type | Required | Description |
| --- | --- | --- | --- |
| `orderId` | `string` | Yes | Your internal order identifier |
| `amount` | `string` | Yes | Payment amount (as a decimal string) |
| `token` | `string` | Yes | Token symbol or contract address (e.g. `XLM` or a Stellar asset) |
| `merchantAddress` | `string` | Yes | The merchant's Stellar address (`G...`) |
| `network` | `'testnet' \| 'mainnet'` | Yes | Stellar network to use |
| `onSuccess` | `(result: { txHash: string }) => void` | Yes | Called when the payment succeeds |
| `onError` | `(error: Error) => void` | No | Called when the payment fails |

Import and render it in your app:

```tsx
import CheckoutWidget from './components/CheckoutWidget';
```

---

## Full `App.tsx` Example

Replace the contents of `src/App.tsx` with the following. It renders the `CheckoutWidget`, stores the returned `txHash`, and displays a confirmation once the payment succeeds.

```tsx
import { useState } from 'react';
import CheckoutWidget from './components/CheckoutWidget';
import './App.css';

const NETWORK = (import.meta.env.VITE_STELLAR_NETWORK ?? 'testnet') as
  | 'testnet'
  | 'mainnet';

// Replace with your own values
const ORDER_ID = 'order_12345';
const AMOUNT = '10.00';
const TOKEN = 'XLM';
const MERCHANT_ADDRESS = 'GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';

function App() {
  const [txHash, setTxHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSuccess = (result: { txHash: string }) => {
    setError(null);
    setTxHash(result.txHash);
  };

  const handleError = (err: Error) => {
    setTxHash(null);
    setError(err.message);
  };

  return (
    <main className="app">
      <h1>Pulsar Checkout Demo</h1>

      {!txHash && (
        <CheckoutWidget
          orderId={ORDER_ID}
          amount={AMOUNT}
          token={TOKEN}
          merchantAddress={MERCHANT_ADDRESS}
          network={NETWORK}
          onSuccess={handleSuccess}
          onError={handleError}
        />
      )}

      {error && (
        <p role="alert" className="error">
          Payment failed: {error}
        </p>
      )}

      {txHash && (
        <section className="confirmation">
          <h2>Payment confirmed 🎉</h2>
          <p>
            Transaction hash: <code>{txHash}</code>
          </p>
          <p>
            You can verify this payment on-chain using the{' '}
            <code>GET /api/payments/:id</code> endpoint (see the guide).
          </p>
        </section>
      )}
    </main>
  );
}

export default App;
```

Run the app:

```bash
npm run dev
```

Click the checkout button, approve the transaction in Freighter, and you should see the confirmation with the transaction hash.

---

## Verify the Payment On-Chain

After `onSuccess` fires, verify the payment on the backend using the `GET /api/payments/:id` endpoint. Pass the buyer's Stellar address as the `caller` query parameter so the API can authorize the request.

### Using `curl`

```bash
curl "http://localhost:3000/api/payments/order_12345?caller=GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
```

### Using `fetch`

```ts
async function verifyPayment(orderId: string, caller: string) {
  const baseUrl = import.meta.env.VITE_API_BASE_URL;
  const res = await fetch(
    `${baseUrl}/api/payments/${encodeURIComponent(orderId)}?caller=${encodeURIComponent(caller)}`
  );

  if (!res.ok) {
    throw new Error(`Verification failed: ${res.status} ${res.statusText}`);
  }

  return res.json();
}
```

### Expected JSON response

A successful response returns the payment record, including its on-chain status and transaction hash:

```json
{
  "id": "order_12345",
  "status": "confirmed",
  "amount": "10.00",
  "token": "XLM",
  "merchantAddress": "GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
  "caller": "GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
  "txHash": "a1b2c3d4e5f6...",
  "createdAt": "2024-01-01T00:00:00.000Z",
  "confirmedAt": "2024-01-01T00:00:10.000Z"
}
```

Check that `status` is `"confirmed"` and that `txHash` matches the hash returned by `onSuccess` before fulfilling the order.

---

## Troubleshooting & FAQ

**The widget does not render.**
Make sure `CheckoutWidget.tsx` is present at `src/components/CheckoutWidget.tsx` and that all required props (`orderId`, `amount`, `token`, `merchantAddress`, `network`, `onSuccess`) are provided.

**Freighter is not detected.**
Install the Freighter extension, refresh the page, and ensure the extension is unlocked. Freighter only injects its API into pages served over `http://localhost` or `https://`.

**`onError` fires with a network mismatch.**
Confirm that `VITE_STELLAR_NETWORK` matches the network configured in Freighter (Testnet vs. Mainnet).

**The payment succeeds but verification returns 404.**
Double-check that the `orderId` passed to the widget matches the `:id` used in `GET /api/payments/:id`, and that the `caller` query parameter is the buyer's Stellar address.

**Verification returns 401/403.**
The `caller` address must match the address that signed the payment. Ensure you pass the same address used in Freighter.

**Environment variables are `undefined`.**
Restart the Vite dev server after editing `.env`, and confirm the variable names start with `VITE_`.

**Can I use this with Create React App instead of Vite?**
Yes. The component and props are identical; only the environment variable prefix differs (`REACT_APP_` instead of `VITE_`) and you would use `process.env.REACT_APP_*` instead of `import.meta.env.VITE_*`.

**Where can I find the full `CheckoutWidgetProps` interface?**
See `frontend/src/components/CheckoutWidget.tsx` in the Pulsar repository.