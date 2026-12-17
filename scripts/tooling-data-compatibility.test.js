import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const owner = name => createRequire(path.resolve(`node_modules/${name}/package.json`));
const eas = owner('eas-cli');

describe('tooling data dependency compatibility', () => {
  it('preserves EAS draft-06 metadata validation and actionable errors', () => {
    const Ajv = eas('ajv');
    const addFormats = eas('ajv-formats');
    const validator = addFormats(new Ajv({ strict: false, verbose: true, allErrors: true }))
      .addMetaSchema(eas('ajv/lib/refs/json-schema-draft-06.json'));
    const validate = validator.compile({ $schema: 'http://json-schema.org/draft-06/schema#', type: 'object',
      required: ['name', 'url'], additionalProperties: false,
      properties: { name: { type: 'string' }, url: { type: 'string', format: 'uri' } } });
    expect(validate({ name: 'Synthetic project', url: 'https://example.invalid/project' })).toBe(true);
    expect(validate({ name: 1, url: 'invalid', extra: true })).toBe(false);
    expect(validate.errors.map(error => error.keyword).sort()).toEqual(['additionalProperties', 'format', 'type']);
  });

  it('preserves workflow YAML merges and rejects malformed or excessive aliases', () => {
    const yaml = eas('yaml');
    const options = { merge: true, maxAliasCount: 50 };
    expect(yaml.parse('base: &base\n  retries: 2\njob:\n  <<: *base\n  name: Synthetic\n', options))
      .toEqual({ base: { retries: 2 }, job: { retries: 2, name: 'Synthetic' } });
    expect(() => yaml.parse('job: [broken', options)).toThrow();
    expect(() => yaml.parse('a: &a [x, x]\nb: &b [*a, *a, *a, *a]\nc: [*b, *b, *b, *b]', { ...options, maxAliasCount: 5 })).toThrow();
  });

  it('preserves EAS line-diff chunks without changing input', () => {
    const { diffLines } = eas('diff');
    expect(diffLines('first\nold\nlast\n', 'first\nnew\nlast\n').map(({ value, added, removed }) => ({ value, added: Boolean(added), removed: Boolean(removed) })))
      .toEqual([
        { value: 'first\n', added: false, removed: false },
        { value: 'old\n', added: false, removed: true },
        { value: 'new\n', added: true, removed: false },
        { value: 'last\n', added: false, removed: false }
      ]);
  });

  it('preserves Express query parsing, encoding and prototype protection', () => {
    const qs = owner('express')('qs');
    expect(qs.parse('club[name]=Synthetic&players[]=one&players[]=two')).toEqual({ club: { name: 'Synthetic' }, players: ['one', 'two'] });
    expect(qs.stringify({ club: { name: 'Synthetic Venue' }, players: ['one', 'two'] })).toBe('club%5Bname%5D=Synthetic%20Venue&players%5B0%5D=one&players%5B1%5D=two');
    expect(qs.parse('__proto__[polluted]=yes&constructor[prototype][polluted]=yes')).toEqual({});
    expect({}.polluted).toBeUndefined();
  });

  it('preserves GCP metadata HTTP JSON and error handling using loopback only', async () => {
    const { Gaxios } = owner('google-gax/node_modules/gcp-metadata')('gaxios');
    const client = new Gaxios();
    const server = http.createServer((request, response) => {
      response.writeHead(request.url === '/error' ? 503 : 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ synthetic: true, path: request.url }));
    });
    server.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const base = `http://127.0.0.1:${server.address().port}`;
      expect((await client.request({ url: `${base}/metadata`, retry: false })).data).toEqual({ synthetic: true, path: '/metadata' });
      await expect(client.request({ url: `${base}/error`, retry: false })).rejects.toMatchObject({ response: { status: 503 } });
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});
