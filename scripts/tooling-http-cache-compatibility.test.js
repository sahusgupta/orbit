import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const requestRequire = createRequire(path.resolve('node_modules/cacheable-request/package.json'));
const CachePolicy = requestRequire('http-cache-semantics');

function cacheableRequestCaller() {
  const filename = requestRequire.resolve('cacheable-request');
  const loaded = new Module(filename);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded.require = name => name === 'http-cache-semantics' ? CachePolicy : requestRequire(name);
  // Exercise the installed transport caller unchanged, with the selected policy implementation.
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename);
  return loaded.exports;
}

async function fixtureServer(handler, operation) {
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push({ path: request.url, headers: request.headers });
    handler(request, response);
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    await operation(`http://127.0.0.1:${server.address().port}`, requests);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

function clientFixture() {
  let pendingWrite;
  const stored = new Map();
  const writes = [];
  const adapter = {
    get: key => stored.get(key), delete: key => stored.delete(key), clear: () => stored.clear(),
    set(key, value) {
      stored.set(key, value);
      writes.push(key);
      pendingWrite?.();
      pendingWrite = undefined;
      return true;
    }
  };
  const Request = cacheableRequestCaller();
  const request = new Request(http.request, adapter);
  return {
    writes,
    async get(url, headers = {}, expectWrite = false) {
      const parsed = new URL(url);
      const written = expectWrite ? new Promise(resolve => { pendingWrite = resolve; }) : Promise.resolve();
      const response = await new Promise((resolve, reject) => {
        const pending = request({ protocol: 'http:', hostname: '127.0.0.1',
          port: parsed.port, path: `${parsed.pathname}${parsed.search}`, headers }, async incoming => {
          try {
            const chunks = [];
            for await (const chunk of incoming) chunks.push(chunk);
            resolve({ status: incoming.statusCode, headers: incoming.headers,
              body: Buffer.concat(chunks).toString('utf8'), fromCache: incoming.fromCache });
          } catch (error) { reject(error); }
        });
        pending.once('error', reject);
        pending.once('request', outgoing => { outgoing.once('error', reject); outgoing.end(); });
      });
      await written;
      return response;
    }
  };
}

describe('HTTP cache policy public API compatibility', () => {
  it('preserves serialization, fresh TTL and conditional 304 revalidation with a controlled clock', () => {
    let now = Date.parse('2026-12-21T00:00:00Z');
    class ClockPolicy extends CachePolicy { now() { return now; } }
    const request = { url: 'http://127.0.0.1/synthetic', method: 'GET', headers: { host: '127.0.0.1' } };
    const policy = new ClockPolicy(request, { status: 200, headers: {
      date: new Date(now).toUTCString(), 'cache-control': 'public, max-age=60', etag: '"synthetic-v1"'
    } });
    expect(policy.storable()).toBe(true);
    expect(policy.timeToLive()).toBe(60_000);
    now += 10_000;
    expect(policy.timeToLive()).toBe(50_000);
    const serialized = JSON.parse(JSON.stringify(policy.toObject()));
    expect(Object.keys(serialized).sort()).toEqual([
      'a', 'ch', 'h', 'icc', 'imm', 'm', 'reqcc', 'reqh', 'rescc', 'resh', 'sh', 'st', 't', 'u', 'v'
    ]);
    const restored = ClockPolicy.fromObject(serialized);
    expect(restored.toObject()).toEqual(serialized);
    expect(restored.satisfiesWithoutRevalidation(request)).toBe(true);
    now += 60_000;
    expect(restored.satisfiesWithoutRevalidation(request)).toBe(false);
    expect(restored.revalidationHeaders(request)['if-none-match']).toBe('"synthetic-v1"');
    const renewed = restored.revalidatedPolicy(request, { status: 304, headers: {
      date: new Date(now).toUTCString(), 'cache-control': 'public, max-age=120', etag: '"synthetic-v1"'
    } });
    expect(renewed.modified).toBe(false);
    expect(renewed.policy.satisfiesWithoutRevalidation(request)).toBe(true);
    expect(renewed.policy.timeToLive()).toBe(120_000);
    expect(renewed.policy.responseHeaders().etag).toBe('"synthetic-v1"');
    expect(() => ClockPolicy.fromObject({ v: 2 })).toThrow(/Invalid serialization/);
  });

  it('preserves no-store, private and authenticated shared-cache restrictions', () => {
    const request = { url: 'http://127.0.0.1/synthetic', headers: {} };
    expect(new CachePolicy(request, { status: 200, headers: { 'cache-control': 'no-store' } }).storable()).toBe(false);
    expect(new CachePolicy(request, { status: 200, headers: { 'cache-control': 'private, max-age=60' } }).storable()).toBe(false);
    expect(new CachePolicy({ ...request, headers: { authorization: 'synthetic-test-value' } },
      { status: 200, headers: { 'cache-control': 'max-age=60' } }).storable()).toBe(false);
  });

  it('keeps ordinary Vary header matching exact', () => {
    const request = { url: 'http://127.0.0.1/synthetic', headers: { 'accept-language': 'en' } };
    const policy = new CachePolicy(request, { status: 200, headers: {
      'cache-control': 'public, max-age=60', vary: 'accept-language'
    } });
    expect(policy.satisfiesWithoutRevalidation(request)).toBe(true);
    expect(policy.satisfiesWithoutRevalidation({ ...request, headers: { 'accept-language': 'fr' } })).toBe(false);
  });

  it('requires revalidation for every Vary wildcard token in a field list', () => {
    const request = { url: 'http://127.0.0.1/synthetic', headers: { 'accept-language': 'en' } };
    for (const vary of ['*', '*, accept-language', 'accept-language, *']) {
      const policy = new CachePolicy(request, { status: 200, headers: {
        'cache-control': 'public, max-age=60', vary
      } });
      expect(policy.satisfiesWithoutRevalidation(request)).toBe(false);
    }
  });
});

describe('actual cacheable-request HTTP cache caller', () => {
  it('returns complete cached bytes without a second origin request while fresh', async () => {
    await fixtureServer((_request, response) => {
      response.writeHead(200, { 'cache-control': 'public, max-age=60', 'content-type': 'text/plain' });
      response.end('complete synthetic cached content');
    }, async (url, requests) => {
      const client = clientFixture();
      expect(await client.get(`${url}/fresh`, {}, true)).toMatchObject({
        status: 200, body: 'complete synthetic cached content', fromCache: false
      });
      expect(await client.get(`${url}/fresh`)).toMatchObject({
        status: 200, body: 'complete synthetic cached content', fromCache: true
      });
      expect(requests).toHaveLength(1);
      expect(client.writes).toHaveLength(1);
    });
  });

  it('sends validators and preserves the cached status and body after an origin 304', async () => {
    await fixtureServer((request, response) => {
      if (request.headers['if-none-match'] === '"synthetic-v1"') {
        response.writeHead(304, { etag: '"synthetic-v1"', 'cache-control': 'public, max-age=60' });
        response.end();
      } else {
        response.writeHead(200, { etag: '"synthetic-v1"', 'cache-control': 'public, max-age=0' });
        response.end('complete synthetic revalidated content');
      }
    }, async (url, requests) => {
      const client = clientFixture();
      await client.get(`${url}/revalidate`, {}, true);
      expect(await client.get(`${url}/revalidate`, {}, true)).toMatchObject({
        status: 200, body: 'complete synthetic revalidated content', fromCache: true
      });
      expect(await client.get(`${url}/revalidate`)).toMatchObject({
        status: 200, body: 'complete synthetic revalidated content', fromCache: true
      });
      expect(requests).toHaveLength(2);
      expect(requests[1].headers['if-none-match']).toBe('"synthetic-v1"');
    });
  });

  it('keeps no-store responses out of the cache and separates Vary language representations', async () => {
    await fixtureServer((request, response) => {
      if (request.url === '/private') {
        response.writeHead(200, { 'cache-control': 'no-store' });
        response.end('synthetic uncached content');
      } else {
        response.writeHead(200, { 'cache-control': 'public, max-age=60', vary: 'accept-language' });
        response.end(`synthetic language ${request.headers['accept-language']}`);
      }
    }, async (url, requests) => {
      const client = clientFixture();
      for (let index = 0; index < 2; index += 1) {
        expect(await client.get(`${url}/private`)).toMatchObject({ body: 'synthetic uncached content', fromCache: false });
      }
      expect(client.writes).toHaveLength(0);
      expect((await client.get(`${url}/vary`, { 'accept-language': 'en' }, true)).body).toBe('synthetic language en');
      expect(await client.get(`${url}/vary`, { 'accept-language': 'fr' }, true))
        .toMatchObject({ body: 'synthetic language fr', fromCache: false });
      expect(await client.get(`${url}/vary`, { 'accept-language': 'fr' }))
        .toMatchObject({ body: 'synthetic language fr', fromCache: true });
      expect(requests).toHaveLength(4);
    });
  });
});
