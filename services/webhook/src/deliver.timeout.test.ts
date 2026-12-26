import http from 'node:http';
import { AddressInfo } from 'node:net';
import { deliver } from './deliver';

describe('webhook delivery timeout', () => {
  let server: http.Server;
  let port: number;
  let sockets: Set<import('node:net').Socket>;

  beforeAll(async () => {
    sockets = new Set();
    server = http.createServer((_req, _res) => {
      // Intentionally never respond to simulate a hanging webhook target.
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects with a timeout error when the target never responds', async () => {
    const url = `http://127.0.0.1:${port}/webhook`;

    await expect(
      deliver({
        url,
        payload: { event: 'test.timeout' },
        timeoutMs: 100,
        maxRetries: 0,
      }),
    ).rejects.toThrow(/timeout/i);
  });

  it('invokes retry logic when a delivery times out', async () => {
    const url = `http://127.0.0.1:${port}/webhook`;
    const onRetry = jest.fn();

    await expect(
      deliver({
        url,
        payload: { event: 'test.timeout.retry' },
        timeoutMs: 100,
        maxRetries: 2,
        retryDelayMs: 10,
        onRetry,
      }),
    ).rejects.toThrow(/timeout/i);

    expect(onRetry).toHaveBeenCalledTimes(2);
  });
});