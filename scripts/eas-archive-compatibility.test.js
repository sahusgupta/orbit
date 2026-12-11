import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { describe, expect, it } from 'vitest';

const owners = ['eas-cli', 'app-builder-lib', 'firebase-tools', 'node-gyp'];
const readers = owners.map(owner => [owner, createRequire(path.resolve(`node_modules/${owner}/package.json`))]);

function ownedFixture() {
  const output = path.resolve('out');
  fs.mkdirSync(output, { recursive: true });
  if (fs.lstatSync(output).isSymbolicLink()) throw new Error('Archive fixtures require an unlinked output directory.');
  const directory = fs.mkdtempSync(path.join(output, 'eas-tar-compat-'));
  return { directory, cleanup() {
    const target = fs.realpathSync(directory);
    const relative = path.relative(fs.realpathSync(output), target);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !relative.startsWith('eas-tar-compat-')) {
      throw new Error('Refusing to remove an archive fixture outside its owned output directory.');
    }
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } };
}

function traversalArchive() {
  const body = Buffer.from('synthetic invalid entry');
  const header = Buffer.alloc(512);
  header.write('../escaped.txt', 0);
  for (const [offset, length, value] of [[100, 8, 0o644], [108, 8, 0], [116, 8, 0], [124, 12, body.length], [136, 12, 0]]) {
    header.write(value.toString(8).padStart(length - 1, '0') + '\0', offset, length, 'ascii');
  }
  header.fill(32, 148, 156);
  header[156] = 48;
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  const checksum = header.reduce((sum, value) => sum + value, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return Buffer.concat([header, body, Buffer.alloc(512 - body.length), Buffer.alloc(1024)]);
}

describe.each(readers)('%s public Tar dependency compatibility', (_owner, ownerRequire) => {
  it('preserves prefix, gzip, listing, mode hooks, strip and filtered file/stream extraction', async () => {
    const tar = ownerRequire('tar');
    const fixture = ownedFixture();
    try {
      const input = path.join(fixture.directory, 'input');
      const destination = path.join(fixture.directory, 'extracted');
      const streamed = path.join(fixture.directory, 'streamed');
      for (const directory of [input, destination, streamed]) fs.mkdirSync(directory);
      fs.writeFileSync(path.join(input, 'keep.txt'), 'synthetic archive content', { mode: 0o640 });
      fs.writeFileSync(path.join(input, 'skip.txt'), 'filtered');
      const archive = path.join(fixture.directory, 'project.tar.gz');
      let directoryHooks = 0;
      await tar.create({ cwd: input, file: archive, prefix: 'project', gzip: true, portable: true,
        onWriteEntry(entry) {
          if (entry.type === 'Directory' && entry.stat) {
            directoryHooks += 1;
            entry.stat.mode |= 0o200;
          }
        }
      }, ['.']);
      const entries = [];
      await tar.list({ file: archive, onentry: entry => entries.push({ path: entry.path, type: entry.type, mode: entry.mode }) });
      const keep = entries.find(entry => entry.path.endsWith('/keep.txt'));
      expect(keep?.type).toBe('File');
      const expectedMode = process.platform === 'win32' ? 0o644 : fs.statSync(path.join(input, 'keep.txt')).mode & 0o777;
      expect(keep?.mode & 0o777).toBe(expectedMode);
      expect(directoryHooks).toBeGreaterThan(0);
      const filter = entryPath => !entryPath.endsWith('skip.txt');
      await tar.extract({ file: archive, cwd: destination, strip: 1, filter });
      await pipeline(fs.createReadStream(archive), tar.extract({ cwd: streamed, strip: 1, filter }));
      for (const directory of [destination, streamed]) {
        expect(fs.readFileSync(path.join(directory, 'keep.txt'), 'utf8')).toBe('synthetic archive content');
        expect(fs.existsSync(path.join(directory, 'skip.txt'))).toBe(false);
        expect(fs.statSync(path.join(directory, 'keep.txt')).mode & 0o600).toBe(keep.mode & 0o600);
      }
    } finally { fixture.cleanup(); }
  });

  it('rejects a parent-directory entry without writing outside the extraction root', async () => {
    const tar = ownerRequire('tar');
    const fixture = ownedFixture();
    try {
      const archive = path.join(fixture.directory, 'invalid.tar');
      const destination = path.join(fixture.directory, 'extracted');
      fs.mkdirSync(destination);
      fs.writeFileSync(archive, traversalArchive());
      const warnings = [];
      await tar.extract({ file: archive, cwd: destination, onwarn: (code) => warnings.push(code) });
      expect(warnings.length).toBeGreaterThan(0);
      expect(fs.readdirSync(destination)).toEqual([]);
      expect(fs.existsSync(path.join(fixture.directory, 'escaped.txt'))).toBe(false);
    } finally { fixture.cleanup(); }
  });
});
