import { useCallback, useEffect, useState } from 'react';
import CheckoutWidget from '../../../../frontend/src/components/CheckoutWidget';

type Order = {
  id: string;
  amount: string;
  token: string;
  merchantAddress: string;
  status: string;
};

type Receipt = {
  orderId: string;
  txHash: string;
  amount: string;
  token: string;
  merchantAddress: string;
  paidAt: string;
};

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:4000';

export default function App() {
  const [order, setOrder] = useState<Order | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createOrder = useCallback(async () => {
    setLoading(true);
    setError(null);
    setReceipt(null);
    try {
      const res = await fetch(`${API_BASE}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: '10.00', token: 'USDC' }),
      });
      if (!res.ok) {
        throw new Error(`Order creation failed (${res.status})`);
      }
      const data: Order = await res.json();
      setOrder(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create order');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchReceipt = useCallback(async (orderId: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/orders/${orderId}/receipt`);
      if (!res.ok) {
        throw new Error(`Receipt fetch failed (${res.status})`);
      }
      const data: Receipt = await res.json();
      setReceipt(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch receipt');
    }
  }, []);

  const handleSuccess = useCallback(
    (result: { orderId?: string; txHash?: string }) => {
      const orderId = result?.orderId ?? order?.id;
      if (orderId) {
        void fetchReceipt(orderId);
      }
    },
    [order?.id, fetchReceipt],
  );

  useEffect(() => {
    void createOrder();
  }, [createOrder]);

  return (
    <main style={{ maxWidth: 640, margin: '0 auto', padding: '2rem', fontFamily: 'system-ui, sans-serif' }}>
      <h1>Merchant Integration Example</h1>
      <p>
        This example creates a signed order on the example backend and renders the CheckoutWidget
        against the Stellar testnet.
      </p>

      {loading && <p>Creating order…</p>}
      {error && (
        <p role="alert" style={{ color: '#b00020' }}>
          {error}
        </p>
      )}

      {order && !receipt && (
        <section style={{ marginTop: '1.5rem' }}>
          <h2>Order {order.id}</h2>
          <p>
            Amount: {order.amount} {order.token}
          </p>
          <p>Merchant: {order.merchantAddress}</p>
          <CheckoutWidget
            orderId={order.id}
            amount={order.amount}
            token={order.token}
            merchantAddress={order.merchantAddress}
            network="TESTNET"
            onSuccess={handleSuccess}
          />
        </section>
      )}

      {receipt && (
        <section style={{ marginTop: '1.5rem' }}>
          <h2>Receipt</h2>
          <dl>
            <dt>Order ID</dt>
            <dd>{receipt.orderId}</dd>
            <dt>Transaction Hash</dt>
            <dd style={{ wordBreak: 'break-all' }}>{receipt.txHash}</dd>
            <dt>Amount</dt>
            <dd>
              {receipt.amount} {receipt.token}
            </dd>
            <dt>Merchant</dt>
            <dd style={{ wordBreak: 'break-all' }}>{receipt.merchantAddress}</dd>
            <dt>Paid At</dt>
            <dd>{receipt.paidAt}</dd>
          </dl>
          <button type="button" onClick={() => void createOrder()} disabled={loading}>
            Start a new order
          </button>
        </section>
      )}
    </main>
  );
}