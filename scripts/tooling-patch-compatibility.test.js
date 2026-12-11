import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const easRequire = createRequire(path.resolve('node_modules/eas-cli/package.json'));
const gaxRequire = createRequire(path.resolve('node_modules/google-gax/package.json'));

describe('scoped tooling security patch compatibility', () => {
  it('signs and verifies a synthetic RSA payload through the EAS Forge dependency', () => {
    const forge = easRequire('node-forge');
    const keys = forge.pki.rsa.generateKeyPair({ bits: 1024, workers: 0 });
    const digest = forge.md.sha256.create().update('Orbit synthetic dependency fixture', 'utf8');
    const signature = keys.privateKey.sign(digest);

    expect(keys.publicKey.verify(digest.digest().bytes(), signature)).toBe(true);
    const changed = forge.md.sha256.create().update('Changed synthetic fixture', 'utf8');
    expect(keys.publicKey.verify(changed.digest().bytes(), signature)).toBe(false);
  });

  it('exchanges and closes a loopback WebSocket through the EAS dependency', async () => {
    const WebSocket = easRequire('ws');
    const server = new WebSocket.WebSocketServer({ host: '127.0.0.1', port: 0 });
    let client;
    try {
      await once(server, 'listening');
      server.on('connection', (socket) => socket.on('message', (bytes) => socket.send(bytes)));
      client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
      await once(client, 'open');
      const received = once(client, 'message');
      client.send('synthetic-loopback-message');
      expect((await received)[0].toString()).toBe('synthetic-loopback-message');
      const closed = once(client, 'close');
      client.close(1000);
      expect((await closed)[0]).toBe(1000);
    } finally {
      client?.terminate();
      for (const socket of server.clients) socket.terminate();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('preserves a loopback unary call through the Google Gax gRPC dependency', async () => {
    const grpc = gaxRequire('@grpc/grpc-js');
    const serialize = (value) => Buffer.from(value, 'utf8');
    const deserialize = (bytes) => bytes.toString('utf8');
    const server = new grpc.Server();
    server.addService({ echo: {
      path: '/orbit.synthetic/Echo', requestStream: false, responseStream: false,
      requestSerialize: serialize, requestDeserialize: deserialize,
      responseSerialize: serialize, responseDeserialize: deserialize
    } }, { echo: (call, callback) => callback(null, `echo:${call.request}`) });
    let client;
    try {
      const port = await new Promise((resolve, reject) => server.bindAsync(
        '127.0.0.1:0', grpc.ServerCredentials.createInsecure(),
        (error, boundPort) => error ? reject(error) : resolve(boundPort)
      ));
      client = new grpc.Client(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
      const reply = await new Promise((resolve, reject) => client.makeUnaryRequest(
        '/orbit.synthetic/Echo', serialize, deserialize, 'synthetic-request',
        new grpc.Metadata(), { deadline: new Date(Date.now() + 5_000) },
        (error, value) => error ? reject(error) : resolve(value)
      ));
      expect(reply).toBe('echo:synthetic-request');
    } finally {
      client?.close();
      server.forceShutdown();
    }
  });
});
