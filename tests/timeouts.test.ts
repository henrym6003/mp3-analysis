import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { BOUNDARY } from './helpers/multipart.js';

describe('connection timeout', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let port: number;

  beforeAll(async () => {
    app = await buildApp({ connectionTimeoutMs: 300 });
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as AddressInfo).port;
  });
  afterAll(() => app.close());

  it('drops an upload that stalls part-way through the body', async () => {
    const socket = connect(port, '127.0.0.1');
    await new Promise((resolve) => socket.once('connect', resolve));

    // Declare a 1000-byte body, send only the start of it, then go quiet.
    socket.write(
      'POST /file-upload HTTP/1.1\r\n' +
        'Host: localhost\r\n' +
        `Content-Type: multipart/form-data; boundary=${BOUNDARY}\r\n` +
        'Content-Length: 1000\r\n\r\n' +
        `--${BOUNDARY}\r\n`,
    );

    const startedAt = Date.now();
    const closedAfterMs = await new Promise<number>((resolve, reject) => {
      const giveUp = setTimeout(
        () => reject(new Error('connection was not dropped')),
        5000,
      );
      socket.once('close', () => {
        clearTimeout(giveUp);
        resolve(Date.now() - startedAt);
      });
      socket.on('error', () => undefined); // a reset is fine: it still closes
    });

    // Dropped by the 300 ms inactivity timeout, not left open indefinitely.
    expect(closedAfterMs).toBeLessThan(3000);
  });
});
