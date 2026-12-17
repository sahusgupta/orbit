import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const re2Require = createRequire(path.resolve('node_modules/re2/package.json'));
const req = createRequire(re2Require.resolve('node-gyp/package.json'));
const install = req('./lib/install.js');
const legacy = createRequire(path.resolve('node_modules/eas-cli/package.json'))('tar');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

describe.each(['file', 'download'])('node-gyp13 actual Tar8 %s header installation', mode => {
  it('retains complete header content, filter/strip, library checksum and install-version checks', async () => {
    const out = path.resolve('out'); fs.mkdirSync(out, { recursive: true });
    if (fs.lstatSync(out).isSymbolicLink()) throw Error('Physical output required');
    const directory = fs.mkdtempSync(path.join(out, 'gyp-tar8-'));
    const input = path.join(directory, 'headers'); fs.mkdirSync(input);
    fs.writeFileSync(path.join(input, 'node.h'), 'synthetic complete header');
    fs.writeFileSync(path.join(input, 'common.gypi'), 'synthetic build config');
    fs.writeFileSync(path.join(input, 'skip.txt'), 'not a header');
    const archive = path.join(directory, 'node-v22.24.0-headers.tar.gz');
    await legacy.create({ cwd: input, file: archive, prefix: 'node-v22.24.0', gzip: true }, ['node.h', 'common.gypi', 'skip.txt']);
    const archiveBytes = fs.readFileSync(archive), library = Buffer.from('synthetic node.lib');
    const requests = [];
    const server = http.createServer((request, response) => {
      requests.push(request.url);
      if (request.url === '/v22.24.0/node-v22.24.0-headers.tar.gz') response.end(archiveBytes);
      else if (request.url === '/v22.24.0/win-x64/node.lib') response.end(library);
      else if (request.url === '/v22.24.0/SHASUMS256.txt') response.end(`${sha(archiveBytes)}  node-v22.24.0-headers.tar.gz\n${sha(library)}  win-x64/node.lib\n`);
      else { response.statusCode = 404; response.end('Unexpected synthetic path'); }
    });
    server.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const devDir = path.join(directory, 'dev');
      const gyp = { devDir, package: req('./package.json'), opts: {
        'dist-url': `http://127.0.0.1:${server.address().port}`, target: '22.24.0', arch: 'x64',
        ...(mode === 'file' ? { tarball: archive } : {})
      }, commands: { remove: async () => {} } };
      await install(gyp, ['22.24.0']);
      const installed = path.join(devDir, '22.24.0');
      expect(fs.readFileSync(path.join(installed, 'node.h'), 'utf8')).toBe('synthetic complete header');
      expect(fs.readFileSync(path.join(installed, 'common.gypi'), 'utf8')).toBe('synthetic build config');
      expect(fs.existsSync(path.join(installed, 'skip.txt'))).toBe(false);
      expect(fs.readFileSync(path.join(installed, 'installVersion'), 'utf8')).toBe(`${gyp.package.installVersion}\n`);
      if (process.platform === 'win32') expect(fs.readFileSync(path.join(installed, 'x64/node.lib'))).toEqual(library);
      if (process.platform === 'win32' || mode === 'download') {
        expect(requests).toContain('/v22.24.0/SHASUMS256.txt');
      } else {
        // A local header archive needs no download on hosts without node.lib.
        expect(requests).toEqual([]);
      }
      expect(requests.some(request => request.endsWith('headers.tar.gz'))).toBe(mode === 'download');
    } finally {
      await new Promise(resolve => server.close(resolve));
      const physical = fs.realpathSync(directory), relative = path.relative(fs.realpathSync(out), physical);
      if (!relative.startsWith('gyp-tar8-') || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Unsafe cleanup');
      fs.rmSync(physical, { recursive: true, force: true });
    }
  });
});
