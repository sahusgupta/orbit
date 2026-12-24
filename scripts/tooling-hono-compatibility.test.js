import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const sdkRequire = createRequire(path.resolve('node_modules/@modelcontextprotocol/sdk/package.json'));
const honoRequire = createRequire(path.resolve('node_modules/hono/package.json'));
const hono = honoRequire('hono');
const cors = honoRequire('hono/cors');
const lambda = honoRequire('hono/aws-lambda');
const edge = honoRequire('hono/lambda-edge');

function sdkExample() {
  const filename = sdkRequire.resolve('./dist/cjs/examples/server/honoWebStandardStreamableHttp.js');
  const original = createRequire(filename);
  let options;
  const dependencies = {
    hono, 'hono/cors': cors,
    '@hono/node-server': { serve(value) { options = value; } },
    'zod/v4': original('zod/v4'),
    '../../server/mcp.js': original('../../server/mcp.js'),
    '../../server/webStandardStreamableHttp.js': original('../../server/webStandardStreamableHttp.js')
  };
  // Load the installed SDK example unchanged; replace only its listener and logging boundaries.
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    exports: {}, process: { env: { MCP_PORT: '0' } }, console: { log() {} },
    require(name) {
      if (!Object.hasOwn(dependencies, name)) throw Error(`Unexpected SDK example dependency: ${name}`);
      return dependencies[name];
    }
  }, { filename });
  if (!options || options.port !== 0 || typeof options.fetch !== 'function') throw Error('SDK example listener was not captured.');
  return options.fetch;
}

// Dependency/module initialization is outside the unchanged five-second behavior deadline.
const exampleFetch = sdkExample();

function app() {
  const application = new hono.Hono();
  application.get('/public', context => context.json({
    path: context.req.path, query: context.req.query('q'), host: new URL(context.req.url).host
  }));
  return application;
}

function albEvent(host) {
  return { httpMethod: 'GET', path: '/public', headers: { host },
    queryStringParameters: { q: 'two words' }, requestContext: { elb: { targetGroupArn: 'synthetic' } },
    isBase64Encoded: false };
}

function edgeEvent(host) {
  return { Records: [{ cf: { config: { distributionDomainName: 'fallback.example.invalid' }, request: {
    method: 'GET', uri: '/public', querystring: 'q=two%20words', headers: { host: [{ key: 'Host', value: host }] }
  } } }] };
}

describe('Hono compatibility at the installed MCP SDK caller', () => {
  it('retains the actual SDK example health route, CORS preflight and missing-route behavior without opening a listener', async () => {
    const health = await exampleFetch(new Request('http://127.0.0.1/health'));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok' });
    const preflight = await exampleFetch(new Request('http://127.0.0.1/mcp', { method: 'OPTIONS', headers: {
      origin: 'http://127.0.0.1', 'access-control-request-method': 'POST',
      'access-control-request-headers': 'Content-Type,mcp-session-id'
    } }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET,POST,DELETE,OPTIONS');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('mcp-session-id');
    const missing = await exampleFetch(new Request('http://127.0.0.1/missing'));
    expect(missing.status).toBe(404);
  });
});

describe('Hono Lambda adapter compatibility and host validation', () => {
  it.each(['room.example.invalid:8443', '127.0.0.1:8443', '[::1]:8443'])('retains ALB path and query for the valid host %s', async host => {
    const response = await lambda.handle(app())(albEvent(host), {});
    expect(response.statusCode).toBe(200);
    expect(response.isBase64Encoded).toBe(false);
    expect(JSON.parse(response.body)).toEqual({ path: '/public', query: 'two words', host });
  });

  it('preserves the trusted request-context domain ahead of a raw Host header', async () => {
    const event = albEvent('untrusted.example.invalid/changed#');
    event.requestContext.domainName = 'gateway.example.invalid';
    const response = await lambda.handle(app())(event, {});
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ path: '/public', query: 'two words', host: 'gateway.example.invalid' });
  });

  it('retains LambdaEdge path, query and response status for a valid host', async () => {
    const response = await edge.handle(app())(edgeEvent('edge.example.invalid'), {});
    expect(response.status).toBe('200');
    expect(JSON.parse(response.body)).toEqual({ path: '/public', query: 'two words', host: 'edge.example.invalid' });
  });

  it('rejects invalid ALB hosts before invoking the application and retains error diagnostics', async () => {
    const fetch = vi.fn(() => new Response('unexpected application request'));
    const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const host of ['room.example.invalid/changed#', 'room.example.invalid?query', 'user@room.example.invalid']) {
        const response = await lambda.handle({ fetch })(albEvent(host), {});
        expect(response.statusCode).toBe(400);
        expect(response.body).toBe('Invalid request');
      }
      expect(fetch).not.toHaveBeenCalled();
      expect(diagnostics).toHaveBeenCalledTimes(3);
    } finally { diagnostics.mockRestore(); }
  });

  it('rejects invalid LambdaEdge hosts before invoking the application', async () => {
    const fetch = vi.fn(() => new Response('unexpected application request'));
    for (const host of ['room.example.invalid/changed#', 'room.example.invalid?query', 'user@room.example.invalid']) {
      const response = await edge.handle({ fetch })(edgeEvent(host), {});
      expect(response.status).toBe('400');
      expect(response.body).toBe('Invalid request');
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
