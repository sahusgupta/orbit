import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { measureProfileBundle, profileBuildReceiptName, verifyProfileBuild } from './profile-command-bundle.mjs';

const directories = [];
const directory = async () => { const value = await mkdtemp(path.join(tmpdir(), 'orbit-profile-bundle-test-')); directories.push(value); return value; };
afterEach(async () => { await Promise.all(directories.splice(0).map(value => rm(value, { recursive: true, force: true }))); });

describe('profile UI final emitted bundle gate', () => {
  it('measures final disk bytes including preload injection and default gzip', async () => {
    const root = await directory();
    const finalBody = '/* preload inserted after generateBundle */\nexport const value="♠";';
    await writeFile(path.join(root, 'entry.js'), finalBody);
    await writeFile(path.join(root, 'static.js'), 'export default 1;');
    const report = await measureProfileBundle(root, ['entry.js', 'static.js']);
    expect(report.bytes).toBe(Buffer.byteLength(finalBody) + Buffer.byteLength('export default 1;'));
    expect(report.gzipBytes).toBe(gzipSync(finalBody).length + gzipSync('export default 1;').length);
    expect(report.chunks).toHaveLength(2);
  });

  it('rejects final emitted oversize bytes instead of trusting an earlier estimate', async () => {
    const root = await directory();
    await writeFile(path.join(root, 'entry.js'), 'x'.repeat(620_001));
    await expect(measureProfileBundle(root, ['entry.js'])).rejects.toThrow('620001/620000');
  });

  it('enforces the gzip budget even when raw bytes fit', async () => {
    const root = await directory();
    await writeFile(path.join(root, 'entry.js'), randomBytes(250_000));
    await expect(measureProfileBundle(root, ['entry.js'])).rejects.toThrow('/190000 gzip bytes');
  });

  it('rejects reuse after content changes even when the replacement remains under budget', async () => {
    const root = await directory();
    await writeFile(path.join(root, 'entry.js'), 'export default 1;');
    const initialJavaScript = await measureProfileBundle(root, ['entry.js']);
    await writeFile(path.join(root, profileBuildReceiptName), JSON.stringify({
      fixtureMode: 'true', firebaseSync: 'false', apiUrl: 'http://127.0.0.1:4185', envDir: false, initialJavaScript
    }));
    await expect(verifyProfileBuild(root)).resolves.toEqual(initialJavaScript);
    await writeFile(path.join(root, 'entry.js'), 'export default 2;');
    await expect(verifyProfileBuild(root)).rejects.toThrow('changed after verification');
  });

  it('requires final chunk hashes and prevents escaping the generated directory', async () => {
    const root = await directory();
    await writeFile(path.join(root, profileBuildReceiptName), JSON.stringify({
      fixtureMode: 'true', firebaseSync: 'false', apiUrl: 'http://127.0.0.1:4185', envDir: false,
      initialJavaScript: { bytes: 1, gzipBytes: 1 }
    }));
    await expect(verifyProfileBuild(root)).rejects.toThrow('unverified');
    await expect(measureProfileBundle(root, ['../outside.js'])).rejects.toThrow('Invalid initial chunk path');
  });
});
